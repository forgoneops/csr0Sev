import { randomUUID } from "node:crypto";
import { lstatSync, readlinkSync } from "node:fs";
import { dirname, normalize, resolve } from "node:path";
import type { ModuleGrant, ModuleManifest, ModuleSandboxRunner } from "./types.ts";

/**
 * A-084 / K-1: every module run happens inside a bubblewrap (bwrap) OS sandbox.
 * - Filesystem: an empty root with only /usr (and its /lib, /bin links), the Bun binary and the
 *   module's own folder, all read-only, plus a size-capped tmpfs at /tmp. No /home, no /etc,
 *   no host /tmp: host files and secrets do not exist inside.
 * - Network: its own empty network namespace unless the manifest grants `network:egress`.
 * - Environment: cleared; only PATH, HOME=/tmp, TMPDIR=/tmp and the run's own settings.
 * - Process: all namespaces unshared, new session, killed with its parent and on timeout.
 * If bwrap is missing or cannot create namespaces, nothing runs (fail closed); there is no
 * unsandboxed fallback.
 */
export interface SubprocessSandboxOptions {
  timeoutMs?: number;
  /** bwrap executable; default looks it up on PATH. */
  bwrapPath?: string;
  /** Size of the writable /tmp inside the sandbox. Default 16 MiB. */
  tmpBytes?: number;
}

type RunResult = { ok: boolean; result?: unknown; error?: string; crashed?: boolean };

const BUN_IN_SANDBOX = "/opt/caesar/bun";
const MODULE_ROOT = "/module";
const SYSTEM_LINKS = ["/lib", "/lib64", "/bin", "/sbin"];
/** Read-only system files a module with network:egress needs for DNS and TLS. */
const EGRESS_FILES = ["/etc/resolv.conf", "/etc/hosts", "/etc/nsswitch.conf", "/etc/ssl", "/etc/ca-certificates", "/etc/pki"];

/** Module folder from the verified entry path and the manifest's relative entry; null if they disagree. */
export function moduleRootFor(entryPath: string, entry: string): string | null {
  const rel = normalize(entry);
  if (rel.startsWith("..") || rel.startsWith("/")) return null;
  let root = resolve(entryPath);
  for (let i = rel.split("/").filter(Boolean).length; i > 0; i--) root = dirname(root);
  return resolve(root, rel) === resolve(entryPath) ? root : null;
}

/** Output cap per stream: a flooding module is killed instead of filling host memory. */
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

async function readCapped(stream: ReadableStream<Uint8Array>, onOver: () => void): Promise<string> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > MAX_OUTPUT_BYTES) { onOver(); break; }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}

function exists(path: string): ReturnType<typeof lstatSync> | null {
  try { return lstatSync(path); } catch { return null; }
}

export class SubprocessModuleSandboxRunner implements ModuleSandboxRunner {
  private readonly defaultTimeoutMs: number;
  private readonly bwrapPath: string | null;
  private readonly tmpBytes: number;
  private available: Promise<string | null> | null = null;

  constructor(opts: SubprocessSandboxOptions = {}) {
    this.defaultTimeoutMs = opts.timeoutMs ?? 5000;
    this.bwrapPath = opts.bwrapPath ?? Bun.which("bwrap");
    this.tmpBytes = opts.tmpBytes ?? 16 * 1024 * 1024;
  }

  /** Base bwrap arguments shared by the probe and every run. */
  private baseArgs(): string[] {
    const args = [
      "--unshare-all", "--die-with-parent", "--new-session", "--clearenv",
      "--ro-bind", "/usr", "/usr",
    ];
    for (const link of SYSTEM_LINKS) {
      const st = exists(link);
      if (st?.isSymbolicLink()) args.push("--symlink", readlinkSync(link), link);
      else if (st?.isDirectory()) args.push("--ro-bind", link, link);
    }
    args.push(
      "--proc", "/proc", "--dev", "/dev",
      "--size", String(this.tmpBytes), "--tmpfs", "/tmp",
      "--ro-bind", process.execPath, BUN_IN_SANDBOX,
      "--setenv", "PATH", "/usr/bin:/bin", "--setenv", "HOME", "/tmp", "--setenv", "TMPDIR", "/tmp",
    );
    return args;
  }

  /** Null when the sandbox works; otherwise why not. Checked once per runner. */
  checkAvailable(): Promise<string | null> {
    this.available ??= (async () => {
      if (!this.bwrapPath) return "bubblewrap (bwrap) is not installed";
      try {
        const proc = Bun.spawn([this.bwrapPath, ...this.baseArgs(), BUN_IN_SANDBOX, "-e", "process.exit(0)"], {
          stdin: "ignore", stdout: "ignore", stderr: "pipe", timeout: 10_000, env: { PATH: "/usr/bin:/bin" },
        });
        const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
        return code === 0 ? null : `bubblewrap cannot create a sandbox here: ${stderr.trim().split("\n")[0] || `exit ${code}`}`;
      } catch (err: unknown) {
        return `bubblewrap could not start: ${err instanceof Error ? err.message : String(err)}`;
      }
    })();
    return this.available;
  }

