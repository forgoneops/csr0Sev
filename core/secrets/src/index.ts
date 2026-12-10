// A-044: server-side connector credentials. OS keyring (libsecret via `secret-tool`) first,
// a mode-0600 file only as a reported fallback. Values never leave this module except through get().
import { chmod, mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";

export type SecretBackendName = "keyring" | "file";

export interface SecretsStatus {
  backend: SecretBackendName;
  /** True when secrets sit in a plaintext file (mode 0600). The UI must tell the person. */
  fallback: boolean;
  keyringAvailable: boolean;
  /** Why the keyring is not used; null when it is. Never contains a secret. */
  reason: string | null;
  /** Set when the fallback file had looser permissions and was tightened to 0600 at load. */
  permissionsRepaired: boolean;
}

export type CommandResult = { code: number; stdout: string; stderr: string };
/** Runs a command with `input` on stdin. Secrets go through stdin only, never argv. */
export type CommandRunner = (argv: string[], input?: string) => Promise<CommandResult>;

const KEYRING_TIMEOUT_MS = 5000;
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MAX_VALUE_BYTES = 64 * 1024;

export class SecretsError extends Error {
  constructor(readonly code: "invalid_name" | "invalid_value" | "backend_failed") { super(code); }
}

export const defaultRunner: CommandRunner = async (argv, input) => {
  try {
    const proc = Bun.spawn(argv, { stdin: input === undefined ? "ignore" : new TextEncoder().encode(input), stdout: "pipe", stderr: "pipe", timeout: KEYRING_TIMEOUT_MS });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { code, stdout, stderr };
  } catch {
    return { code: 127, stdout: "", stderr: "spawn failed" };
  }
};

interface Backend {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<boolean>;
}

const APP = "caesar";

class KeyringBackend implements Backend {
  constructor(private readonly run: CommandRunner) {}
  private attrs(name: string) { return ["application", APP, "name", name]; }
  async get(name: string) {
    const r = await this.run(["secret-tool", "lookup", ...this.attrs(name)]);
    return r.code === 0 ? r.stdout : null;
  }
  async set(name: string, value: string) {
    const r = await this.run(["secret-tool", "store", `--label=Caesar: ${name}`, ...this.attrs(name)], value);
    if (r.code !== 0) throw new SecretsError("backend_failed");
  }
  async delete(name: string) {
    const existed = (await this.get(name)) !== null;
    const r = await this.run(["secret-tool", "clear", ...this.attrs(name)]);
    if (r.code !== 0 && existed) throw new SecretsError("backend_failed");
    return existed;
  }
}

/** Plaintext JSON at mode 0600 inside a 0700 directory, replaced atomically. */
class FileBackend implements Backend {
  repaired = false;
  constructor(private readonly path: string, private readonly posixModes = process.platform !== "win32") {}
  async load(): Promise<Record<string, string>> {
    let raw: string;
    try {
      const st = await stat(this.path);
      // POSIX mode bits are fake on Windows (always 0o666/0o444) and chmod cannot narrow them; the
      // user profile ACL is the boundary there, so only check and repair where the bits mean something.
      if (this.posixModes && (st.mode & 0o077) !== 0) { await chmod(this.path, 0o600); this.repaired = true; }
      raw = await readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw new SecretsError("backend_failed");
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      return Object.fromEntries(Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === "string"));
    } catch { throw new SecretsError("backend_failed"); } // never overwrite an unreadable file: that would lose secrets
  }
  private async save(data: Record<string, string>) {
    const dir = dirname(this.path);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = join(dir, `.secrets-${randomBytes(6).toString("hex")}.tmp`);
    const fh = await open(tmp, "wx", 0o600);
    try { await fh.writeFile(JSON.stringify(data)); await fh.sync(); } finally { await fh.close(); }
    await chmod(tmp, 0o600); // umask cannot widen it, but be explicit
    try { await rename(tmp, this.path); } catch (e) { await rm(tmp, { force: true }); throw e; }
  }
  async get(name: string) { return (await this.load())[name] ?? null; }
  async set(name: string, value: string) { const d = await this.load(); d[name] = value; await this.save(d); }
  async delete(name: string) { const d = await this.load(); if (!(name in d)) return false; delete d[name]; await this.save(d); return true; }
  async names() { return Object.keys(await this.load()); }
}

export interface SecretsServiceOptions {
  /** Fallback file, e.g. `$XDG_DATA_HOME/caesar/secrets.json`. The name index lives beside it. */
  filePath: string;
  /** false disables the keyring (tests, or a person who chose file storage). */
  keyring?: boolean;
  runner?: CommandRunner;
}

export class SecretsService {
  private backend!: Backend;
  private file: FileBackend;
  private indexPath: string;
  private current: SecretsStatus | null = null;
  private known = new Set<string>(); // values seen this process, for redact()
  private readonly runner: CommandRunner;

  constructor(private readonly options: SecretsServiceOptions) {
    this.file = new FileBackend(options.filePath);
    this.indexPath = join(dirname(options.filePath), "secret-names.json");
    this.runner = options.runner ?? defaultRunner;
  }

  /** Chooses the backend once. Keyring must survive a real store/lookup/clear round trip with a random nonce. */
  async init(): Promise<SecretsStatus> {
    let reason: string | null = null;
    if (this.options.keyring === false) reason = "keyring_disabled";
    else reason = await this.probeKeyring();
    this.backend = reason ? this.file : new KeyringBackend(this.runner);
    if (reason) await this.file.load(); // surfaces loose permissions now, not on first use
    this.current = { backend: reason ? "file" : "keyring", fallback: !!reason, keyringAvailable: !reason, reason, permissionsRepaired: this.file.repaired };
    return this.status();
  }

