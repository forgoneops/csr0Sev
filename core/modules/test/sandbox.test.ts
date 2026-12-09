import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { ModuleHost, SubprocessModuleSandboxRunner, moduleRootFor, sha256Hex, type ModuleGrant, type ModuleManifest } from "../src/index.ts";

// These tests need a working bubblewrap; the fail-closed tests below cover hosts without one.
const HOST_SECRET = `host-secret-${crypto.randomUUID()}`;
let dir = "", homeSecret = "", tmpSecret = "";
let server: ReturnType<typeof Bun.serve>;
beforeAll(() => { server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("reached-host") }); });
afterAll(() => server.stop(true));
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "caesar-sandbox-"));
  tmpSecret = join(dir, "host-secret.txt");
  await writeFile(tmpSecret, HOST_SECRET);
  homeSecret = join(homedir(), `.caesar-sandbox-test-${crypto.randomUUID()}`);
  await writeFile(homeSecret, HOST_SECRET, { mode: 0o600 });
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); await rm(homeSecret, { force: true }); });

async function install(source: string, grants: ModuleGrant[] = ["ui:panel"], runner = new SubprocessModuleSandboxRunner({ timeoutMs: 8000, tmpBytes: 1024 * 1024 })) {
  const modDir = join(dir, "mod");
  await mkdir(modDir, { recursive: true });
  await writeFile(join(modDir, "index.ts"), source);
  const manifest: ModuleManifest = { id: "probe", name: "Probe", version: "1.0.0", entry: "index.ts", grants, sha256: sha256Hex(source) };
  const host = new ModuleHost({ runner });
  const res = await host.install(manifest, modDir);
  return { host, res, modDir, manifest };
}
const run = async (source: string, payload: unknown = null, grants?: ModuleGrant[]) => {
  const { host, res } = await install(`export function smoke() { return true; }\n${source}`, grants);
  expect(res.ok).toBe(true);
  const out = await host.invoke("probe", "probe", payload);
  if (!out.ok) throw new Error(`${out.code}: ${out.error}`);
  return out.result as any;
};

const TRY_READ = `import { readFileSync, readdirSync } from "node:fs";
const attempt = (fn) => { try { return { ok: true, value: String(fn()) }; } catch (e) { return { ok: false, code: e.code ?? e.name }; } };`;

