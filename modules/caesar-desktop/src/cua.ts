import { randomUUID } from "node:crypto";

export type CuaPlatform = "linux-atspi" | "windows-uia" | "macos-ax" | "unknown";

export interface CuaBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CuaElement {
  token: string;
  role: string;
  name: string;
  bounds?: CuaBounds;
}

export interface CuaSnapshot {
  snapshotId: string;
  appName: string;
  windowTitle: string;
  platform: CuaPlatform;
  elements: CuaElement[];
  capturedAt: string;
}

export interface CuaAction {
  kind: "click" | "type" | "key" | "menu";
  snapshotId: string;
  token?: string;
  text?: string;
  coords?: { x: number; y: number };
}

export interface CuaDriver {
  platform: CuaPlatform;
  snapshot(opts?: { app?: string }): Promise<CuaSnapshot>;
  act(action: CuaAction): Promise<{ ok: boolean; detail: string }>;
}

export interface BrowserUseSnapshot {
  url: string;
  title: string;
  elements: CuaElement[];
}

export interface BrowserUseAction {
  kind: "click" | "type" | "scroll";
  token?: string;
  text?: string;
}

export interface BrowserUseDriver {
  navigate(url: string): Promise<{ ok: boolean; title: string; finalUrl: string }>;
  snapshot(): Promise<BrowserUseSnapshot>;
  act(action: BrowserUseAction): Promise<{ ok: boolean; detail: string }>;
}

export type CuaErrorCode =
  | "not_enabled"
  | "not_connected"
  | "aborted"
  | "blocked_sensitive_window"
  | "stale_snapshot"
  | "unknown_token"
  | "invalid_url"
  | "blocked_scheme"
  | "blocked_host"
  | "driver_error";

export type CuaResult<T> =
  | ({ ok: true } & T)
  | { ok: false; code: CuaErrorCode; detail: string };

export interface CuaAuditEntry {
  id: string;
  timestamp: string;
  kind:
    | "enable"
    | "disable"
    | "emergency_stop"
    | "snapshot"
    | "act"
    | "web_navigate"
    | "web_snapshot"
    | "web_act";
  outcome: "allowed" | "blocked" | "error";
  code?: CuaErrorCode;
  detail: string;
  meta?: Record<string, unknown>;
}

export interface ComputerUseControllerOptions {
  driver?: CuaDriver | null;
  browserDriver?: BrowserUseDriver | null;
  /** Optional egress allowlist hook (e.g. wired to EgressPolicyStore). */
  isHostAllowed?: (host: string) => boolean | Promise<boolean>;
  /** Additional case-insensitive sensitive window/app substrings to block. */
  blockedWindows?: string[];
  clock?: () => Date;
}

export const DEFAULT_SENSITIVE_WINDOWS: readonly string[] = [
  "keepassxc",
  "1password",
  "bitwarden",
  "credential manager",
  "polkit",
  "pinentry",
  "uac",
  "user account control",
];

const PASSWORD_FIELD_RE = /\b(password|passphrase|passwd|secret|pin|otp|totp|security code)\b/i;

const INLINE_SECRET_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|(?:\bsk-[A-Za-z0-9_-]{16,}\b)|(?:\bgh[pousr]_[A-Za-z0-9]{20,}\b)|(?:\bAKIA[0-9A-Z]{16}\b)/;

export function detectCuaPlatform(platform: NodeJS.Platform = process.platform): CuaPlatform {
  if (platform === "linux") return "linux-atspi";
  if (platform === "win32") return "windows-uia";
  if (platform === "darwin") return "macos-ax";
  return "unknown";
}

function isPasswordElement(el: CuaElement | undefined): boolean {
  if (!el) return false;
  return PASSWORD_FIELD_RE.test(el.role) || PASSWORD_FIELD_RE.test(el.name);
}

function redactTextForAudit(text: string | undefined, targetElement: CuaElement | undefined): string | undefined {
  if (text === undefined) return undefined;
  if (isPasswordElement(targetElement) || INLINE_SECRET_RE.test(text)) {
    return "[REDACTED]";
  }
  return text;
}

export class ComputerUseController {
  private enabled = false;
  private aborted = false;
  private driver: CuaDriver | null;
  private browserDriver: BrowserUseDriver | null;
  private readonly isHostAllowed?: (host: string) => boolean | Promise<boolean>;
  private readonly sensitivePatterns: string[];
  private readonly clock: () => Date;

