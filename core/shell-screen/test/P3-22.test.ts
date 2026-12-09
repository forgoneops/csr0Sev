import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
const root=join(import.meta.dir,"..");
test("P3-22 keeps the original SVG icon inventory in the app",async()=>{
 const names=["workspace","add","rename","delete","edit","done","desktop","tablet","phone","reset","search","earlier","later","move","resize","suggestion","warning","error","retry","close"];
 for(const name of names){const source=await readFile(join(root,"icons",name+".svg"),"utf8");expect(source.startsWith("<svg ")).toBe(true);expect(source).toContain("viewBox");}
 expect(await readFile(join(root,"icons","rename.svg"),"utf8")).not.toBe(await readFile(join(root,"icons","edit.svg"),"utf8"));
 expect(await readFile(join(root,"icons","reset.svg"),"utf8")).not.toBe(await readFile(join(root,"icons","retry.svg"),"utf8"));
 const files=await readdir(join(root,"icons"));expect(files).toContain("more.svg");
});
