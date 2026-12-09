function heldItems(device:string) {
  return Array.from({length:80},(_,i)=>({id:"unavailable-"+i,x:device==="phone"?i%2:i%(device==="tablet"?8:12),y:Math.floor(i/(device==="phone"?2:device==="tablet"?8:12))*2,w:1,h:2,held:true as const}));
}
export async function setup() {
  const boards=Array.from({length:20},(_,i)=>({id:i?"board-"+(i+1):"main",name:i?"Workspace "+(i+1):"Main",layouts:{desktop:[],tablet:[],phone:[]}}));
  boards[0].layouts={desktop:heldItems("desktop"),tablet:heldItems("tablet"),phone:heldItems("phone")};
  return {state:{version:9,active:"main",boards,loadRecovery:[{path:"saved-state.bad",reason:"Invalid JSON",value:"<script>not executable</script>"}]}};
}

export default async function({page}:any) {
  for(const [width,height,touch] of ([[1440,900,false],[390,844,true]] as const).filter(v=>!process.env.SIZE||String(v[0])===process.env.SIZE)) {
    const p=await page(width,height,touch);await p.go();
    if(await p.ev('document.querySelector("#boardLimit").classList.contains("hidden")')!==false)throw Error("20-workspace explanation is not visible");
    if(!String(await p.ev('document.querySelector("#boardLimit").textContent')).includes("20"))throw Error("20-workspace explanation omits the limit");
    if(await p.ev('document.querySelector("#recovery").classList.contains("hidden")')!==false)throw Error("recovery notice missing");
    await p.tap("#recoveryDetails");await p.tap("#dialogActions button[value=cancel]");
    if(await p.ev('document.querySelector("#dialogBody img, #dialogBody script")!==null')===true)throw Error("unsafe recovery value was rendered as markup");
    await p.tap("#language");
    if(await p.ev('document.querySelector("#boardLimit").textContent')!=="Osiągnięto limit obszarów. Możesz utworzyć maksymalnie 20.")throw Error("Polish limit explanation missing");
    await p.tap("#emptyAdd");await p.tap("[data-add]");
    if(await p.ev('document.querySelector("#catalogueError").textContent.includes("Nie zapisano")')!==true)throw Error("core layout refusal did not show localized not-saved message");
    if(await p.ev('document.querySelector("#catalogueError").textContent.includes("Osiągnięto limit")')!==false)throw Error("item refusal incorrectly showed workspace limit");
    const unexpected=p.log.filter(l=>!/status of 422.*\/api\/workspaces\/change/.test(l));if(unexpected.length)throw Error("browser errors: "+unexpected.join("\n"));
  }
}