  private latestSnapshot: CuaSnapshot | null = null;
  private latestBrowserSnapshot: BrowserUseSnapshot | null = null;
  private readonly auditLog: CuaAuditEntry[] = [];

  constructor(opts: ComputerUseControllerOptions = {}) {
    this.driver = opts.driver ?? null;
    this.browserDriver = opts.browserDriver ?? null;
    this.isHostAllowed = opts.isHostAllowed;
    this.clock = opts.clock ?? (() => new Date());
    this.sensitivePatterns = [
      ...DEFAULT_SENSITIVE_WINDOWS,
      ...(opts.blockedWindows ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean),
    ];
  }

  isEnabled(): boolean {
    return this.enabled && !this.aborted;
  }

  isAborted(): boolean {
    return this.aborted;
  }

  getStatus(): {
    enabled: boolean;
    aborted: boolean;
    desktopConnected: boolean;
    desktopPlatform: CuaPlatform;
    browserConnected: boolean;
    latestSnapshotId: string | null;
  } {
    return {
      enabled: this.enabled,
      aborted: this.aborted,
      desktopConnected: this.driver !== null,
      desktopPlatform: this.driver?.platform ?? detectCuaPlatform(),
      browserConnected: this.browserDriver !== null,
      latestSnapshotId: this.latestSnapshot?.snapshotId ?? null,
    };
  }

  setDriver(driver: CuaDriver | null): void {
    this.driver = driver;
    this.latestSnapshot = null;
  }

  setBrowserDriver(driver: BrowserUseDriver | null): void {
    this.browserDriver = driver;
    this.latestBrowserSnapshot = null;
  }

  enable(): void {
    this.aborted = false;
    this.enabled = true;
    this.record("enable", "allowed", "Computer Use explicitly enabled");
  }

  disable(): void {
    this.enabled = false;
    this.latestSnapshot = null;
    this.latestBrowserSnapshot = null;
    this.record("disable", "allowed", "Computer Use disabled");
  }

  emergencyStop(reason = "Emergency stop triggered"): void {
    this.aborted = true;
    this.enabled = false;
    this.latestSnapshot = null;
    this.latestBrowserSnapshot = null;
    this.record("emergency_stop", "blocked", reason, "aborted");
  }

  listAudit(): CuaAuditEntry[] {
    return this.auditLog.map((entry) => structuredClone(entry));
  }

  // ── Native Desktop CUA ───────────────────────────────────────────────────

  async snapshot(opts?: { app?: string }): Promise<CuaResult<{ snapshot: CuaSnapshot }>> {
    const gate = this.checkGate("snapshot", this.driver !== null);
    if (gate) return gate;

    if (opts?.app && this.matchesSensitiveWindow(opts.app)) {
      const detail = `Blocked sensitive application: ${opts.app}`;
      this.record("snapshot", "blocked", detail, "blocked_sensitive_window", { app: opts.app });
      return { ok: false, code: "blocked_sensitive_window", detail };
    }

    let snap: CuaSnapshot;
    try {
      snap = await this.driver!.snapshot(opts);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this.record("snapshot", "error", detail, "driver_error");
      return { ok: false, code: "driver_error", detail };
    }

    if (this.matchesSensitiveWindow(snap.appName) || this.matchesSensitiveWindow(snap.windowTitle)) {
      this.latestSnapshot = null;
      const detail = `Blocked sensitive window: ${snap.appName} (${snap.windowTitle})`;
      this.record("snapshot", "blocked", detail, "blocked_sensitive_window", {
        appName: snap.appName,
        windowTitle: snap.windowTitle,
      });
      return { ok: false, code: "blocked_sensitive_window", detail };
    }

    this.latestSnapshot = structuredClone(snap);
    this.record("snapshot", "allowed", `Captured snapshot ${snap.snapshotId}`, undefined, {
      snapshotId: snap.snapshotId,
      appName: snap.appName,
      windowTitle: snap.windowTitle,
      platform: snap.platform,
      elementCount: snap.elements.length,
    });
    return { ok: true, snapshot: structuredClone(snap) };
  }

