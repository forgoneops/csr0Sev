import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createShellServer } from "../src/index.ts";

let dir = "";
let server: Awaited<ReturnType<typeof createShellServer>> | null = null;
afterEach(async () => { await server?.close(); server = null; if (dir) await rm(dir, { recursive: true, force: true }); });

test("the shell ships the bundled skills and adds an on-disk index after them", async () => {
  dir = await mkdtemp(join(tmpdir(), "caesar-shell-skills-"));
  const body = join(dir, "extra.md");
  await writeFile(body, "EXTRA BODY");
  const index = join(dir, "index.json");
  await writeFile(index, JSON.stringify({ skills: [
    { id: "extra-skill", title: "Extra", group: "general", tags: ["zebra"], trigger: "zebra wrangling", risk: "read", tokenCost: 10, sourcePath: body },
    { id: "caesar-ui-craft", title: "Clash", group: "general", tags: [], trigger: "x", risk: "read", tokenCost: 1, sourcePath: body },
  ] }));
  server = await createShellServer({ stateFile: join(dir, "state.json"), host: "127.0.0.1", port: 0, secretsKeyring: false, skillIndexFile: index });
  const base = `http://127.0.0.1:${server.port}/api/harness/vault`;
  const groups = (await (await fetch(`${base}/groups`)).json()) as any;
  const all = groups.groups.flatMap((g: any) => g.skills);
  expect(all.length).toBeGreaterThan(60);
  expect(all.some((s: any) => s.id === "caesar-board")).toBe(true);
  expect(all.find((s: any) => s.id === "caesar-ui-craft").trigger).not.toBe("x");
  const routed = (await (await fetch(`${base}/route`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ intent: "zebra wrangling" }),
  })).json()) as any;
  expect(JSON.stringify(routed)).toContain("EXTRA BODY");
});
