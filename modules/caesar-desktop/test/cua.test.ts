import { describe, expect, test } from "bun:test";
import {
  ComputerUseController,
  detectCuaPlatform,
  smoke,
  type BrowserUseDriver,
  type CuaDriver,
  type CuaSnapshot,
} from "../src/index.ts";

function makeMockDesktopDriver(snapshots: CuaSnapshot[]): CuaDriver {
  let idx = 0;
  return {
    platform: "linux-atspi",
    async snapshot() {
      const snap = snapshots[Math.min(idx, snapshots.length - 1)]!;
      idx++;
      return snap;
    },
    async act(action) {
      return { ok: true, detail: `Executed ${action.kind} on ${action.token ?? "coords"}` };
    },
  };
}

function makeMockBrowserDriver(overrides: Partial<BrowserUseDriver> = {}): BrowserUseDriver {
  return {
    async navigate(url) {
      return { ok: true, title: "Example Page", finalUrl: url };
    },
    async snapshot() {
      return {
        url: "https://docs.example.com/login",
        title: "Docs Portal",
        elements: [
          { token: "web-1", role: "textbox", name: "Username" },
          { token: "web-2", role: "password", name: "Account Password" },
        ],
      };
    },
    async act(action) {
      return { ok: true, detail: `Web ${action.kind} ok` };
    },
    ...overrides,
  };
}