  async act(action: CuaAction): Promise<CuaResult<{ detail: string }>> {
    const gate = this.checkGate("act", this.driver !== null);
    if (gate) return gate;

    if (!this.latestSnapshot || action.snapshotId !== this.latestSnapshot.snapshotId) {
      const detail = `Stale or missing snapshot: expected ${this.latestSnapshot?.snapshotId ?? "none"}, got ${action.snapshotId}`;
      this.record("act", "blocked", detail, "stale_snapshot", {
        kind: action.kind,
        snapshotId: action.snapshotId,
      });
      return { ok: false, code: "stale_snapshot", detail };
    }

    if (
      this.matchesSensitiveWindow(this.latestSnapshot.appName) ||
      this.matchesSensitiveWindow(this.latestSnapshot.windowTitle)
    ) {
      this.latestSnapshot = null;
      const detail = `Blocked action on sensitive window`;
      this.record("act", "blocked", detail, "blocked_sensitive_window");
      return { ok: false, code: "blocked_sensitive_window", detail };
    }

    let targetElement: CuaElement | undefined;
    if (action.token !== undefined) {
      targetElement = this.latestSnapshot.elements.find((el) => el.token === action.token);
      if (!targetElement) {
        const detail = `Token ${action.token} not found in snapshot ${this.latestSnapshot.snapshotId}`;
        this.record("act", "blocked", detail, "unknown_token", {
          kind: action.kind,
          snapshotId: action.snapshotId,
          token: action.token,
        });
        return { ok: false, code: "unknown_token", detail };
      }
    }

    const auditedText = redactTextForAudit(action.text, targetElement);

    try {
      const res = await this.driver!.act(action);
      const outcome = res.ok ? "allowed" : "error";
      this.record(
        "act",
        outcome,
        res.detail,
        res.ok ? undefined : "driver_error",
        {
          kind: action.kind,
          snapshotId: action.snapshotId,
          token: action.token,
          ...(auditedText !== undefined ? { text: auditedText } : {}),
          ...(action.coords ? { coords: action.coords } : {}),
        },
      );
      if (!res.ok) {
        return { ok: false, code: "driver_error", detail: res.detail };
      }
      return { ok: true, detail: res.detail };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this.record("act", "error", detail, "driver_error", {
        kind: action.kind,
        snapshotId: action.snapshotId,
        token: action.token,
        ...(auditedText !== undefined ? { text: auditedText } : {}),
      });
      return { ok: false, code: "driver_error", detail };
    }
  }

  // ── Web Use (Browser) ────────────────────────────────────────────────────

  async webNavigate(url: string): Promise<CuaResult<{ title: string; finalUrl: string }>> {
    const gate = this.checkGate("web_navigate", this.browserDriver !== null);
    if (gate) return gate;

    const urlCheck = await this.validateUrl(url);
    if (!urlCheck.ok) {
      this.record("web_navigate", "blocked", urlCheck.detail, urlCheck.code, { url });
      return urlCheck;
    }

    try {
      const res = await this.browserDriver!.navigate(url);
      if (!res.ok) {
        this.record("web_navigate", "error", `Navigation failed for ${url}`, "driver_error", {
          url,
          finalUrl: res.finalUrl,
        });
        return { ok: false, code: "driver_error", detail: `Navigation failed for ${url}` };
      }

      // Verify post-redirect finalUrl against scheme & host policy as well.
      if (res.finalUrl && res.finalUrl !== url) {
        const finalCheck = await this.validateUrl(res.finalUrl);
        if (!finalCheck.ok) {
          this.latestBrowserSnapshot = null;
          this.record("web_navigate", "blocked", `Redirect blocked: ${finalCheck.detail}`, finalCheck.code, {
            url,
            finalUrl: res.finalUrl,
          });
          return finalCheck;
        }
      }

      this.record("web_navigate", "allowed", `Navigated to ${res.finalUrl}`, undefined, {
        url,
        finalUrl: res.finalUrl,
        title: res.title,
      });
      return { ok: true, title: res.title, finalUrl: res.finalUrl };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this.record("web_navigate", "error", detail, "driver_error", { url });
      return { ok: false, code: "driver_error", detail };
    }
  }

