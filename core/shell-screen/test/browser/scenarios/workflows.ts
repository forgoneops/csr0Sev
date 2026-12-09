export async function setup() {
  const boards=Array.from({length:12},(_,n)=>({id:n===0?"main":`board-${n+1}`,name:n===0?"Main":`Workspace ${n+1}`,layouts:{desktop:[],tablet:[],phone:[]}}));
  const ids=["sample-agenda","sample-notes","sample-focus","sample-reading",...Array.from({length:8},(_,i)=>`sample-extra-${i+1}`)];
  boards[0].layouts={desktop:ids.map((id,i)=>({id,x:(i%3)*4,y:Math.floor(i/3)*4,w:4,h:3})),tablet:ids.map((id,i)=>({id,x:(i%2)*4,y:Math.floor(i/2)*4,w:4,h:3})),phone:ids.map((id,i)=>({id,x:i%2,y:Math.floor(i/2)*3,w:1,h:2}))};
  return {state:{version:7,active:"main",boards}};
}

export default async function({page,url}:any) {
  for (const [width,height,touch] of ([[1440,900,false],[390,844,true]] as const).filter(v=>!process.env.SIZE||String(v[0])===process.env.SIZE)) {
    const p=await page(width,height,touch); await p.go();
    if(await p.ev('document.querySelectorAll("#boardList [data-board]").length')!==12)throw Error("workspace state did not render");
    if(await p.ev('document.querySelectorAll("#dashboard [data-id]").length')!==10)throw Error("initial ten-widget reveal missing");
    if(await p.ev('getComputedStyle(document.querySelector("#dashboard")).gridTemplateColumns.split(" ").length')!==(width===1440?12:2))throw Error("wrong viewport grid column count");
    if(await p.ev('document.documentElement.scrollWidth>innerWidth'))throw Error("initial horizontal overflow at "+width);
    if(await p.ev('getComputedStyle(document.querySelector("#newBoard")).borderRadius')!=="0px")throw Error("button corner radius is not square-cut");
    if(width===390&&await p.ev('[...document.querySelectorAll("button")].filter(e=>e.getClientRects().length).every(e=>{const r=e.getBoundingClientRect();return r.width>=44&&r.height>=44})')!==true)throw Error("phone control below 44px hit target");
    await p.tap("#reveal"); if(await p.ev('document.querySelectorAll("#dashboard [data-id]").length')!==12)throw Error("reveal did not show all tiles");
    await p.tap("#language"); if(await p.ev('document.documentElement.lang')!=="pl")throw Error("Polish locale did not apply");
    await p.tap("#manage"); await p.tap("#workspaceOptionsList [data-board]", "Workspace 12");
    if(await p.ev('document.querySelector("#boardTitle").textContent')!=="Workspace 12")throw Error("workspace 12 cannot be selected by id");
    await p.tap("#manage"); await p.tap("#workspaceOptionsList [data-board]", "Main");
    await p.tap("#edit");
    // every control must sit inside its tile and be square: a tap helper that scrolls a clipped tile would hide this
    const tileFaults=()=>p.ev(`[...document.querySelectorAll("#dashboard [data-id]")].flatMap(t=>{const r=t.getBoundingClientRect();return [...t.querySelectorAll("button")].filter(b=>{const c=b.getBoundingClientRect();return c.right>r.right+0.5||c.bottom>r.bottom+0.5||c.left<r.left-0.5||getComputedStyle(b).borderRadius!=="0px"}).map(b=>t.dataset.id+":"+(b.getAttribute("aria-label")||b.textContent))})`);
    const faults=await tileFaults(); if(faults.length)throw Error("tile controls clipped or rounded: "+faults.length+" e.g. "+faults.slice(0,4).join(", "));
    await p.tap('[data-device="phone"]');
    const otherLayouts=await p.ev('fetch("/api/workspaces/state").then(r=>r.json()).then(j=>JSON.stringify(j.state.boards[0].layouts.desktop)+"|"+JSON.stringify(j.state.boards[0].layouts.tablet))');
    await p.tap("[data-size]", "L"); await p.tap('[data-action="later"]'); await p.tap('[data-action="earlier"]');
    const afterPhoneEdit=await p.ev('fetch("/api/workspaces/state").then(r=>r.json()).then(j=>JSON.stringify(j.state.boards[0].layouts.desktop)+"|"+JSON.stringify(j.state.boards[0].layouts.tablet))');
    if(otherLayouts!==afterPhoneEdit)throw Error("phone preview edit changed another device layout");
    await p.tap('[data-action="move"]'); await p.tap("#dialogActions button[type=submit]");
    await p.tap('[data-action="remove"]');
    await p.tap("#done"); await p.tap("#reset"); await p.tap("#dialogActions button[type=submit]");
    await p.tap("#edit"); await p.tap("#add"); await p.tap("#search");
    await p.ev('(()=>{const e=document.querySelector("#search");e.value="certainly-no-match";e.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
    if(!String(await p.ev('document.querySelector("#catalogueItems").textContent')).includes("Brak wyników"))throw Error("Polish no-results state missing");
    await p.tap("#search");await p.ev('(()=>{const e=document.querySelector("#search");e.value="";e.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
    await p.tap("#filters [data-filter=app]", "Aplikacje");await p.tap("[data-add]");
    if(await p.ev('document.querySelector("[data-add]").disabled')!==true)throw Error("catalogue did not mark added app as present");
    await p.tap("#closeCatalogue");
    await p.tap("#newBoard");
    await p.ev('(()=>{document.querySelector("#boardName").value="Touch test";return true})()'); await p.tap("#dialogActions button[type=submit]");
    if(await p.ev('document.querySelector("#empty").classList.contains("hidden")')!==false)throw Error("empty workspace state missing");
    await p.tap("#emptyAdd");await p.tap("[data-add]");await p.tap("#closeCatalogue");
    await p.tap("#manage"); await p.tap("#workspaceMenu [data-action=rename]");
    await p.ev('(()=>{document.querySelector("#boardName").value="Renamed";return true})()'); await p.tap("#dialogActions button[type=submit]");
    await p.tap("#manage"); await p.tap("#workspaceMenu [data-action=delete]"); await p.tap("#dialogActions button[type=submit]");
    if((await p.ev('document.querySelector("#boardTitle").textContent'))!=="Main")throw Error("delete did not return to Main");
    await p.go();if(await p.ev('document.querySelectorAll("#boardList [data-board]").length')!==12)throw Error("workspace state did not persist after reload");
    if(await p.ev('document.documentElement.scrollWidth>innerWidth'))throw Error("horizontal overflow at "+width);
    await p.shot(`workflows-${width}`);
    if(p.log.length)throw Error("browser errors: "+p.log.join("\n"));
  }
}
