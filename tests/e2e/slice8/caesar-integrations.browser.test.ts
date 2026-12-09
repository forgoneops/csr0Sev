import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createCaesarIntegrations,
  renderIntegrationsPanel,
  type CalendarItem,
  type CredentialStore,
  type MailCalendarProvider,
  type MailItem,
  type OutboundDraft,
  type ProviderId,
} from "../../../modules/caesar-integrations/src/index.ts";

class BrowserCredentialStore implements CredentialStore {
  private readonly values = new Map<ProviderId, string>();
  async get(provider: ProviderId) { return this.values.get(provider) ?? null; }
  async set(provider: ProviderId, token: string) { this.values.set(provider, token); }
  async delete(provider: ProviderId) { this.values.delete(provider); }
}

class BrowserFakeProvider implements MailCalendarProvider {
  readonly sent: OutboundDraft[] = [];
  async readMail(): Promise<MailItem[]> {
    return [{ id: "browser-mail", from: "team@example.test", to: ["owner@example.test"], subject: "Browser fixture mail", preview: "Local fake message", receivedAt: "2026-12-07T08:00:00.000Z" }];
  }
  async readCalendar(): Promise<CalendarItem[]> {
    return [{ id: "browser-event", title: "Browser fixture event", startsAt: "2026-12-08T09:00:00.000Z", endsAt: "2026-12-08T09:30:00.000Z" }];
  }
  async sendMail(_token: string, draft: OutboundDraft) { this.sent.push(structuredClone(draft)); }
}

