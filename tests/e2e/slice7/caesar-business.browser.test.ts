import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BusinessStore, SkillsManager } from "../../../modules/caesar-business/src/index.ts";

const root = await mkdtemp(join(tmpdir(), "slice7-business-browser-"));
let business = new BusinessStore({ filePath: join(root, "business.json") });
const skillsDir = join(root, "skills");
const skills = new SkillsManager({ skillsDir });
await mkdir(join(skillsDir, "work"), { recursive: true });
await writeFile(join(skillsDir, "work", "brief.md"), "# Browser Brief\nSummarize project updates #work\n", "utf8");

const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Business overview fixture</title><style>
body{font:16px/1.5 system-ui,sans-serif;background:#f4f6f4;color:#17231e;margin:0;padding:clamp(16px,4vw,48px)}main{max-width:900px;margin:auto}section{background:white;border:1px solid #d5dfd9;border-radius:14px;padding:20px;margin:16px 0}.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px}.metric{padding:14px;background:#eef3ef;border-radius:10px}button{padding:10px 14px;border:0;border-radius:9px;background:#175b45;color:white;font:inherit;cursor:pointer}button:focus-visible{outline:3px solid #e4a052}output{display:block;margin-top:12px}@media(max-width:500px){h1{font-size:1.9rem}}
</style></head><body><main><p>CAESAR · BUSINESS</p><h1>Business overview</h1><section><h2>Figures</h2><div id="metrics" class="metrics"></div><button id="record" type="button">Record fixture figure</button><output id="business-status" role="status"></output></section><section><h2>Skills</h2><ul id="skills"></ul><button id="audit" type="button">Audit selected skill</button><output id="skill-status" role="status"></output></section></main><script type="module">
const metrics=document.querySelector('#metrics'),skills=document.querySelector('#skills');
async function load(){const r=await fetch('/api/business/overview');const d=await r.json();metrics.replaceChildren(...d.overview.map(f=>{const el=document.createElement('article');el.className='metric';el.dataset.metric=f.key;el.textContent=f.state==='connected'?f.label+': '+f.value+' '+f.unit:f.label+': Not connected';return el}));const s=await fetch('/api/business/skills');const data=await s.json();skills.replaceChildren(...data.cards.map(c=>{const li=document.createElement('li');li.dataset.skill=c.id;li.textContent=c.name+' · '+c.path;return li}));}
document.querySelector('#record').addEventListener('click',async()=>{const r=await fetch('/api/business/figure',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({key:'inbound_leads',value:7,source:'browser-fixture'})});const d=await r.json();document.querySelector('#business-status').textContent=d.figure.source;await load()});
document.querySelector('#audit').addEventListener('click',async()=>{const id=skills.querySelector('li')?.dataset.skill;const r=await fetch('/api/business/skills/audit',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id})});const d=await r.json();document.querySelector('#skill-status').textContent=d.audit.safe?'Safe · '+d.card.name:'Review required'});
await load();
</script></body></html>`;

const server = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/favicon.ico") return new Response(null, { status: 204 });
    if (url.pathname === "/") return new Response(page, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    if (url.pathname === "/api/business/overview" && request.method === "GET") return Response.json(await business.getPage());
    if (url.pathname === "/api/business/figure" && request.method === "POST") {
      const body = await request.json() as { key: string; value: number; source: string };
      return Response.json({ figure: await business.recordFigure(body) });
    }
    if (url.pathname === "/api/business/skills" && request.method === "GET") return Response.json(await skills.scan());
    if (url.pathname === "/api/business/skills/audit" && request.method === "POST") {
      const body = await request.json() as { id: string };
      const read = await skills.readSkill(body.id);
      return read ? Response.json(read) : Response.json({ error: "not_found" }, { status: 404 });
    }
    return new Response("not found", { status: 404 });
  },
});

afterAll(async () => { server.stop(true); await rm(root, { recursive: true, force: true }); });

test("caesar-business module APIs render and act in a local Chromium browser at desktop and phone sizes", async () => {
  const chromium = Bun.which("chromium");
  if (!chromium) throw new Error("Browser harness unavailable: chromium is not installed.");
  const profile = join(root, "chromium-profile");
  const browser = Bun.spawn([chromium, "--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], { stdout: "ignore", stderr: "pipe" });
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
    if (!wsUrl) throw new Error(`Browser harness could not start Chromium DevTools: ${output.slice(-1000)}`);
    void (async () => { try { while (!(await reader.read()).done) {} } catch {} })();
    const port = new URL(wsUrl).port;
    const tab = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json() as { webSocketDebuggerUrl: string };
    const socket = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => { socket.onopen = () => resolve(); socket.onerror = () => reject(new Error("Browser DevTools websocket failed.")); });
    let id = 0;
    const pending = new Map<number, (message: any) => void>();
    const errors: string[] = [];
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) { pending.get(message.id)?.(message); pending.delete(message.id); return; }
      if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
      if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") errors.push(message.params.args.map((arg: any) => arg.value ?? arg.description).join(" "));
      if (message.method === "Log.entryAdded" && message.params.entry.level === "error") errors.push(message.params.entry.text);
    };
    const send = (method: string, params: Record<string, unknown> = {}) => new Promise<any>((resolve, reject) => {
      const requestId = ++id;
      pending.set(requestId, (message) => message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result));
      socket.send(JSON.stringify({ id: requestId, method, params }));
    });
    await send("Runtime.enable"); await send("Page.enable"); await send("Log.enable");
    const evaluate = async (expression: string) => {
      const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.result?.description ?? "Browser expression failed.");
      return result.result.value;
    };
    await send("Page.navigate", { url: `http://127.0.0.1:${server.port}/` });
    await Bun.sleep(400);
    expect(await evaluate("document.querySelector('h1')?.textContent")).toBe("Business overview");

    for (const width of [1440, 390]) {
      business = new BusinessStore({ filePath: join(root, `business-${width}.json`) });
      await send("Emulation.setDeviceMetricsOverride", { width, height: width === 390 ? 844 : 960, deviceScaleFactor: 1, mobile: width === 390 });
      await evaluate("location.reload()");
      await Bun.sleep(200);
      expect(await evaluate("document.querySelector('[data-metric=\"inbound_leads\"]').textContent")).toContain("Not connected");
      expect(await evaluate("document.querySelector('#skills').innerText")).toContain("Browser Brief");
      await evaluate("document.querySelector('#record').click()");
      await Bun.sleep(70);
      expect(await evaluate("document.querySelector('[data-metric=\"inbound_leads\"]').textContent")).toContain("7 count");
      expect(await evaluate("document.querySelector('#business-status').textContent")).toBe("browser-fixture");
      await evaluate("document.querySelector('#audit').click()");
      await Bun.sleep(70);
      expect(await evaluate("document.querySelector('#skill-status').textContent")).toContain("Safe · Browser Brief");
    }
    expect(errors).toEqual([]);
    socket.close();
  } finally { browser.kill(); }
}, 60_000);
