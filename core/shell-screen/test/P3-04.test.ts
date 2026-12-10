import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createShellServer } from "../src/index.ts";
let server: Awaited<ReturnType<typeof createShellServer>> | undefined,dir="";
afterEach(async()=>{await server?.close();if(dir)await rm(dir,{recursive:true,force:true});});
test("P3-04 creates the next default workspace name and refuses the twentieth addition",async()=>{
 dir=await mkdtemp(join(tmpdir(),"caesar-p3-boards-"));server=await createShellServer({stateFile:join(dir,"state.json"),port:0});
 const url=`http://127.0.0.1:${server.port}/api/workspaces/change`;
 const fresh=(await (await fetch(`http://127.0.0.1:${server.port}/api/workspaces/state`)).json() as any).state;
 let version=fresh.version;
 for(let i=2;i<=21-fresh.boards.length;i++){
  const r=await fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({baseVersion:version,change:{type:"createBoard",id:"board-"+i}})});
  expect(r.status).toBe(200);const j=await r.json() as any;expect(j.state.boards.at(-1).name).toBe("Workspace "+i);version=j.state.version;
 }
 const blocked=await fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({baseVersion:version,change:{type:"createBoard",id:"board-21"}})});
 expect(blocked.status).toBe(422);const denied=await blocked.json() as any;expect(denied.error).toBe("too_many_boards");expect(denied.state.boards).toHaveLength(20);
});
