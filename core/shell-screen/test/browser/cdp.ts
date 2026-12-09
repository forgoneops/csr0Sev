// tiny CDP harness: bun cdp.ts <appDir> <outDir> <scenario.ts>
const [appDir,out,scenario]=process.argv.slice(2);
const {createShellServer}=await import(appDir+"/src/index.ts");
const {mkdtemp,writeFile}=await import("node:fs/promises");
const dir=await mkdtemp(out+"/state-");
const stateFile=dir+"/workspaces.json";
const testScenario=await import(scenario);
const setup=await testScenario.setup?.({stateFile});
if(setup?.state!==undefined)await writeFile(stateFile,JSON.stringify(setup.state));
const server=await createShellServer({stateFile,...(setup?.serverOptions??{})});
const url=`http://127.0.0.1:${server.port}/`;
const profile=await mkdtemp(out+"/profile-");
const proc=Bun.spawn(["chromium","--headless=new","--remote-debugging-port=0",`--user-data-dir=${profile}`,"--no-first-run","about:blank"],{stderr:"pipe",stdout:"ignore"});
let ws="",buf="";const rd=proc.stderr.getReader();
while(!ws){const {value,done}=await rd.read(); if(done)throw new Error("chromium exited "+buf); buf+=new TextDecoder().decode(value); ws=buf.match(/ws:\/\/[^\s]+/)?.[0]??"";}
(async()=>{while(!(await rd.read()).done);})();
const port=new URL(ws).port;
async function page(width:number,height:number,touch=false){
  const t:any=await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`,{method:"PUT"})).json();
  const sock=new WebSocket(t.webSocketDebuggerUrl); await new Promise(r=>sock.onopen=r);
  let id=0; const pend=new Map<number,any>(); const log:string[]=[]; const reqs:string[]=[];
  sock.onmessage=(m:any)=>{const d=JSON.parse(m.data); if(d.id){pend.get(d.id)?.(d);pend.delete(d.id);return;}
    if(d.method==="Runtime.exceptionThrown")log.push("EXC "+(d.params.exceptionDetails.exception?.description??d.params.exceptionDetails.text));
    if(d.method==="Runtime.consoleAPICalled"&&["error","warning"].includes(d.params.type))log.push(d.params.type+" "+d.params.args.map((a:any)=>a.value??a.description).join(" "));
    if(d.method==="Log.entryAdded"&&d.params.entry.level==="error")log.push("log "+d.params.entry.text+" "+(d.params.entry.url??""));
    if(d.method==="Network.requestWillBeSent"&&d.params.request.method==="POST")reqs.push(d.params.request.postData??"");
  };
  const send=(method:string,params:any={})=>new Promise<any>((res,rej)=>{const i=++id;pend.set(i,(d:any)=>d.error?rej(new Error(method+" "+d.error.message)):res(d.result));sock.send(JSON.stringify({id:i,method,params}));});
  await send("Runtime.enable");await send("Page.enable");await send("Network.enable");await send("Log.enable");
  await send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:touch});
  if(touch)await send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:1});
  const sleep=(ms:number)=>Bun.sleep(ms);
  const ev=async(code:string)=>{const r=await send("Runtime.evaluate",{expression:code,returnByValue:true,awaitPromise:true}); if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text); return r.result.value;};
  // real pointer/touch input at the element centre; reports what actually receives it
  const tap=async(sel:string,text?:string)=>{await send("Page.bringToFront"); /* touch sent to a background tab is never acknowledged */
    const selector=JSON.stringify(sel),needle=JSON.stringify(text??null),match=JSON.stringify(text??"");
    const expr="(()=>{const e=[...document.querySelectorAll("+selector+")].find(e=>e.getClientRects().length&&("+needle+"===null||(e.textContent+' '+(e.getAttribute('aria-label')||'')).includes("+match+")));if(!e)return null;const r=e.getBoundingClientRect(),clips=[];for(let p=e.parentElement;p;p=p.parentElement){const s=getComputedStyle(p);if(/(auto|scroll)/.test(s.overflowY)&&p.scrollHeight>p.clientHeight+1)break;const cr=p.getBoundingClientRect(),l=cr.left+p.clientLeft,t=cr.top+p.clientTop,rr=l+p.clientWidth,b=t+p.clientHeight;if((s.overflowX==='hidden'||s.overflowX==='clip')&&(r.left<l-0.5||r.right>rr+0.5))clips.push(p.tagName+'.'+p.className);if((s.overflowY==='hidden'||s.overflowY==='clip')&&(r.top<t-0.5||r.bottom>b+0.5))clips.push(p.tagName+'.'+p.className);if(s.clipPath!=='none'&&(r.left<cr.left-0.5||r.right>cr.right+0.5||r.top<cr.top-0.5||r.bottom>cr.bottom+0.5))clips.push('clip-path:'+p.tagName+'.'+p.className);}if(clips.length)return {clipped:clips.join(', ')};e.scrollIntoView({block:'center',inline:'center'});const q=e.getBoundingClientRect(),x=q.x+q.width/2,y=q.y+q.height/2,h=document.elementFromPoint(x,y);return {x,y,hit:h===e||e.contains(h),got:h&&h.outerHTML.slice(0,90)}})()";
    const box=await ev(expr);
    if(!box)throw new Error("not visible: "+sel+" "+(text??"")); if(box.clipped)throw new Error("clipped before scroll: "+sel+" "+(text??"")+" by "+box.clipped); if(!box.hit)throw new Error("covered: "+sel+" "+(text??"")+" by "+box.got);
    if(touch){await send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x:box.x,y:box.y}]});await send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});}
    else{for(const type of ["mousePressed","mouseReleased"])await send("Input.dispatchMouseEvent",{type,x:box.x,y:box.y,button:"left",clickCount:1});}
    await sleep(250);};
  const shot=async(name:string)=>{const r=await send("Page.captureScreenshot",{format:"png"});await Bun.write(out+"/"+name+".png",Buffer.from(r.data,"base64"));};
  const go=async()=>{await send("Page.navigate",{url});await sleep(900);};
  return {send,ev,tap,shot,go,log,reqs,sleep};
}
try{ await testScenario.default({page,url,server,stateFile,api:setup?.api}); }
finally{ proc.kill(); await server.close(); }
process.exit(0);
