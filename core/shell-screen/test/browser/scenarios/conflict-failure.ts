import { open } from "node:fs/promises";
let fail=false;
export async function setup() {
  const boards=Array.from({length:19},(_,n)=>({id:n===0?"main":`board-${n+1}`,name:n===0?"Main":`Workspace ${n+1}`,layouts:{desktop:[],tablet:[],phone:[]}}));
  return {state:{version:7,active:"main",boards},serverOptions:{io:{open:async(path:string,...args:any[])=>{if(fail&&String(path).includes(".tmp-")){fail=false;throw Error("injected write failure");}return (open as any)(path,...args);}}},api:{failNext(){fail=true;}}};
}
export default async function({page,api}:any) {
  for(const [width,height,touch] of ([[1440,900,false],[390,844,true]] as const).filter(v=>!process.env.SIZE||String(v[0])===process.env.SIZE)){
    const a=await page(width,height,touch), b=await page(width,height,touch);await a.go();await b.go();
    if(await a.ev('document.querySelector("#newBoard").disabled')!==false)throw Error("19-board creation incorrectly blocked");
    await a.tap("#newBoard");await a.ev('(()=>{document.querySelector("#boardName").value="Winner";return true})()');await a.tap('#dialogActions button[type="submit"]');
    await b.tap("#newBoard");await b.ev('(()=>{document.querySelector("#boardName").value="Loser";return true})()');await b.tap('#dialogActions button[type="submit"]');
    if(await b.ev('document.querySelector("#dialogError").textContent.includes("changed elsewhere")')!==true)throw Error("conflict not shown within open dialog");
    await b.tap("#dialogActions button[value=cancel]");
    await b.tap("#language");
    if(await a.ev('document.querySelector("#newBoard").disabled')!==true)throw Error("20-board limit not enforced");
    await a.tap("#manage");await a.tap("#workspaceOptionsList [data-board]", "Winner");await a.tap("#manage");await a.tap("#workspaceMenu [data-action=delete]");await a.tap('#dialogActions button[type="submit"]');
    await b.tap("#manage");await b.tap("#workspaceMenu [data-action=rename]");await b.ev('(()=>{document.querySelector("#boardName").value="Przegrana";return true})()');await b.tap('#dialogActions button[type="submit"]');
    if(await b.ev('document.querySelector("#dialogError").textContent.includes("zmienił się")')!==true)throw Error("Polish conflict message missing");await b.tap("#dialogActions button[value=cancel]");
    await a.tap("#language");
    await a.tap("#newBoard");await a.ev('(()=>{document.querySelector("#boardName").value="Failed";return true})()');
    api.failNext();
    await a.tap('#dialogActions button[type="submit"]');
    if(await a.ev('document.querySelector("#dialogError").textContent.includes("Nie zapisano")')!==true)throw Error("Polish storage failure not visible in dialog");
    await a.tap(".inline-retry");
    if(await a.ev('document.querySelector("#dialogError").textContent.includes("Not saved")')!==false)throw Error("explicit retry did not clear save failure");
    await a.shot(`conflict-${width}`); const unexpected=[...a.log,...b.log].filter(l=>!/status of (409|500).*\/api\/workspaces\/change/.test(l));if(unexpected.length)throw Error("browser errors: "+unexpected.join("\n"));
  }
}
