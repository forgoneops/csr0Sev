export async function setup() {
  return {state:{version:4,active:"main",boards:[{id:"main",name:"Main",layouts:{desktop:[],tablet:[],phone:[]}}]}};
}

export default async function({page}:any) {
  for(const [width,height,touch] of ([[1440,900,false],[390,844,true]] as const).filter(v=>!process.env.SIZE||String(v[0])===process.env.SIZE)) {
    const p=await page(width,height,touch);await p.go();
    await p.tap("#manage");await p.tap("#workspaceMenu [data-action=rename]");
    await p.ev('(()=>{document.querySelector("#boardName").value="Cancelled draft";return true})()');
    const beforeCancel=p.reqs.length;
    await p.tap('#dialogActions button[value="cancel"]');
    await p.sleep(300);
    if(p.reqs.length!==beforeCancel)throw Error("rename on cancel sent a request");
    if(await p.ev('document.querySelector("#boardTitle").textContent')!=="Main")throw Error("cancel changed the committed name");

    await p.tap("#manage");await p.tap("#workspaceMenu [data-action=rename]");
    await p.ev('(()=>{document.querySelector("#boardName").value="Blur saved";document.querySelector("#boardName").blur();return true})()');
    await p.sleep(450);
    const renamed=await p.ev('fetch("/api/workspaces/state").then(r=>r.json()).then(j=>j.state.boards[0].name)');
    if(renamed!=="Blur saved")throw Error("blur did not submit the rename");
    if(p.reqs.length-beforeCancel!==1)throw Error("blur rename submitted more than once");

    await p.tap("#newBoard");await p.ev('(()=>{document.querySelector("#boardName").value="Only once";document.querySelector("#dialogForm").requestSubmit();document.querySelector("#dialogForm").requestSubmit();return true})()');
    await p.sleep(450);
    if(p.reqs.length-beforeCancel!==2)throw Error("busy dialog submitted twice");
    const count=await p.ev('fetch("/api/workspaces/state").then(r=>r.json()).then(j=>j.state.boards.filter(b=>b.name==="Only once").length)');
    if(count!==1)throw Error("duplicate submit created more than one workspace");
    if(p.log.length)throw Error("browser errors: "+p.log.join("\n"));
  }
}
