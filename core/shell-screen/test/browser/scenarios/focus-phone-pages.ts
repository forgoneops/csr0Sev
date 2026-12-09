export async function setup() {
  const boards=Array.from({length:4},(_,i)=>({id:i?"board-"+(i+1):"main",name:i?"Workspace "+(i+1):"Main",layouts:{desktop:[],tablet:[],phone:[]}}));
  for(const b of boards)b.layouts={desktop:[{id:"sample-agenda",x:0,y:0,w:4,h:3}],tablet:[{id:"sample-agenda",x:0,y:0,w:4,h:3}],phone:[{id:"sample-agenda",x:0,y:0,w:1,h:2}]};
  return {state:{version:2,active:"main",boards}};
}

export default async function({page}:any) {
  for(const [width,height,touch] of ([[1440,900,false],[390,844,true]] as const).filter(v=>!process.env.SIZE||String(v[0])===process.env.SIZE)) {
    const p=await page(width,height,touch);await p.go();
    if(await p.ev('document.querySelector("#pageCount").textContent')!=="1 / 4")throw Error("workspace page indicator missing");
    await p.tap("#boardNext");
    if(await p.ev('document.querySelector("#boardTitle").textContent')!=="Workspace 2")throw Error("visible page control did not select next workspace");
    if(await p.ev('document.querySelector("#pageCount").textContent')!=="2 / 4")throw Error("page indicator did not update");
    await p.tap("#manage");
    if(await p.ev('getComputedStyle(document.querySelector("#workspaceOptionsList [data-board]")).clipPath')==="none")throw Error("workspace menu row is not cut-corner");
    if(await p.ev('(()=>{const e=document.querySelector("#workspaceOptionsList [data-board]");e.focus({focusVisible:true});return e.matches(":focus-visible")&&getComputedStyle(e).filter!=="none"})()')!==true)throw Error("menu focus indicator is not visible");
    await p.tap("#manage");
    await p.tap('[data-action="focus"]',"Focus");
    if(await p.ev('document.querySelector("#focusDialog").open')!==true)throw Error("visible focus action did not open focus mode");
    if(await p.ev('document.querySelector("#focusTitle").textContent')!=="Day plan")throw Error("focus mode did not show selected widget");
    await p.tap("#closeFocus");
    await p.tap("#language");
    if(await p.ev('document.querySelector("#manage").getAttribute("aria-label")')!=="Opcje obszaru")throw Error("workspace accessible name did not localize");
    if(await p.ev('document.querySelector("#language").getAttribute("aria-label")')!=="Zmień język")throw Error("language accessible name did not localize");
    if(await p.ev('document.querySelector("#prevBoards").getAttribute("aria-label")')!=="Przewiń obszary wstecz")throw Error("strip control name did not localize");
    if(await p.ev('document.querySelector("#boardList").getAttribute("aria-label")')!=="OBSZARY ROBOCZE")throw Error("workspace tab list name did not localize");
    if(await p.ev('document.querySelector("#boardNext").getAttribute("aria-label")')!=="Następny obszar")throw Error("page control name did not localize");
    if(await p.ev('[...document.querySelectorAll("[data-i-aria]")].every(e=>e.getAttribute("aria-label"))')!==true)throw Error("a localized accessible name is missing");
    await p.tap('[data-action="focus"]',"Skup widok");
    if(await p.ev('document.querySelector("#focusTitle").textContent')!=="Plan dnia")throw Error("focus mode did not localize");
    await p.tap("#closeFocus");
    await p.tap("#edit");
    await p.tap("#add");
    if(await p.ev('document.querySelector("#search").getAttribute("aria-label")')!=="Szukaj widżetów i aplikacji")throw Error("search has no localized accessible name");
    if(await p.ev('document.querySelector("#closeCatalogue").getAttribute("aria-label")')!=="Zamknij")throw Error("catalogue close name did not localize");
    await p.tap("#closeCatalogue");
    if(await p.ev('getComputedStyle(document.querySelector("#boardNext")).borderRadius')!=="0px")throw Error("page control has rounded corners");
    if(width===390) {
      const box=await p.ev('(()=>{const r=document.querySelector("#dashboard").getBoundingClientRect();return {x:r.left+r.width*.75,y:r.top+70}})()');
      await p.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x:box.x,y:box.y}]});
      await p.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x:box.x-100,y:box.y}]});
      await p.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
      await p.sleep(400);
      if(await p.ev('document.querySelector("#boardTitle").textContent')!=="Workspace 3")throw Error("phone swipe did not change workspace");
      if(await p.ev('document.querySelector("#pageCount").textContent')!=="3 / 4")throw Error("phone page indicator did not follow swipe");
    }
    if(p.log.length)throw Error("browser errors: "+p.log.join("\n"));
  }
}