const profileRoot = await mkdtemp(join(tmpdir(), "slice8-caesar-browser-"));
const credentials = new BrowserCredentialStore();
const provider = new BrowserFakeProvider();
await credentials.set("google", "browser-fake-token-789");
let confirmationCounter = 0;
const service = createCaesarIntegrations({
  credentials,
  providers: { google: provider, microsoft: provider },
  createId: () => `browser-confirm-${++confirmationCounter}`,
  now: () => new Date("2026-12-07T12:00:00.000Z"),
});
let pageState: { messages: MailItem[]; events: CalendarItem[]; confirmation: Awaited<ReturnType<typeof service.prepareSend>>["confirmation"] | null; status: string } = {
  messages: [], events: [], confirmation: null, status: "",
};

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mail and calendar connections</title><style>
body{font:16px/1.5 system-ui,sans-serif;background:#f4f6f4;color:#17231e;margin:0;padding:clamp(16px,4vw,48px)}main{max-width:760px;margin:auto}.caesar-integrations{background:white;border:1px solid #d5dfd9;border-radius:14px;padding:20px}.caesar-integrations section{background:#f4f8f5;border:1px solid #b9c9bf;border-radius:10px;padding:16px;margin-top:18px}button{padding:10px 14px;border:0;border-radius:8px;background:#175b45;color:white;font:inherit;cursor:pointer;margin:4px}label{display:block;margin:10px 0}input,textarea{display:block;width:min(100%,520px);box-sizing:border-box;padding:9px;font:inherit}output{display:block;margin-top:12px}@media(max-width:500px){h1{font-size:1.55rem}}
</style></head><body><main><h1>Connected mail</h1><div id="panel">${renderIntegrationsPanel({ connections: await service.connections() })}</div></main><script>
const panel=document.querySelector('#panel');
async function request(action,data={}){const r=await fetch('/api/action',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,...data})});const d=await r.json();panel.innerHTML=d.html;}
panel.addEventListener('click',e=>{const b=e.target.closest('button[data-action]');if(!b)return;const action=b.dataset.action;if(action==='read-mail'||action==='read-calendar')void request(action);if(action==='confirm-send'||action==='cancel-send')void request(action,{id:b.dataset.confirmationId});});
panel.addEventListener('submit',e=>{const f=e.target.closest('form[data-action="prepare-send"]');if(!f)return;e.preventDefault();const d=new FormData(f);void request('prepare-send',{to:d.get('to'),subject:d.get('subject'),body:d.get('body')});});
</script></body></html>`;

const server = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/") return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    if (url.pathname !== "/api/action" || request.method !== "POST") return new Response("not found", { status: 404 });
    const b = await request.json() as Record<string, unknown>;
    let status = "";
    if (b.action === "read-mail") {
      const result = await service.readMail("google");
      pageState.messages = result.messages ?? []; status = result.error ?? "Mail loaded";
    } else if (b.action === "read-calendar") {
      const result = await service.readCalendar("google");
      pageState.events = result.events ?? []; status = result.error ?? "Calendar loaded";
    } else if (b.action === "prepare-send") {
      const result = await service.prepareSend("google", { to: String(b.to ?? ""), subject: String(b.subject ?? ""), body: String(b.body ?? "") });
      pageState.confirmation = result.confirmation ?? null; status = result.error ?? "Review the message";
    } else if (b.action === "confirm-send") {
      const result = await service.confirmSend(String(b.id ?? ""));
      pageState.confirmation = null; status = result.sent ? "Message sent" : result.error ?? "Send failed";
    } else if (b.action === "cancel-send") {
      await service.cancelSend(String(b.id ?? "")); pageState.confirmation = null; status = "Send cancelled";
    }
    pageState.status = status;
    return Response.json({ html: renderIntegrationsPanel({ connections: await service.connections(), ...pageState }) });
  },
});

afterAll(async () => { server.stop(true); await rm(profileRoot, { recursive: true, force: true }); });

test("fake mail/calendar and confirmation card work in Chromium at desktop and phone widths", async () => {
  const chromium = Bun.which("chromium");
  if (!chromium) throw new Error("Browser harness unavailable: chromium is not installed.");
  const browser = Bun.spawn([chromium, "--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${join(profileRoot, "profile")}`, "--no-first-run", "about:blank"], { stdout: "ignore", stderr: "pipe" });
  let output = "", wsUrl = "";
  const reader = browser.stderr.getReader();
  try {
    const deadline = Date.now() + 15_000;
    while (!wsUrl && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      output += new TextDecoder().decode(value);
      wsUrl = output.match(/ws:\/\/[^\s]+/)?.[0] ?? "";
    }
    if (!wsUrl) throw new Error(`Chromium DevTools did not start: ${output.slice(-800)}`);
    void (async () => { try { while (!(await reader.read()).done) {} } catch {} })();
    const port = new URL(wsUrl).port;
    const tab = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json() as { webSocketDebuggerUrl: string };
    const socket = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => { socket.onopen = () => resolve(); socket.onerror = () => reject(new Error("DevTools websocket failed")); });
    let nextId = 0;
    const pending = new Map<number, (message: any) => void>();
    const errors: string[] = [];
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) { pending.get(message.id)?.(message); pending.delete(message.id); return; }
      if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
      if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") errors.push(message.params.args.map((x: any) => x.value ?? x.description).join(" "));
    };
    const send = (method: string, params: Record<string, unknown> = {}) => new Promise<any>((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, (message) => message.error ? reject(new Error(message.error.message)) : resolve(message.result));
      socket.send(JSON.stringify({ id, method, params }));
    });
    await send("Runtime.enable"); await send("Page.enable");
    const evaluate = async (expression: string) => {
      const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.result?.description ?? "page expression failed");
      return result.result.value;
    };
    await send("Page.navigate", { url: `http://127.0.0.1:${server.port}/` });
    await Bun.sleep(200);
    expect(await evaluate("document.querySelector('#caesar-integrations-title')?.textContent")).toBe("Mail and calendar");

    for (const width of [1440, 390]) {
      pageState = { messages: [], events: [], confirmation: null, status: "" };
      await send("Emulation.setDeviceMetricsOverride", { width, height: width === 390 ? 844 : 960, deviceScaleFactor: 1, mobile: width === 390 });
      await evaluate("location.reload()"); await Bun.sleep(120);
      await evaluate("document.querySelector('[data-action=read-mail]').click()"); await Bun.sleep(80);
      expect(await evaluate("document.querySelector('[aria-label=Mail]').innerText")).toContain("Browser fixture mail");
      expect(await evaluate("document.body.innerText")).not.toContain("browser-fake-token-789");
      await evaluate("document.querySelector('[data-action=read-calendar]').click()"); await Bun.sleep(80);
      expect(await evaluate("document.querySelector('[aria-label=Calendar]').innerText")).toContain("Browser fixture event");
      await evaluate("document.querySelector('[name=to]').value='recipient@example.test';document.querySelector('[name=subject]').value='Browser confirmation';document.querySelector('[name=body]').value='Fixture message';document.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))"); await Bun.sleep(80);
      expect(await evaluate("document.querySelector('[role=alertdialog] [data-confirm-recipient]').textContent")).toBe("recipient@example.test");
      expect(await evaluate("document.querySelector('[data-confirm-body]').textContent")).toBe("Fixture message");
      expect(provider.sent).toHaveLength((width === 390) ? 1 : 0);
      await evaluate("document.querySelector('[data-action=confirm-send]').click()"); await Bun.sleep(80);
      expect(provider.sent).toHaveLength(width === 390 ? 2 : 1);
      expect(await evaluate("document.querySelector('output').textContent")).toBe("Message sent");
    }
    expect(errors).toEqual([]);
    socket.close();
  } finally {
    browser.kill();
  }
}, 60_000);
