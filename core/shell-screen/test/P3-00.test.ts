import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createShellServer, sampleRegistry } from "../src/index.ts";

let server: Awaited<ReturnType<typeof createShellServer>> | undefined;
let dir = "";
afterEach(async () => { await server?.close(); server = undefined; if (dir) await rm(dir,{recursive:true,force:true}); });
async function start(embeddedFiles?: Readonly<Record<string, string>>){dir=await mkdtemp(join(tmpdir(),"caesar-p3-"));server=await createShellServer({stateFile:join(dir,"state.json"),host:"127.0.0.1",port:0},embeddedFiles);return server;}
test("P3-00 hosts screen, shared core module and API on one loopback origin",async()=>{
 const s=await start(),base=`http://127.0.0.1:${s.port}`;
 const page=await fetch(base+"/");expect(page.status).toBe(200);expect(page.headers.get("content-type")).toContain("text/html");
 const core=await fetch(base+"/src/core.js");expect(core.status).toBe(200);expect(core.headers.get("content-type")).toContain("javascript");expect(await core.text()).toContain("deviceClass");
 const client=await fetch(base+"/src/client.js");const clientJs=await client.text();expect(client.status).toBe(200);expect(client.headers.get("content-type")).toContain("javascript");expect(clientJs).toContain("Required screen element");expect(clientJs).not.toContain("type ScreenElements");
 const state=await fetch(base+"/api/workspaces/state");expect(state.status).toBe(200);expect((await state.json() as any).state.boards[0].name).toBe("Main");
 expect(s.host).toBe("127.0.0.1");
});
test("P3-00 serves the embedded client JavaScript at its allow-listed route",async()=>{
 const s=await start({"/src/client.js":"embedded-client"});
 const client=await fetch(`http://127.0.0.1:${s.port}/src/client.js`);
 expect(client.status).toBe(200);expect(client.headers.get("content-type")).toContain("javascript");expect(await client.text()).toBe("embedded-client");
});
test("P3-00a serves the invented widget registry as authoritative availability",async()=>{
 const s=await start(),base=`http://127.0.0.1:${s.port}`;
 expect(sampleRegistry.every(x=>x.id.startsWith("sample-")||x.id.startsWith("caesar-"))).toBe(true);
 const caesar=["engines","notes","knowledge","approvals","running","conversations","crew","machine"].map(x=>"caesar-"+x);
 expect(caesar.every(id=>sampleRegistry.some(x=>x.id===id&&x.kind==="widget"))).toBe(true);
 expect(sampleRegistry.some(x=>x.id==="sample-agenda")).toBe(true);
 const state=await (await fetch(base+"/api/workspaces/state")).json() as any;
 const changed=await fetch(base+"/api/workspaces/change",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({baseVersion:state.state.version,change:{type:"addItem",board:"main",device:"phone",id:"sample-agenda",preset:"m"}})});
 expect(changed.status).toBe(200);expect((await changed.json() as any).state.boards[0].layouts.phone.some((i:any)=>i.id==="sample-agenda")).toBe(true);
 const after=await (await fetch(base+"/api/workspaces/state")).json() as any;
 const added=await fetch(base+"/api/workspaces/change",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({baseVersion:after.state.version,change:{type:"addItem",board:"main",device:"phone",id:"caesar-machine",preset:"m"}})});
 expect(added.status).toBe(200);
});
