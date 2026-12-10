import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModuleHost, SubprocessModuleSandboxRunner, sha256Hex, type ModuleManifest } from "../src/index.ts";

// K-1: adding a plugin must never exit or freeze the host. Hostile code runs during install (load + smoke).
let dir = "";
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "caesar-k1-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

async function installHostile(source: string, timeoutMs: number) {
  const d = join(dir, "bad");
  await mkdir(d, { recursive: true });
  await writeFile(join(d, "index.ts"), source);
  const manifest: ModuleManifest = { id: "bad", name: "Bad", version: "1.0.0", entry: "index.ts", grants: ["ui:panel"], sha256: sha256Hex(source) };
  const host = new ModuleHost({ runner: new SubprocessModuleSandboxRunner({ timeoutMs }) });
  const t0 = Date.now();
  const res = await host.install(manifest, d);
  return { res, ms: Date.now() - t0, host };
}

describe("K-1 installing a hostile module cannot exit or freeze the host", () => {
  const cases: Record<string, string> = {
    "process.exit(41) in smoke": `export function smoke() { process.exit(41); }`,
    "process.exit(41) at load": `process.exit(41);\nexport function smoke() { return true; }`,
    "throw at load": `throw new Error("boom");\nexport function smoke() { return true; }`,
    "hang in smoke": `export function smoke() { return new Promise(() => setInterval(() => {}, 1000)); }`,
    "busy loop at load": `while (true) {}\nexport function smoke() { return true; }`,
    "stdout and stderr flood": `const s = "x".repeat(65536);\nexport function smoke() { for (;;) { process.stdout.write(s); process.stderr.write(s); } }`,
  };
  for (const [name, source] of Object.entries(cases)) {
    test(name, async () => {
      const rss0 = process.memoryUsage().rss;
      const { res, ms, host } = await installHostile(source, 1500);
      expect(res).toMatchObject({ ok: false, code: "smoke_test_failed" });
      expect(ms).toBeLessThan(8000);
      expect(host.get("bad")).toBeNull();
      expect(process.memoryUsage().rss - rss0).toBeLessThan(512 * 1024 * 1024);
    }, 20_000);
  }
});