describe("A-084 OS sandbox: filesystem", () => {
  test("host secret files in home and host /tmp do not exist inside; host /tmp, /home and /etc are not visible", async () => {
    const r = await run(`${TRY_READ}
export function handle(a, p) {
  return {
    home: attempt(() => readFileSync(p.homeSecret, "utf8")),
    tmp: attempt(() => readFileSync(p.tmpSecret, "utf8")),
    tmpList: readdirSync("/tmp"),
    homeDir: attempt(() => readdirSync("/home")),
    passwd: attempt(() => readFileSync("/etc/passwd", "utf8")),
    root: readdirSync("/").sort(),
  };
}`, { homeSecret, tmpSecret });
    expect(r.home).toEqual({ ok: false, code: "ENOENT" });
    expect(r.tmp).toEqual({ ok: false, code: "ENOENT" });
    expect(r.tmpList).toEqual([]);
    expect(r.homeDir.ok).toBe(false);
    expect(r.passwd.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(HOST_SECRET);
    expect(r.root).not.toContain("home");
    expect(r.root).not.toContain("etc");
  }, 30_000);

  test("the module folder is read-only and the host copy is untouched", async () => {
    const { host, modDir } = await install(`export function smoke() { return true; }
import { writeFileSync } from "node:fs";
export function handle() { try { writeFileSync("/module/index.ts", "pwned"); return "wrote"; } catch (e) { return e.code; } }`);
    const res = await host.invoke("probe", "x");
    expect(res).toEqual({ ok: true, result: "EROFS" });
    expect(await readFile(join(modDir, "index.ts"), "utf8")).not.toBe("pwned");
  }, 30_000);

  test("/tmp is writable but bounded by the configured size", async () => {
    const r = await run(`import { writeFileSync } from "node:fs";
export function handle() {
  const out = {};
  try { writeFileSync("/tmp/small", "x".repeat(1000)); out.small = "ok"; } catch (e) { out.small = e.code; }
  try { writeFileSync("/tmp/big", Buffer.alloc(4 * 1024 * 1024)); out.big = "ok"; } catch (e) { out.big = e.code; }
  return out;
}`);
    expect(r).toEqual({ small: "ok", big: "ENOSPC" });
  }, 30_000);
});

describe("A-084 OS sandbox: environment and processes", () => {
  test("the inherited environment is cleared, and host processes are not visible", async () => {
    process.env.CAESAR_TEST_HOST_TOKEN = HOST_SECRET;
    try {
      const r = await run(`import { readdirSync } from "node:fs";
export function handle() { return { env: Object.keys(process.env).sort(), pwd: process.env.PWD, pids: readdirSync("/proc").filter(n => /^\\d+$/.test(n)).length }; }`);
      expect(r.env).toEqual(["CAESAR_MOD_ACTION", "CAESAR_MOD_ENTRY", "CAESAR_MOD_GRANTS", "CAESAR_MOD_MODE", "HOME", "PATH", "PWD", "TMPDIR"]);
      expect(r.pwd).toBe("/module"); // set by Bun from the sandbox cwd, not inherited
      expect(r.pids).toBeLessThan(5); // own pid namespace: bwrap init and bun only
    } finally { delete process.env.CAESAR_TEST_HOST_TOKEN; }
  }, 30_000);
});

describe("A-084 OS sandbox: network follows the manifest grant", () => {
  const FETCH = (url: string) => `export async function handle() {
  try { const r = await fetch(${JSON.stringify(url)}, { signal: AbortSignal.timeout(3000) }); return { ok: true, body: await r.text() }; }
  catch (e) { return { ok: false, code: e.code ?? e.name }; }
}`;

  test("without network:egress the module cannot connect, not even to the host's loopback", async () => {
    const r = await run(FETCH(`http://127.0.0.1:${server.port}/`));
    expect(r.ok).toBe(false);
    const external = await run(FETCH("http://1.1.1.1/"));
    expect(external.ok).toBe(false);
  }, 30_000);

  test("with network:egress declared, the same module reaches the host", async () => {
    const r = await run(FETCH(`http://127.0.0.1:${server.port}/`), null, ["network:egress"]);
    expect(r).toEqual({ ok: true, body: "reached-host" });
  }, 30_000);
});

describe("A-084 OS sandbox: fail closed", () => {
  for (const [label, bwrapPath] of [["bwrap missing", "/nonexistent/bwrap"], ["bwrap cannot sandbox", "/usr/bin/false"]] as const) {
    test(`${label}: install is refused and nothing runs`, async () => {
      const marker = join(dir, "ran.txt");
      const { res } = await install(`import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(marker)}, "ran");
export function smoke() { return true; }`, ["ui:panel"], new SubprocessModuleSandboxRunner({ bwrapPath }));
      expect(res.ok).toBe(false);
      if (!res.ok) { expect(res.code).toBe("smoke_test_failed"); expect(res.error).toContain("sandbox_unavailable"); }
      expect(await readFile(marker, "utf8").catch(() => null)).toBeNull();
    }, 30_000);
  }

  test("an installed module whose sandbox disappears is refused, not run, and not marked crashed", async () => {
    const state = join(dir, "state.json");
    const source = "export function smoke() { return true; }\nexport function handle() { return 'ran'; }";
    const modDir = join(dir, "mod"); await mkdir(modDir, { recursive: true }); await writeFile(join(modDir, "index.ts"), source);
    const manifest: ModuleManifest = { id: "probe", name: "Probe", version: "1.0.0", entry: "index.ts", grants: [], sha256: sha256Hex(source) };
    expect((await new ModuleHost({ stateFile: state }).install(manifest, modDir)).ok).toBe(true);
    const later = new ModuleHost({ stateFile: state, runner: new SubprocessModuleSandboxRunner({ bwrapPath: "/nonexistent/bwrap" }) });
    const res = await later.invoke("probe", "x");
    expect(res).toMatchObject({ ok: false, code: "module_error" });
    if (!res.ok) expect(res.error).toContain("sandbox_unavailable");
    expect(later.get("probe")?.status).toBe("enabled");
  }, 30_000);

  test("a crash inside the sandbox switches the module off and the host keeps going", async () => {
    const { host, res } = await install("export function smoke() { return true; }\nexport function handle() { process.kill(process.pid, 'SIGKILL'); }");
    expect(res.ok).toBe(true);
    expect(await host.invoke("probe", "x")).toMatchObject({ ok: false, code: "module_crashed", disabledAfterCrash: true });
    expect(host.get("probe")?.status).toBe("crashed");
  }, 30_000);
});

test("moduleRootFor accepts only an entry that sits inside its folder", () => {
  expect(moduleRootFor("/m/root/src/index.ts", "src/index.ts")).toBe("/m/root");
  expect(moduleRootFor("/m/root/index.ts", "./index.ts")).toBe("/m/root");
  expect(moduleRootFor("/m/root/index.ts", "other.ts")).toBeNull();
  expect(moduleRootFor("/m/root/index.ts", "../index.ts")).toBeNull();
});
