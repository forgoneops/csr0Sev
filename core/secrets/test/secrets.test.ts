import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { chmod, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSecretsApiHandler, SecretsError, SecretsService, type CommandRunner } from "../src/index.ts";

// Dummy values only; no real credential is ever written.
const SECRET = "sk-test-DUMMY-not-a-real-key-7f3a";
let dir = "";
afterEach(async () => { if (dir) await rm(dir, { recursive: true, force: true }); dir = ""; });
const tmp = async () => (dir = await mkdtemp(join(tmpdir(), "caesar-secrets-")));
const mode = async (p: string) => (await stat(p)).mode & 0o777;

/** In-memory stand-in for `secret-tool`; records every argv so tests can prove secrets never travel in argv. */
function fakeKeyring(opts: { broken?: boolean; missing?: boolean } = {}) {
  const items = new Map<string, string>(), calls: string[][] = [];
  const runner: CommandRunner = async (argv, input) => {
    calls.push(argv);
    if (opts.missing) return { code: 127, stdout: "", stderr: "" };
    const [, cmd, ...rest] = argv;
    if (cmd === "--version") return { code: 0, stdout: "secret-tool 0.21", stderr: "" };
    if (opts.broken) return { code: 1, stdout: "", stderr: "Cannot autolaunch D-Bus" };
    const key = rest.filter(a => !a.startsWith("--")).join("|");
    if (cmd === "store") { items.set(key, input ?? ""); return { code: 0, stdout: "", stderr: "" }; }
    if (cmd === "lookup") return items.has(key) ? { code: 0, stdout: items.get(key)!, stderr: "" } : { code: 1, stdout: "", stderr: "" };
    if (cmd === "clear") { items.delete(key); return { code: 0, stdout: "", stderr: "" }; }
    return { code: 2, stdout: "", stderr: "" };
  };
  return { runner, items, calls };
}

describe("backend choice and status (A-044)", () => {
  test("keyring preferred when the round-trip probe passes; probe leaves nothing behind", async () => {
    const kr = fakeKeyring();
    const s = new SecretsService({ filePath: join(await tmp(), "secrets.json"), runner: kr.runner });
    expect(await s.init()).toEqual({ backend: "keyring", fallback: false, keyringAvailable: true, reason: null, permissionsRepaired: false });
    expect(kr.items.size).toBe(0);
    await s.set("openai.api-key", SECRET);
    expect(await s.get("openai.api-key")).toBe(SECRET);
    expect(await s.names()).toEqual(["openai.api-key"]);
    expect(kr.calls.flat().some(a => a.includes(SECRET))).toBe(false); // stdin only, never argv
    expect(await readdir(dir)).not.toContain("secrets.json"); // no plaintext copy
    expect(await mode(join(dir, "secret-names.json"))).toBe(0o600);
    expect(await s.delete("openai.api-key")).toBe(true);
    expect(await s.get("openai.api-key")).toBeNull();
    expect(await s.names()).toEqual([]);
  });

  for (const [label, opts, reason] of [["unreachable keyring", { broken: true }, "keyring_unavailable"], ["missing secret-tool", { missing: true }, "keyring_tool_missing"]] as const) {
    test(`${label} falls back to a 0600 file and says so`, async () => {
      const s = new SecretsService({ filePath: join(await tmp(), "data", "secrets.json"), runner: fakeKeyring(opts).runner });
      const st = await s.init();
      expect(st).toMatchObject({ backend: "file", fallback: true, keyringAvailable: false, reason });
      await s.set("anthropic", SECRET);
      expect(await mode(join(dir, "data", "secrets.json"))).toBe(0o600);
      expect(await mode(join(dir, "data"))).toBe(0o700);
      expect((await readdir(join(dir, "data"))).filter(f => f.endsWith(".tmp"))).toEqual([]);
      expect(await s.get("anthropic")).toBe(SECRET);
    });
  }

  test("a fallback file with loose permissions is tightened and reported", async () => {
    const file = join(await tmp(), "secrets.json");
    await writeFile(file, JSON.stringify({ old: "x" })); await chmod(file, 0o644);
    const s = new SecretsService({ filePath: file, keyring: false });
    expect((await s.init()).permissionsRepaired).toBe(true);
    expect(await mode(file)).toBe(0o600);
  });

  test("an unreadable fallback file is never overwritten", async () => {
    const file = join(await tmp(), "secrets.json");
    await writeFile(file, "{corrupt", { mode: 0o600 });
    const s = new SecretsService({ filePath: file, keyring: false });
    await expect(s.init()).rejects.toThrow("backend_failed");
  });

  test("names and values are validated", async () => {
    const s = new SecretsService({ filePath: join(await tmp(), "secrets.json"), keyring: false });
    await s.init();
    for (const bad of ["", "../x", "A B", "x".repeat(65)]) await expect(s.set(bad, "v")).rejects.toBeInstanceOf(SecretsError);
    for (const bad of ["", "a\0b", "x".repeat(64 * 1024 + 1)]) await expect(s.set("ok", bad)).rejects.toThrow("invalid_value");
  });
});