describe("modules/caesar-desktop CUA & Web Use Controller", () => {
  test("opt-in default refuses all operations with not_enabled until explicitly enabled", async () => {
    const driver = makeMockDesktopDriver([
      {
        snapshotId: "snap-1",
        appName: "Editor",
        windowTitle: "notes.md",
        platform: "linux-atspi",
        elements: [{ token: "e1", role: "button", name: "Save" }],
        capturedAt: "2026-12-08T12:00:00Z",
      },
    ]);
    const cua = new ComputerUseController({
      driver,
      browserDriver: makeMockBrowserDriver(),
      clock: () => new Date("2026-12-08T12:00:00Z"),
    });

    expect(cua.isEnabled()).toBe(false);
    expect(cua.getStatus().enabled).toBe(false);

    const snapRes = await cua.snapshot();
    expect(snapRes.ok).toBe(false);
    if (!snapRes.ok) expect(snapRes.code).toBe("not_enabled");

    const actRes = await cua.act({ kind: "click", snapshotId: "snap-1", token: "e1" });
    expect(actRes.ok).toBe(false);
    if (!actRes.ok) expect(actRes.code).toBe("not_enabled");

    const navRes = await cua.webNavigate("https://docs.example.com");
    expect(navRes.ok).toBe(false);
    if (!navRes.ok) expect(navRes.code).toBe("not_enabled");
  });

  test("reports not_connected when enabled without desktop or browser drivers", async () => {
    const cua = new ComputerUseController();
    cua.enable();

    expect(cua.getStatus().desktopConnected).toBe(false);
    expect(cua.getStatus().browserConnected).toBe(false);

    const snapRes = await cua.snapshot();
    expect(snapRes.ok).toBe(false);
    if (!snapRes.ok) expect(snapRes.code).toBe("not_connected");

    const navRes = await cua.webNavigate("https://example.com");
    expect(navRes.ok).toBe(false);
    if (!navRes.ok) expect(navRes.code).toBe("not_connected");

    const webSnap = await cua.webSnapshot();
    expect(webSnap.ok).toBe(false);
    if (!webSnap.ok) expect(webSnap.code).toBe("not_connected");

    const webAct = await cua.webAct({ kind: "click", token: "web-1" });
    expect(webAct.ok).toBe(false);
    if (!webAct.ok) expect(webAct.code).toBe("not_connected");
  });

  test("sensitive-window blocklist blocks password managers and credential prompts", async () => {
    const sensitiveCases: Array<{ appName: string; windowTitle: string }> = [
      { appName: "KeePassXC", windowTitle: "vault.kdbx" },
      { appName: "1Password", windowTitle: "Unlock Vault" },
      { appName: "Bitwarden", windowTitle: "My Vault" },
      { appName: "explorer.exe", windowTitle: "Windows Credential Manager" },
      { appName: "polkit-gnome-authentication-agent-1", windowTitle: "Authenticate" },
      { appName: "pinentry-gtk-2", windowTitle: "GPG Passphrase" },
      { appName: "consent.exe", windowTitle: "UAC Prompt" },
    ];

    for (const tc of sensitiveCases) {
      const cua = new ComputerUseController({
        driver: makeMockDesktopDriver([
          {
            snapshotId: "snap-secret",
            appName: tc.appName,
            windowTitle: tc.windowTitle,
            platform: "windows-uia",
            elements: [{ token: "e1", role: "button", name: "Unlock" }],
            capturedAt: "2026-12-08T12:00:00Z",
          },
        ]),
      });
      cua.enable();

      const res = await cua.snapshot();
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe("blocked_sensitive_window");
      expect(cua.getStatus().latestSnapshotId).toBeNull();
    }

    // Also blocks requested app before invoking driver
    let driverCalled = false;
    const cuaPreCheck = new ComputerUseController({
      driver: {
        platform: "linux-atspi",
        async snapshot() {
          driverCalled = true;
          throw new Error("should not be called");
        },
        async act() {
          return { ok: true, detail: "ok" };
        },
      },
    });
    cuaPreCheck.enable();
    const preBlocked = await cuaPreCheck.snapshot({ app: "KeePassXC" });
    expect(preBlocked.ok).toBe(false);
    if (!preBlocked.ok) expect(preBlocked.code).toBe("blocked_sensitive_window");
    expect(driverCalled).toBe(false);
  });

  test("snapshot-bound verification rejects stale snapshots and unknown tokens", async () => {
    const cua = new ComputerUseController({
      driver: makeMockDesktopDriver([
        {
          snapshotId: "snap-1",
          appName: "Editor",
          windowTitle: "README.md",
          platform: "linux-atspi",
          elements: [
            { token: "btn-save", role: "button", name: "Save", bounds: { x: 10, y: 20, w: 80, h: 30 } },
            { token: "txt-body", role: "textbox", name: "Document" },
          ],
          capturedAt: "2026-12-08T12:00:00Z",
        },
        {
          snapshotId: "snap-2",
          appName: "Editor",
          windowTitle: "README.md",
          platform: "linux-atspi",
          elements: [{ token: "btn-close", role: "button", name: "Close" }],
          capturedAt: "2026-12-08T12:01:00Z",
        },
      ]),
    });
    cua.enable();

    // Acting before any snapshot is rejected as stale_snapshot
    const blindAct = await cua.act({ kind: "click", snapshotId: "snap-1", token: "btn-save" });
    expect(blindAct.ok).toBe(false);
    if (!blindAct.ok) expect(blindAct.code).toBe("stale_snapshot");

    // Take snap-1 -> valid token succeeds, unknown token rejected
    const s1 = await cua.snapshot();
    expect(s1.ok).toBe(true);

    const badToken = await cua.act({ kind: "click", snapshotId: "snap-1", token: "nonexistent" });
    expect(badToken.ok).toBe(false);
    if (!badToken.ok) expect(badToken.code).toBe("unknown_token");

    const goodAct = await cua.act({ kind: "click", snapshotId: "snap-1", token: "btn-save" });
    expect(goodAct.ok).toBe(true);

    // Take snap-2 -> snap-1 is now stale
    const s2 = await cua.snapshot();
    expect(s2.ok).toBe(true);

    const staleAct = await cua.act({ kind: "click", snapshotId: "snap-1", token: "btn-save" });
    expect(staleAct.ok).toBe(false);
    if (!staleAct.ok) expect(staleAct.code).toBe("stale_snapshot");
  });

  test("Web Use enforces http/https scheme and egress host allowlist including redirects", async () => {
    const allowedHosts = new Set(["docs.caesar.local", "example.com"]);
    const cua = new ComputerUseController({
      browserDriver: makeMockBrowserDriver({
        async navigate(url) {
          if (url === "https://example.com/redirect-bad") {
            return { ok: true, title: "Evil", finalUrl: "https://evil.invalid/steal" };
          }
          return { ok: true, title: "OK", finalUrl: url };
        },
      }),
      isHostAllowed: (host) => allowedHosts.has(host),
    });
    cua.enable();

    // Dangerous schemes blocked
    for (const badUrl of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/html,<h1>x</h1>",
      "ftp://example.com/file",
    ]) {
      const r = await cua.webNavigate(badUrl);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe("blocked_scheme");
    }

    // Invalid URL blocked
    const invalid = await cua.webNavigate("not a url");
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.code).toBe("invalid_url");

    // Disallowed host blocked
    const blockedHost = await cua.webNavigate("https://untrusted.invalid/page");
    expect(blockedHost.ok).toBe(false);
    if (!blockedHost.ok) expect(blockedHost.code).toBe("blocked_host");

    // Redirect to disallowed host blocked
    const badRedirect = await cua.webNavigate("https://example.com/redirect-bad");
    expect(badRedirect.ok).toBe(false);
    if (!badRedirect.ok) expect(badRedirect.code).toBe("blocked_host");

    // Allowed host succeeds
    const okNav = await cua.webNavigate("https://docs.caesar.local/guide");
    expect(okNav.ok).toBe(true);
    if (okNav.ok) expect(okNav.finalUrl).toBe("https://docs.caesar.local/guide");
  });

  test("emergency kill-switch halts all operations with aborted until explicitly re-enabled", async () => {
    const cua = new ComputerUseController({
      driver: makeMockDesktopDriver([
        {
          snapshotId: "snap-1",
          appName: "Editor",
          windowTitle: "plan.md",
          platform: "macos-ax",
          elements: [{ token: "e1", role: "button", name: "Run" }],
          capturedAt: "2026-12-08T12:00:00Z",
        },
      ]),
      browserDriver: makeMockBrowserDriver(),
    });
    cua.enable();
    expect((await cua.snapshot()).ok).toBe(true);

    cua.emergencyStop("User pressed Esc kill-switch");
    expect(cua.isEnabled()).toBe(false);
    expect(cua.isAborted()).toBe(true);
    expect(cua.getStatus().latestSnapshotId).toBeNull();

    const actAfterStop = await cua.act({ kind: "click", snapshotId: "snap-1", token: "e1" });
    expect(actAfterStop.ok).toBe(false);
    if (!actAfterStop.ok) expect(actAfterStop.code).toBe("aborted");

    const snapAfterStop = await cua.snapshot();
    expect(snapAfterStop.ok).toBe(false);
    if (!snapAfterStop.ok) expect(snapAfterStop.code).toBe("aborted");

    const navAfterStop = await cua.webNavigate("https://example.com");
    expect(navAfterStop.ok).toBe(false);
    if (!navAfterStop.ok) expect(navAfterStop.code).toBe("aborted");

    // Explicitly re-enabling clears aborted state
    cua.enable();
    expect(cua.isAborted()).toBe(false);
    expect(cua.isEnabled()).toBe(true);
    expect((await cua.snapshot()).ok).toBe(true);
  });

  test("audit log records every event and redacts typed text for password fields", async () => {
    const cua = new ComputerUseController({
      driver: makeMockDesktopDriver([
        {
          snapshotId: "snap-login",
          appName: "Browser",
          windowTitle: "Sign in",
          platform: "windows-uia",
          elements: [
            { token: "u1", role: "textbox", name: "Email" },
            { token: "p1", role: "password", name: "Master Password" },
          ],
          capturedAt: "2026-12-08T12:00:00Z",
        },
      ]),
      browserDriver: makeMockBrowserDriver(),
      clock: () => new Date("2026-12-08T12:30:00Z"),
    });

    cua.enable();
    await cua.snapshot();
    await cua.act({ kind: "type", snapshotId: "snap-login", token: "u1", text: "user@example.com" });
    await cua.act({ kind: "type", snapshotId: "snap-login", token: "p1", text: "super-secret-pass-99" });

    await cua.webSnapshot();
    await cua.webAct({ kind: "type", token: "web-2", text: "another-secret-pw" });
    cua.emergencyStop("done");

    const audit = cua.listAudit();
    expect(audit.length).toBeGreaterThanOrEqual(7);
    expect(audit.map((e) => e.kind)).toContain("enable");
    expect(audit.map((e) => e.kind)).toContain("snapshot");
    expect(audit.map((e) => e.kind)).toContain("act");
    expect(audit.map((e) => e.kind)).toContain("web_snapshot");
    expect(audit.map((e) => e.kind)).toContain("web_act");
    expect(audit.map((e) => e.kind)).toContain("emergency_stop");

    const serialized = JSON.stringify(audit);
    expect(serialized).toContain("user@example.com");
    expect(serialized).not.toContain("super-secret-pass-99");
    expect(serialized).not.toContain("another-secret-pw");
    expect(serialized).toContain("[REDACTED]");
  });

  test("detectCuaPlatform maps OS platforms and module smoke() succeeds", () => {
    expect(detectCuaPlatform("linux")).toBe("linux-atspi");
    expect(detectCuaPlatform("win32")).toBe("windows-uia");
    expect(detectCuaPlatform("darwin")).toBe("macos-ax");
    expect(detectCuaPlatform("freebsd")).toBe("unknown");
    expect(smoke()).toBe(true);
  });
});
