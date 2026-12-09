import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ComputerUseController,
  createHostClipboardDriver,
  createHostCuaDriver,
  probeBinary,
  smoke,
  type HostCommandRunner,
} from "../src/index.ts";

async function makeFakeBin(dir: string, name: string, executable = true): Promise<string> {
  const full = join(dir, name);
  await writeFile(full, "#!/bin/sh\nexit 0\n", "utf8");
  await chmod(full, executable ? 0o755 : 0o644);
  return full;
}

describe("modules/caesar-desktop host-drivers", () => {
  let tmp = "";
  let binLinuxWl = "";
  let binLinuxXclip = "";
  let binMac = "";
  let binWin = "";
  let binCua = "";
  let binNonExec = "";

  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), "caesar-desktop-host-"));
    binLinuxWl = await mkdtemp(join(tmp, "linux-wl-"));
    binLinuxXclip = await mkdtemp(join(tmp, "linux-xclip-"));
    binMac = await mkdtemp(join(tmp, "mac-"));
    binWin = await mkdtemp(join(tmp, "win-"));
    binCua = await mkdtemp(join(tmp, "cua-"));
    binNonExec = await mkdtemp(join(tmp, "nonexec-"));

    await makeFakeBin(binLinuxWl, "wl-paste", true);
    await makeFakeBin(binLinuxXclip, "xclip", true);
    await makeFakeBin(binMac, "pbpaste", true);
    await makeFakeBin(binWin, "powershell.exe", true);
    await makeFakeBin(binCua, "cua-driver", true);
    await makeFakeBin(binNonExec, "wl-paste", false);
  });

  afterAll(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  test("probeBinary returns null on empty PATH, rejects invalid names, and checks executable bit", () => {
    expect(probeBinary("wl-paste", "")).toBeNull();
    expect(probeBinary("", binLinuxWl)).toBeNull();
    expect(probeBinary("wl-paste\0", binLinuxWl)).toBeNull();
    expect(probeBinary("../wl-paste", binLinuxWl)).toBeNull();
    expect(probeBinary("wl-paste", binNonExec, "linux")).toBeNull();

    const found = probeBinary("wl-paste", binLinuxWl, "linux");
    expect(found).toBe(join(binLinuxWl, "wl-paste"));
  });

  test("createHostClipboardDriver cleanly reports not_connected when PATH is empty", async () => {
    const driver = createHostClipboardDriver({ platform: "linux", searchPath: "" });
    expect(driver.available).toBe(false);
    expect(driver.backend).toBeNull();
    expect(driver.binaryPath).toBeNull();

    const res = await driver.readText();
    expect(res).toEqual({ ok: false, reason: "not_connected" });
  });

  test("createHostClipboardDriver detects platform backends and invokes argv-only runner", async () => {
    const calls: string[][] = [];
    const runner: HostCommandRunner = async (argv) => {
      calls.push(argv);
      return { exitCode: 0, stdout: "copied-text", stderr: "", timedOut: false };
    };

    const wl = createHostClipboardDriver({ platform: "linux", searchPath: binLinuxWl, runner });
    expect(wl.available).toBe(true);
    expect(wl.backend).toBe("wl-paste");
    expect(await wl.readText()).toEqual({ ok: true, text: "copied-text", backend: "wl-paste" });
    expect(calls.at(-1)).toEqual([join(binLinuxWl, "wl-paste"), "--no-newline"]);

    const xclip = createHostClipboardDriver({ platform: "linux", searchPath: binLinuxXclip, runner });
    expect(xclip.available).toBe(true);
    expect(xclip.backend).toBe("xclip");
    expect(await xclip.readText()).toEqual({ ok: true, text: "copied-text", backend: "xclip" });
    expect(calls.at(-1)).toEqual([join(binLinuxXclip, "xclip"), "-selection", "clipboard", "-o"]);

    const mac = createHostClipboardDriver({ platform: "darwin", searchPath: binMac, runner });
    expect(mac.available).toBe(true);
    expect(mac.backend).toBe("pbpaste");
    expect(await mac.readText()).toEqual({ ok: true, text: "copied-text", backend: "pbpaste" });
    expect(calls.at(-1)).toEqual([join(binMac, "pbpaste")]);

    const win = createHostClipboardDriver({ platform: "win32", searchPath: binWin, runner });
    expect(win.available).toBe(true);
    expect(win.backend).toBe("powershell");
    expect(await win.readText()).toEqual({ ok: true, text: "copied-text", backend: "powershell" });
    expect(calls.at(-1)).toEqual([
      join(binWin, "powershell.exe"),
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Get-Clipboard -Raw",
    ]);
  });

  test("createHostClipboardDriver never throws on command failure or timeout", async () => {
    const failDriver = createHostClipboardDriver({
      platform: "linux",
      searchPath: binLinuxWl,
      runner: async () => ({ exitCode: 1, stdout: "", stderr: "clipboard empty", timedOut: false }),
    });
    expect(await failDriver.readText()).toEqual({
      ok: false,
      reason: "command_failed",
      detail: "clipboard empty",
    });

    const timeoutDriver = createHostClipboardDriver({
      platform: "linux",
      searchPath: binLinuxWl,
      runner: async () => ({ exitCode: -1, stdout: "", stderr: "", timedOut: true }),
    });
    expect(await timeoutDriver.readText()).toEqual({
      ok: false,
      reason: "timeout",
      detail: "wl-paste timed out",
    });

    const throwDriver = createHostClipboardDriver({
      platform: "linux",
      searchPath: binLinuxWl,
      runner: async () => {
        throw new Error("spawn error");
      },
    });
    expect(await throwDriver.readText()).toEqual({
      ok: false,
      reason: "command_failed",
      detail: "spawn error",
    });
  });

  test("createHostCuaDriver returns null when missing so ComputerUseController reports not_connected", async () => {
    const driver = createHostCuaDriver({ platform: "linux", searchPath: "" });
    expect(driver).toBeNull();

    const controller = new ComputerUseController({ driver });
    controller.enable();
    const res = await controller.snapshot();
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("not_connected");
    }
  });

  test("createHostCuaDriver invokes cua-driver via argv-only runner and integrates with ComputerUseController", async () => {
    const calls: string[][] = [];
    const runner: HostCommandRunner = async (argv) => {
      calls.push(argv);
      if (argv[1] === "snapshot") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            snapshotId: "snap-100",
            appName: "CaesarNotes",
            windowTitle: "Draft",
            platform: "linux-atspi",
            elements: [{ token: "btn-save", role: "button", name: "Save" }],
            capturedAt: "2026-12-08T12:00:00.000Z",
          }),
          stderr: "",
          timedOut: false,
        };
      }
      return {
        exitCode: 0,
        stdout: JSON.stringify({ ok: true, detail: "clicked btn-save" }),
        stderr: "",
        timedOut: false,
      };
    };

    const driver = createHostCuaDriver({ platform: "linux", searchPath: binCua, runner });
    expect(driver).not.toBeNull();
    expect(driver!.platform).toBe("linux-atspi");

    const controller = new ComputerUseController({ driver });
    controller.enable();

    const snap = await controller.snapshot({ app: "CaesarNotes" });
    expect(snap.ok).toBe(true);
    expect(calls[0]).toEqual([join(binCua, "cua-driver"), "snapshot", "--json", "--app", "CaesarNotes"]);

    const act = await controller.act({ kind: "click", snapshotId: "snap-100", token: "btn-save" });
    expect(act.ok).toBe(true);
    expect(calls[1]).toEqual([
      join(binCua, "cua-driver"),
      "act",
      "--json",
      "--kind",
      "click",
      "--snapshot-id",
      "snap-100",
      "--token",
      "btn-save",
    ]);

    // NUL bytes are rejected cleanly without invoking the runner.
    const badAct = await driver!.act({ kind: "type", snapshotId: "snap-100", text: "abc\0def" });
    expect(badAct.ok).toBe(false);
    expect(calls.length).toBe(2);
    expect(smoke()).toBe(true);
  });
});