describe("redaction: secrets never in responses or logs", () => {
  test("HTTP API stores values but never returns them; agents are refused", async () => {
    const s = new SecretsService({ filePath: join(await tmp(), "secrets.json"), keyring: false });
    await s.init();
    const api = createSecretsApiHandler(s);
    const logs = [spyOn(console, "log"), spyOn(console, "error"), spyOn(console, "warn"), spyOn(console, "info")];
    const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
      const res = (await api(new Request("http://127.0.0.1" + path, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })))!;
      const text = await res.text();
      expect(text).not.toContain(SECRET);
      expect(res.headers.get("cache-control")).toBe("no-store");
      return { status: res.status, json: JSON.parse(text) };
    };
    expect(await call("PUT", "/api/secrets/openai", { value: SECRET })).toMatchObject({ status: 200, json: { ok: true, stored: true, status: { backend: "file", fallback: true } } });
    expect((await call("GET", "/api/secrets")).json).toMatchObject({ names: ["openai"], status: { fallback: true } });
    expect((await call("GET", "/api/secrets/openai")).json).toEqual({ ok: true, name: "openai", exists: true });
    expect((await call("PUT", "/api/secrets/bad%20name", { value: SECRET })).json).toEqual({ ok: false, error: "invalid_name" });
    expect((await call("PUT", "/api/secrets/openai", { value: SECRET }, { "x-caesar-role": "agent" })).status).toBe(403);
    expect((await call("GET", "/api/secrets", undefined, { authorization: "Bearer agent-1" })).status).toBe(403);
    expect((await call("DELETE", "/api/secrets/openai")).json).toEqual({ ok: true, name: "openai", deleted: true });
    expect(await api(new Request("http://127.0.0.1/api/chat/sessions"))).toBeNull();
    for (const spy of logs) { expect(JSON.stringify(spy.mock.calls)).not.toContain(SECRET); spy.mockRestore(); }
  });

  test("redact() masks known values and serialising the service leaks nothing", async () => {
    const s = new SecretsService({ filePath: join(await tmp(), "secrets.json"), keyring: false });
    await s.init(); await s.set("k", SECRET);
    expect(s.redact(`auth failed for ${SECRET}!`)).toBe("auth failed for [redacted]!");
    expect(JSON.stringify({ s })).not.toContain(SECRET);
  });
});

// Opt-in: CAESAR_TEST_REAL_KEYRING=1 exercises the host keyring with a dummy value and removes it.
test.skipIf(process.env.CAESAR_TEST_REAL_KEYRING !== "1")("real OS keyring round trip", async () => {
  const s = new SecretsService({ filePath: join(await tmp(), "secrets.json") });
  expect((await s.init()).backend).toBe("keyring");
  const name = `test-${Date.now()}`;
  await s.set(name, SECRET);
  expect(await s.get(name)).toBe(SECRET);
  expect(await s.delete(name)).toBe(true);
  expect(await s.get(name)).toBeNull();
});