  async webSnapshot(): Promise<CuaResult<{ snapshot: BrowserUseSnapshot }>> {
    const gate = this.checkGate("web_snapshot", this.browserDriver !== null);
    if (gate) return gate;

    try {
      const snap = await this.browserDriver!.snapshot();
      if (this.matchesSensitiveWindow(snap.title)) {
        this.latestBrowserSnapshot = null;
        const detail = `Blocked sensitive web page: ${snap.title}`;
        this.record("web_snapshot", "blocked", detail, "blocked_sensitive_window", {
          url: snap.url,
          title: snap.title,
        });
        return { ok: false, code: "blocked_sensitive_window", detail };
      }
      this.latestBrowserSnapshot = structuredClone(snap);
      this.record("web_snapshot", "allowed", `Captured web snapshot for ${snap.url}`, undefined, {
        url: snap.url,
        title: snap.title,
        elementCount: snap.elements.length,
      });
      return { ok: true, snapshot: structuredClone(snap) };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this.record("web_snapshot", "error", detail, "driver_error");
      return { ok: false, code: "driver_error", detail };
    }
  }

  async webAct(action: BrowserUseAction): Promise<CuaResult<{ detail: string }>> {
    const gate = this.checkGate("web_act", this.browserDriver !== null);
    if (gate) return gate;

    const targetElement =
      action.token !== undefined
        ? this.latestBrowserSnapshot?.elements.find((el) => el.token === action.token)
        : undefined;
    const auditedText = redactTextForAudit(action.text, targetElement);

    try {
      const res = await this.browserDriver!.act(action);
      const outcome = res.ok ? "allowed" : "error";
      this.record(
        "web_act",
        outcome,
        res.detail,
        res.ok ? undefined : "driver_error",
        {
          kind: action.kind,
          token: action.token,
          ...(auditedText !== undefined ? { text: auditedText } : {}),
        },
      );
      if (!res.ok) {
        return { ok: false, code: "driver_error", detail: res.detail };
      }
      return { ok: true, detail: res.detail };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this.record("web_act", "error", detail, "driver_error", {
        kind: action.kind,
        token: action.token,
        ...(auditedText !== undefined ? { text: auditedText } : {}),
      });
      return { ok: false, code: "driver_error", detail };
    }
  }

  // ── Internal safety helpers ──────────────────────────────────────────────

  private checkGate(
    kind: CuaAuditEntry["kind"],
    hasDriver: boolean,
  ): { ok: false; code: CuaErrorCode; detail: string } | null {
    if (this.aborted) {
      const detail = "Computer Use halted by emergency stop; re-enable explicitly to resume";
      this.record(kind, "blocked", detail, "aborted");
      return { ok: false, code: "aborted", detail };
    }
    if (!this.enabled) {
      const detail = "Computer Use is opt-in and currently disabled";
      this.record(kind, "blocked", detail, "not_enabled");
      return { ok: false, code: "not_enabled", detail };
    }
    if (!hasDriver) {
      const detail = "No driver connected";
      this.record(kind, "blocked", detail, "not_connected");
      return { ok: false, code: "not_connected", detail };
    }
    return null;
  }

  private matchesSensitiveWindow(label: string): boolean {
    const normalized = label.toLowerCase();
    return this.sensitivePatterns.some((pattern) => normalized.includes(pattern));
  }

  private async validateUrl(
    rawUrl: string,
  ): Promise<{ ok: true; url: URL } | { ok: false; code: CuaErrorCode; detail: string }> {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { ok: false, code: "invalid_url", detail: `Invalid URL: ${rawUrl}` };
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return {
        ok: false,
        code: "blocked_scheme",
        detail: `Blocked URL scheme "${parsed.protocol}"; only http: and https: are allowed`,
      };
    }

    if (this.isHostAllowed) {
      const allowed = await this.isHostAllowed(parsed.hostname);
      if (!allowed) {
        return {
          ok: false,
          code: "blocked_host",
          detail: `Host "${parsed.hostname}" is not permitted by egress policy`,
        };
      }
    }

    return { ok: true, url: parsed };
  }

  private record(
    kind: CuaAuditEntry["kind"],
    outcome: CuaAuditEntry["outcome"],
    detail: string,
    code?: CuaErrorCode,
    meta?: Record<string, unknown>,
  ): void {
    this.auditLog.push({
      id: randomUUID(),
      timestamp: this.clock().toISOString(),
      kind,
      outcome,
      ...(code ? { code } : {}),
      detail,
      ...(meta ? { meta } : {}),
    });
  }
}
