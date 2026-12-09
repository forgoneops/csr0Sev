// Slice 3 Brain: the Tabularium shows a real proposal, its diff, the real-link map and the needs-you count.
type PageHandle = {
  ev: <T = unknown>(code: string) => Promise<T>;
  tap: (sel: string, text?: string) => Promise<void>;
  shot: (name: string) => Promise<void>;
  go: () => Promise<void>;
  log: string[];
  sleep: (ms: number) => Promise<void>;
};

export default async function ({ page, server }: {
  page: (width: number, height: number, touch?: boolean) => Promise<PageHandle>;
  server: { port: number; brain: { read(path: string): Promise<{ content: string } | null>; write(path: string, content: string): Promise<unknown> } };
}) {
  const base = `http://127.0.0.1:${server.port}`;
  const json = async (path: string, init?: RequestInit) => (await fetch(base + path, init)).json() as Promise<any>;
  await server.brain.write("notes/alpha.md", "# Alpha\n\nLink to [[Beta]] #work\n");
  await server.brain.write("notes/beta.md", "# Beta\n\nsecond\n");
  await json("/api/brain/access", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ agents: [{ name: "hermes", read: ["**"], write: [] }] }) });
  const created = await json("/api/brain/proposals", { method: "POST", headers: { "content-type": "application/json", "x-caesar-agent": "hermes" }, body: JSON.stringify({ path: "notes/beta.md", content: "# Beta\n\nsecond\n\nmore\n" }) });
  if (created?.proposal?.status !== "pending") throw new Error("proposal not created: " + JSON.stringify(created));

  const p = await page(1440, 900);
  await p.go();
  await p.tap("#navBrain", "Brain");
  await p.sleep(500);

  const proposals = await p.ev<string>("document.getElementById('tabProposals').textContent");
  if (!proposals.includes("Beta") || !proposals.includes("hermes")) throw new Error("proposal missing: " + proposals);
  const diff = await p.ev<string>("document.querySelector('.tab-diff')?.textContent ?? ''");
  if (!diff.includes("+more")) throw new Error("diff missing: " + diff);
  const map = await p.ev<string>("document.getElementById('tabMap').textContent");
  if (!map.includes("Alpha") || !map.includes("Beta") || !/\d+\s+(edges|krawędzi)/.test(map)) throw new Error("map missing: " + map);
  const needs = await p.ev<string>("document.getElementById('tabNeeds').textContent");
  if (!needs.includes("proposals")) throw new Error("needs-you count missing: " + needs);
  if (p.log.length) throw new Error("console problems: " + p.log.join(" | "));
  await p.shot("brain-tabularium");

  await p.tap("[data-accept]", "Accept");
  await p.sleep(400);
  const note = await server.brain.read("notes/beta.md");
  if (!note?.content.includes("more")) throw new Error("accept did not apply: " + note?.content);
  const after = await p.ev<string>("document.getElementById('tabProposals').textContent");
  if (after.includes("+more")) throw new Error("proposal still listed after accept");
  if (p.log.length) throw new Error("console problems after accept: " + p.log.join(" | "));

  const phone = await page(390, 844, true);
  await phone.go();
  await phone.tap("#navBrain", "Brain");
  await phone.sleep(400);
  const overflow = await phone.ev<number>("document.documentElement.scrollWidth - document.documentElement.clientWidth");
  if (overflow > 1) throw new Error("horizontal overflow on phone: " + overflow);
  if (phone.log.length) throw new Error("console problems on phone: " + phone.log.join(" | "));
  await phone.shot("brain-tabularium-phone");
}