  private async runIsolated(
    manifest: ModuleManifest,
    entryPath: string,
    mode: "smoke" | "invoke",
    action: string,
    payload: unknown,
    grants: string[],
    timeoutMs: number,
  ): Promise<RunResult> {
    // Fail closed: no sandbox, no run. Not a module crash, so the host does not switch it off for this.
    const unavailable = await this.checkAvailable();
    if (unavailable) return { ok: false, error: `sandbox_unavailable: ${unavailable}` };
    const root = moduleRootFor(entryPath, manifest.entry);
    if (!root) return { ok: false, error: "sandbox_unavailable: module entry does not sit inside its module folder" };
    const entryInside = resolve(MODULE_ROOT, normalize(manifest.entry));

    const args = [...this.baseArgs(), "--ro-bind", root, MODULE_ROOT, "--chdir", MODULE_ROOT];
    if (grants.includes("network:egress")) {
      // Granted network: keep the host network namespace and expose only DNS/TLS config files.
      args.splice(args.indexOf("--unshare-all") + 1, 0, "--share-net");
      for (const f of EGRESS_FILES) if (exists(f)) args.push("--ro-bind", f, f);
    }
    args.push(
      "--setenv", "CAESAR_MOD_ENTRY", entryInside,
      "--setenv", "CAESAR_MOD_MODE", mode,
      "--setenv", "CAESAR_MOD_ACTION", action,
      "--setenv", "CAESAR_MOD_GRANTS", JSON.stringify(grants),
    );

    // The result line carries a nonce sent over stdin and read before the module loads, so a module
    // cannot print a fake result. Payload also travels on stdin (no env size limit).
    const harness = `
const input = JSON.parse(await Bun.stdin.text());
const nonce = input.nonce;
const entryPath = process.env.CAESAR_MOD_ENTRY;
const mode = process.env.CAESAR_MOD_MODE;
const action = process.env.CAESAR_MOD_ACTION;
const grants = new Set(JSON.parse(process.env.CAESAR_MOD_GRANTS || "[]"));
const ctx = { grants, hasGrant(g) { return grants.has(g); } };
const done = (res, code = 0) => { process.stdout.write("\\n" + nonce + JSON.stringify(res) + "\\n", () => process.exit(code)); };
try {
  const mod = await import(entryPath);
  if (mode === "smoke") {
    if (typeof mod.smoke !== "function") done({ ok: false, error: "module does not export smoke()" });
    else if ((await mod.smoke(ctx)) === false) done({ ok: false, error: "smoke returned false" });
    else done({ ok: true });
  } else if (typeof mod.handle !== "function") done({ ok: false, error: "module does not export handle()" });
  else done({ ok: true, result: await mod.handle(action, input.payload, ctx) });
} catch (err) {
  done({ ok: false, crashed: true, error: err instanceof Error ? err.message : String(err) }, 1);
}
`;
    try {
      const nonce = `@@caesar-${randomUUID()}@@`;
      const proc = Bun.spawn([this.bwrapPath!, ...args, BUN_IN_SANDBOX, "-e", harness], {
        stdout: "pipe",
        stderr: "pipe",
        stdin: new TextEncoder().encode(JSON.stringify({ nonce, payload: payload ?? null })),
        timeout: timeoutMs,
        env: { PATH: "/usr/bin:/bin" }, // bwrap itself gets nothing from the host either
      });
      let flooded = false;
      const onOver = () => { flooded = true; proc.kill(); };
      const [stdout, stderr, exitCode] = await Promise.all([
        readCapped(proc.stdout, onOver),
        readCapped(proc.stderr, onOver),
        proc.exited,
      ]);
      if (flooded) return { ok: false, crashed: true, error: "Module output exceeded the size limit." };
      const lastLine = stdout
        .split("\n")
        .filter((l) => l.startsWith(nonce))
        .at(-1)
        ?.slice(nonce.length);
      if (lastLine) {
        try {
          const parsed = JSON.parse(lastLine) as RunResult;
          return exitCode !== 0 && !parsed.ok ? { ...parsed, crashed: true } : parsed;
        } catch {}
      }
      return {
        ok: false,
        crashed: true,
        error: exitCode !== 0
          ? stderr.trim().split("\n").at(-1) || `Module process exited with code ${exitCode}`
          : "Module process produced no result.",
      };
    } catch (err: unknown) {
      return { ok: false, crashed: true, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async runSmoke(manifest: ModuleManifest, entryPath: string, timeoutMs?: number) {
    const res = await this.runIsolated(manifest, entryPath, "smoke", "smoke", null, manifest.grants, timeoutMs ?? this.defaultTimeoutMs);
    return { ok: res.ok, ...(res.error ? { error: res.error } : {}) };
  }

  async invoke(
    manifest: ModuleManifest,
    entryPath: string,
    action: string,
    payload: unknown,
    granted: ReadonlySet<ModuleGrant>,
    timeoutMs?: number,
  ) {
    // Only grants both declared in the manifest and passed by the host reach the OS sandbox.
    const grants = [...granted].filter((g) => manifest.grants.includes(g));
    return this.runIsolated(manifest, entryPath, "invoke", action, payload, grants, timeoutMs ?? this.defaultTimeoutMs);
  }
}
