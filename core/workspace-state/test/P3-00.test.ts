import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspaceServer } from "../src/index.ts";

let srv: Awaited<ReturnType<typeof createWorkspaceServer>> | undefined, dir="";
afterEach(async()=>{await srv?.close();srv=undefined;if(dir)await rm(dir,{recursive:true,force:true});});
test("P3-00 GET fallback runs after request guards and serves only outside the API",async()=>{
 dir=await mkdtemp(join(tmpdir(),"caesar-p3-fallback-"));
 let calls=0,authorized=0;
 srv=await createWorkspaceServer({host:"127.0.0.1",port:0,stateFile:join(dir,"state.json"),authorize:()=>{authorized++;return true;},fallback:request=>{calls++;return new Response(new URL(request.url).pathname,{headers:{"content-type":"text/plain"}});}});
 const base=`http://127.0.0.1:${srv.port}`;
 const page=await fetch(base+"/");expect(await page.text()).toBe("/");
 const api404=await fetch(base+"/api/unknown");expect(api404.status).toBe(404);expect(calls).toBe(1);
 expect(authorized).toBe(2);
 const forbidden=await fetch(base+"/",{headers:{host:"attacker.invalid"}});expect(forbidden.status).toBe(403);expect(calls).toBe(1);
});
