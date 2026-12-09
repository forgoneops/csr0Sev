import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handle, planHash, type Mission } from "../../../modules/caesar-missions/src/index.ts";

const root = await mkdtemp(join(tmpdir(), "slice7-missions-browser-"));
let mission: Mission | null = null;
const PLAN = '[{"agent":"ada","title":"Collect evidence","needs":[]},{"agent":"bo","title":"Write recommendation","needs":[0]}]';
const at = (minute: number) => new Date(Date.parse("2026-12-07T10:00:00Z") + minute * 60_000).toISOString();
const view = () => mission ? (handle("view", { mission, lang: "en" }) as any).view : null;
const update = (action: string, payload: Record<string, unknown>) => {
  const result = handle(action, payload) as any;
  if (result.ok && result.mission) mission = result.mission;
  return result;
};

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Caesar mission fixture</title><style>
body{font:16px/1.5 system-ui,sans-serif;background:#f4f6f4;color:#17231e;margin:0;padding:clamp(16px,4vw,48px)}main{max-width:900px;margin:auto}section{background:white;border:1px solid #d5dfd9;border-radius:14px;padding:20px;margin:16px 0}.card{padding:12px;background:#eef3ef;border-radius:10px;margin:8px 0}button{padding:10px 14px;border:0;border-radius:9px;background:#175b45;color:white;font:inherit;cursor:pointer}button:focus-visible{outline:3px solid #e4a052}output{display:block;margin:10px 0}progress{width:100%;height:14px;accent-color:#175b45}@media(max-width:500px){h1{font-size:1.9rem}}
</style></head><body><main><p>CAESAR · MISSIONS</p><h1>Caesar Missions</h1><section><p id="status" role="status">No mission</p><p id="objective"></p><progress id="progress" max="100" value="0"></progress><span id="progress-label"></span><ol id="steps"></ol><output id="result" aria-live="polite"></output><button id="create" type="button">Create mission</button><button id="plan" type="button" hidden>Generate plan</button><button id="approve" type="button" hidden>Approve plan</button><button id="complete" type="button" hidden>Complete work</button><button id="accept" type="button" hidden>Accept result</button></section></main><script type="module">
const q=s=>document.querySelector(s);let state=null;
async function post(path,body={},owner=false){const headers={'content-type':'application/json'};if(owner)headers['x-caesar-role']='owner';const r=await fetch(path,{method:'POST',headers,body:JSON.stringify(body)});return r.json()}
function render(data){state=data?.mission??null;const v=data?.view??null;q('#status').textContent=v?.statusText??'No mission';q('#objective').textContent=v?.objective??'';q('#progress').value=v?.progress.percent??0;q('#progress-label').textContent=v? v.progress.done+' of '+v.progress.total+' complete':'';q('#steps').replaceChildren(...(v?.cards??[]).map(c=>{const li=document.createElement('li');li.className='card';li.dataset.step=String(c.idx);li.textContent=c.title+' · '+c.agent+' · '+c.status;return li}));q('#create').hidden=!!v;q('#plan').hidden=v?.status!=='planning';q('#approve').hidden=v?.status!=='awaiting_approval';q('#complete').hidden=v?.status!=='running';q('#accept').hidden=v?.status!=='review';}
async function refresh(){const r=await fetch('/api/mission');render(await r.json())}
q('#create').addEventListener('click',async()=>{const r=await post('/api/create');q('#result').textContent=r.commands?.[0]?.type??r.error;await refresh()});
q('#plan').addEventListener('click',async()=>{const r=await post('/api/plan');q('#result').textContent=r.commands?.[0]?.reason??r.error;await refresh()});
q('#approve').addEventListener('click',async()=>{const r=await post('/api/missions/BROWSER-S7/approve',{},true);q('#result').textContent=r.commands?.map(c=>c.type).join(', ')??r.error;await refresh()});
q('#complete').addEventListener('click',async()=>{const r=await post('/api/complete');q('#result').textContent=r.commands?.[0]?.reason??r.error;await refresh()});
q('#accept').addEventListener('click',async()=>{const r=await post('/api/accept');q('#result').textContent=r.commands?.find(c=>c.type==='file_document')?.documents.map(d=>d.path).join(', ')??r.error;await refresh()});
await refresh();
</script></body></html>`;

const server = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/favicon.ico") return new Response(null, { status: 204 });
    if (url.pathname === "/") return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    if (url.pathname === "/api/mission" && request.method === "GET") return Response.json({ mission, view: view() });
    if (request.method !== "POST") return new Response("not found", { status: 404 });
    if (url.pathname === "/api/create") {
      const result = update("create", { id: "BROWSER-S7", objective: "Deliver a sourced recommendation", team: ["ada", "bo"], limits: { timeMin: 60, maxSteps: 4, length: "short" }, now: at(0) });
      return Response.json(result);
    }
    if (!mission) return Response.json({ ok: false, error: "no_mission" }, { status: 409 });
    if (url.pathname === "/api/plan") return Response.json(update("plan_result", { mission, text: PLAN, now: at(1) }));
    if (url.pathname === "/api/missions/BROWSER-S7/approve") {
      if (request.headers.get("x-caesar-role") !== "owner") return Response.json({ ok: false, error: "owner_only" }, { status: 403 });
      const approved = update("approve", { mission, principal: { role: "owner", id: "owner" }, approval: { planHash: planHash(mission) }, now: at(2) });
      if (!approved.ok) return Response.json(approved, { status: 400 });
      const placed = approved.commands.filter((c: any) => c.type === "create_card").map((c: any) => ({ idx: c.stepIdx, cardId: `browser-card-${c.stepIdx}` }));
      return Response.json(update("cards_placed", { mission, placed, now: at(3) }));
    }
    if (url.pathname === "/api/complete") {
      let latest: any = { ok: true, mission, commands: [] };
      let minute = 8;
      while (mission.status === "running") {
        const step = mission.steps.find((candidate) => candidate.status === "running");
        if (!step) break;
        latest = update("sweep", { mission, observed: [{ cardId: step.cardId, state: "done", documents: { attachments: `docs/browser-step-${step.idx}.md` } }], now: at(minute++) });
        if (!latest.ok || latest.mission.status === "stopped") break;
      }
      return Response.json(latest);
    }
    if (url.pathname === "/api/accept") return Response.json(update("control", { mission, principal: { role: "owner", id: "owner" }, action: "accept", now: at(20) }));
    return new Response("not found", { status: 404 });
  },
});

afterAll(async () => { server.stop(true); await rm(root, { recursive: true, force: true }); });

test("Caesar mission flow renders and changes state in a local Chromium browser at desktop and phone sizes", async () => {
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
    expect(await evaluate("document.querySelector('h1')?.textContent")).toBe("Caesar Missions");

    for (const width of [1440, 390]) {
      mission = null;
      await send("Emulation.setDeviceMetricsOverride", { width, height: width === 390 ? 844 : 960, deviceScaleFactor: 1, mobile: width === 390 });
      await evaluate("location.reload()"); await Bun.sleep(200);
      await evaluate("document.querySelector('#create').click()"); await Bun.sleep(60);
      expect(await evaluate("document.querySelector('#status').textContent")).toBe("Planning");
      await evaluate("document.querySelector('#plan').click()"); await Bun.sleep(60);
      expect(await evaluate("document.querySelector('#status').textContent")).toBe("Waiting for your approval");
      expect(await evaluate("document.querySelector('#approve').hidden")).toBe(false);
      await evaluate("document.querySelector('#approve').click()"); await Bun.sleep(60);
      expect(await evaluate("document.querySelector('#status').textContent")).toBe("Running");
      expect(await evaluate("document.querySelector('#steps').innerText")).toContain("Collect evidence · ada · running");
      await evaluate("document.querySelector('#complete').click()"); await Bun.sleep(60);
      expect(await evaluate("document.querySelector('#status').textContent")).toBe("Waiting for your review");
      expect(await evaluate("document.querySelector('#progress-label').textContent")).toBe("2 of 2 complete");
      await evaluate("document.querySelector('#accept').click()"); await Bun.sleep(60);
      expect(await evaluate("document.querySelector('#status').textContent")).toBe("Delivered");
      expect(await evaluate("document.querySelector('#result').textContent")).toContain("docs/browser-step-0.md");
    }
    expect(errors).toEqual([]);
    socket.close();
  } finally { browser.kill(); }
}, 60_000);