  private async probeKeyring(): Promise<string | null> {
    const which = await this.runner(["secret-tool", "--version"]);
    if (which.code === 127) return "keyring_tool_missing";
    const nonce = randomBytes(12).toString("hex"), attrs = ["application", `${APP}-probe`, "name", "probe"];
    const stored = await this.runner(["secret-tool", "store", "--label=Caesar keyring probe", ...attrs], nonce);
    if (stored.code !== 0) return "keyring_unavailable";
    const back = await this.runner(["secret-tool", "lookup", ...attrs]);
    await this.runner(["secret-tool", "clear", ...attrs]);
    return back.code === 0 && back.stdout === nonce ? null : "keyring_unavailable";
  }

  status(): SecretsStatus {
    if (!this.current) throw new Error("SecretsService.init() was not called");
    return { ...this.current };
  }

  private check(name: string) { if (typeof name !== "string" || !NAME.test(name)) throw new SecretsError("invalid_name"); }

  async set(name: string, value: string): Promise<void> {
    this.status(); this.check(name);
    if (typeof value !== "string" || !value || new TextEncoder().encode(value).length > MAX_VALUE_BYTES || value.includes("\0")) throw new SecretsError("invalid_value");
    await this.backend.set(name, value);
    this.known.add(value);
    const names = new Set(await this.names()); names.add(name); await this.writeIndex([...names]);
  }

  /** Server-side only. Never put the result in a response, log line or browser payload. */
  async get(name: string): Promise<string | null> {
    this.status(); this.check(name);
    const value = await this.backend.get(name);
    if (value) this.known.add(value);
    return value;
  }

  async has(name: string): Promise<boolean> { return (await this.get(name)) !== null; }

  async delete(name: string): Promise<boolean> {
    this.status(); this.check(name);
    const existed = await this.backend.delete(name);
    await this.writeIndex((await this.names()).filter(n => n !== name));
    return existed;
  }

  /** Names only. The keyring cannot be listed without reading values, so names are kept in a 0600 index. */
  async names(): Promise<string[]> {
    if (this.backend === this.file) return this.file.names();
    try { const v: unknown = JSON.parse(await readFile(this.indexPath, "utf8")); return Array.isArray(v) ? v.filter(n => typeof n === "string" && NAME.test(n)).sort() : []; }
    catch { return []; }
  }

  private async writeIndex(names: string[]) {
    if (this.backend === this.file) return;
    await mkdir(dirname(this.indexPath), { recursive: true, mode: 0o700 });
    const fh = await open(this.indexPath, "w", 0o600);
    try { await fh.writeFile(JSON.stringify([...new Set(names)].sort())); } finally { await fh.close(); }
    await chmod(this.indexPath, 0o600);
  }

  /** Masks every secret value this process has stored or read. Use on any text bound for logs or clients. */
  redact(text: string): string {
    let out = text;
    for (const v of [...this.known].sort((a, b) => b.length - a.length)) out = out.split(v).join("[redacted]");
    return out;
  }

  toJSON() { return { secrets: "[redacted]", status: this.current }; }
}

// ── HTTP: owner-only, values go in and never come out ──────────────────────

// Same caller rule as core/chat/src/http.ts getCallerRole (not exported there).
function isAgent(request: Request): boolean {
  if (request.headers.get("x-caesar-role")?.trim().toLowerCase() === "agent") return true;
  const auth = request.headers.get("authorization")?.trim().toLowerCase() ?? "";
  return auth.startsWith("bearer agent-") || auth.startsWith("agent ");
}

const noStore = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
const reply = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: noStore });

/** Routes: GET /api/secrets, GET|PUT|DELETE /api/secrets/:name. Returns null for other paths. */
export function createSecretsApiHandler(service: SecretsService): (request: Request) => Promise<Response | null> {
  return async request => {
    const path = new URL(request.url).pathname;
    if (path !== "/api/secrets" && !path.startsWith("/api/secrets/")) return null;
    if (isAgent(request)) return reply(403, { ok: false, error: "agent_cannot_manage_secrets" });
    if (path === "/api/secrets") {
      if (request.method !== "GET") return reply(405, { ok: false, error: "method_not_allowed" });
      return reply(200, { ok: true, status: service.status(), names: await service.names() });
    }
    let name: string;
    try { name = decodeURIComponent(path.slice("/api/secrets/".length)); } catch { return reply(400, { ok: false, error: "invalid_name" }); }
    try {
      if (request.method === "GET") return reply(200, { ok: true, name, exists: await service.has(name) });
      if (request.method === "DELETE") return reply(200, { ok: true, name, deleted: await service.delete(name) });
      if (request.method === "PUT") {
        if (!/^application\/json(?:\s*;|\s*$)/i.test(request.headers.get("content-type") ?? "")) return reply(400, { ok: false, error: "invalid_content_type" });
        const text = await request.text();
        if (text.length > MAX_VALUE_BYTES * 2) return reply(413, { ok: false, error: "too_large" });
        let body: unknown;
        try { body = JSON.parse(text); } catch { return reply(400, { ok: false, error: "invalid_json" }); }
        const value = body && typeof body === "object" ? (body as { value?: unknown }).value : undefined;
        await service.set(name, value as string);
        return reply(200, { ok: true, name, stored: true, status: service.status() });
      }
      return reply(405, { ok: false, error: "method_not_allowed" });
    } catch (error) {
      // Error bodies carry a fixed code only, never input or backend output.
      const code = error instanceof SecretsError ? error.code : "backend_failed";
      return reply(code === "backend_failed" ? 500 : 400, { ok: false, error: code });
    }
  };
}
