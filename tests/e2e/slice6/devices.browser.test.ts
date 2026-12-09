import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnectedDeviceRegistry, createDeviceApi } from "../../../modules/caesar-devices/src/index.ts";

const temp = await mkdtemp(join(tmpdir(), "caesar-devices-browser-"));
const registry = new ConnectedDeviceRegistry({ filePath: join(temp, "devices.json") });
const api = createDeviceApi(registry, { authorizeOwner: (request) => request.headers.get("x-caesar-role") === "owner" });
const staticFiles = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/devices.js", ["devices.js", "text/javascript; charset=utf-8"]],
  ["/devices.css", ["devices.css", "text/css; charset=utf-8"]],
]);
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/favicon.ico") return new Response(null, { status: 204 });
    if (url.pathname.startsWith("/api/devices")) return (await api(request)) ?? new Response("not found", { status: 404 });
    const file = staticFiles.get(url.pathname);
    if (!file) return new Response("not found", { status: 404 });
    return new Response(await readFile(new URL(`../../../modules/caesar-devices/ui/${file[0]}`, import.meta.url)), {
      headers: { "content-type": file[1]!, "cache-control": "no-store" },
    });
  },
});

afterAll(async () => {
  server.stop(true);
  await rm(temp, { recursive: true, force: true });
});

test("connected-device panel pairs, scopes receive categories, and forgets at desktop and phone widths", async () => {
  const chromium = Bun.which("chromium");
  if (!chromium) throw new Error("Browser harness unavailable: chromium is not installed.");
  const profile = join(temp, "chromium-profile");
  const browser = Bun.spawn([chromium, "--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], {
    stdout: "ignore", stderr: "pipe",
  });
  let browserOut = "";
  let wsUrl = "";
  const reader = browser.stderr.getReader();
  const deadline = Date.now() + 15_000;
  try {
    while (!wsUrl && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      browserOut += new TextDecoder().decode(value);
      wsUrl = browserOut.match(/ws:\/\/[^\s]+/)?.[0] ?? "";
    }
    if (!wsUrl) throw new Error(`Browser harness could not start Chromium DevTools: ${browserOut.slice(-1000)}`);
    void (async () => { try { while (!(await reader.read()).done) {} } catch {} })();

    const debugPort = new URL(wsUrl).port;
    const tab = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT" })).json() as { webSocketDebuggerUrl: string };
    const socket = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => { socket.onopen = () => resolve(); socket.onerror = () => reject(new Error("Browser harness websocket failed.")); });
    let sequence = 0;
    const pending = new Map<number, (value: any) => void>();
    const consoleErrors: string[] = [];
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) { pending.get(message.id)?.(message); pending.delete(message.id); return; }
      if (message.method === "Runtime.exceptionThrown") consoleErrors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
      if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") consoleErrors.push(message.params.args.map((arg: any) => arg.value ?? arg.description).join(" "));
      if (message.method === "Log.entryAdded" && message.params.entry.level === "error") consoleErrors.push(message.params.entry.text);
    };
    const send = (method: string, params: Record<string, unknown> = {}) => new Promise<any>((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, (message) => message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result));
      socket.send(JSON.stringify({ id, method, params }));
    });
    await send("Runtime.enable"); await send("Page.enable"); await send("Log.enable");
    const evaluate = async (expression: string) => {
      const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    };
    const screenshot = async (name: string) => {
      const shot = await send("Page.captureScreenshot", { format: "png" });
      await Bun.write(join(temp, name), Buffer.from(shot.data, "base64"));
    };

    await send("Page.navigate", { url: `http://127.0.0.1:${server.port}/` });
    await Bun.sleep(700);
    expect(await evaluate("document.querySelector('h1')?.textContent")).toBe("Connected devices");

    for (const width of [1440, 390]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height: width === 390 ? 844 : 960, deviceScaleFactor: 1, mobile: width === 390 });
      await evaluate("document.querySelector('#new-pairing').click()");
      await Bun.sleep(100);
      const challenge = await evaluate("({challengeId:document.querySelector('#pairing-code').dataset.challengeId,code:document.querySelector('#pairing-code').textContent})");
      expect(challenge.code).toMatch(/^[A-Za-z0-9_-]{40,}$/);
      expect(await evaluate("document.querySelector('#pairing-expiry').textContent")).toContain("Expires");
      const claimPayload = JSON.stringify({ challengeId: challenge.challengeId, code: challenge.code, deviceName: `Browser ${width}` });
      const claimResult = await evaluate(`fetch('/api/devices/pair/claim',{method:'POST',headers:{'content-type':'application/json'},body:${JSON.stringify(claimPayload)}}).then(r=>r.json())`);
      expect(claimResult.ok).toBe(true);
      await evaluate("document.querySelector('#refresh-devices').click()");
      await Bun.sleep(100);
      expect(await evaluate("document.querySelector('#device-list').innerText")).toContain(`Browser ${width}`);
      const beforeToggle = await evaluate("document.querySelector('[aria-label^=\"Documents on\"]').checked");
      expect(beforeToggle).toBe(false);
      await evaluate("document.querySelector('[aria-label^=\"Documents on\"]').click()");
      await Bun.sleep(100);
      expect(await evaluate("document.querySelector('[aria-label^=\"Documents on\"]').checked")).toBe(true);
      expect(await evaluate("document.querySelector('#status').textContent")).toContain("Documents enabled");
      await screenshot(`devices-${width}-enabled.png`);
      await evaluate("document.querySelector('.forget').click()");
      await Bun.sleep(100);
      expect(await evaluate("document.querySelector('#device-list').children.length")).toBe(0);
      expect(await evaluate("document.querySelector('#empty-state').hidden")).toBe(false);
    }
    expect(consoleErrors).toEqual([]);
    socket.close();
  } finally {
    browser.kill();
  }
}, 60_000);
