import { describe, expect, test } from "bun:test";
import { caesarDataDir, dataHome, resolveSpawnArgv, SpawnResolveError } from "../src/index.ts";

describe("dataHome / caesarDataDir", () => {
  test("XDG_DATA_HOME wins on every platform", () => {
    expect(dataHome({ env: { XDG_DATA_HOME: "/x", HOME: "/h" }, platform: "linux" })).toBe("/x");
    expect(dataHome({ env: { XDG_DATA_HOME: "C:\\x", APPDATA: "C:\\a" }, platform: "win32" })).toBe("C:\\x");
  });
  test("linux uses HOME/.local/share, falls back to homedir when HOME is unset", () => {
    expect(caesarDataDir({ env: { HOME: "/home/k" }, platform: "linux" })).toBe("/home/k/.local/share/caesar");
    expect(caesarDataDir({ env: {}, platform: "linux", home: "/home/z" })).toBe("/home/z/.local/share/caesar");
  });
  test("windows uses APPDATA, then USERPROFILE, never HOME", () => {
    expect(caesarDataDir({ env: { APPDATA: "C:\\Users\\k\\AppData\\Roaming", HOME: "/bogus" }, platform: "win32" }))
      .toBe("C:\\Users\\k\\AppData\\Roaming\\caesar");
    expect(caesarDataDir({ env: { USERPROFILE: "C:\\Users\\k" }, platform: "win32" }))
      .toBe("C:\\Users\\k\\AppData\\Roaming\\caesar");
  });
});

describe("resolveSpawnArgv", () => {
  const shim = `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n`;
  const bin = "C:\\Users\\k\\AppData\\Roaming\\npm";
  const files: Record<string, string> = { [`${bin}\\codex.cmd`]: shim, [`${bin}\\node_modules\\@openai\\codex\\bin\\codex.js`]: "" };
  const base = {
    platform: "win32" as const,
    env: { PATH: bin },
    readFile: (p: string) => { if (!(p in files)) throw new Error("ENOENT"); return files[p]!; },
    exists: (p: string) => p in files,
  };

  test("posix is untouched", () => {
    expect(resolveSpawnArgv("claude", ["-p", "hi & del"], { platform: "linux" })).toEqual(["claude", "-p", "hi & del"]);
  });
  test("windows .exe is used directly", () => {
    const which = (n: string) => (n === "claude" ? "C:\\bin\\claude.exe" : null);
    expect(resolveSpawnArgv("claude", ["-p", "x"], { ...base, which })).toEqual(["C:\\bin\\claude.exe", "-p", "x"]);
  });
  test("npm .cmd shim runs its JS target with node, no cmd.exe", () => {
    const which = (n: string) => (n === "codex" ? `${bin}\\codex.cmd` : n === "node" ? "C:\\node\\node.exe" : null);
    const argv = resolveSpawnArgv("codex", ["exec", "a\"b & calc"], { ...base, which });
    expect(argv).toEqual(["C:\\node\\node.exe", `${bin}\\node_modules\\@openai\\codex\\bin\\codex.js`, "exec", "a\"b & calc"]);
    expect(argv.some(a => /cmd(\.exe)?$/i.test(a))).toBe(false);
  });
  test("prefers node.exe bundled next to the shim", () => {
    files[`${bin}\\node.exe`] = "";
    const which = (n: string) => (n === "codex" ? `${bin}\\codex.cmd` : "C:\\node\\node.exe");
    expect(resolveSpawnArgv("codex", [], { ...base, which })[0]).toBe(`${bin}\\node.exe`);
    delete files[`${bin}\\node.exe`];
  });
  test("node that is itself a .cmd shim is refused, not spawned", () => {
    const which = (n: string) => (n === "codex" ? `${bin}\\codex.cmd` : "C:\\volta\\node.cmd");
    try { resolveSpawnArgv("codex", [], { ...base, which }); throw new Error("no throw"); }
    catch (e) { expect((e as SpawnResolveError).code).toBe("unsupported_shim"); }
  });
  test("non-npm batch files are refused", () => {
    files["C:\\evil\\tool.bat"] = "@echo %*";
    const which = () => "C:\\evil\\tool.bat";
    expect(() => resolveSpawnArgv("tool", [], { ...base, which })).toThrow(SpawnResolveError);
  });
  test("missing binary reports not_found", () => {
    try { resolveSpawnArgv("nope", [], { ...base, which: () => null }); throw new Error("no throw"); }
    catch (e) { expect((e as SpawnResolveError).code).toBe("not_found"); }
  });
});
