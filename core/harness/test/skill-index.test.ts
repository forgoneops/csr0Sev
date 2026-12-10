import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkillVault, loadSkillIndex, registerBuiltinSkills } from "../src/index.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "skill-index-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function skillFile(rel: string, text = "BODY"): string {
  const p = join(dir, rel);
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, text);
  return p;
}

const entry = (id: string, sourcePath: string, over: Record<string, unknown> = {}) => ({
  id, title: id, group: "general", tags: ["x"], trigger: `use ${id}`, risk: "read", tokenCost: 10, sourcePath, ...over,
});

describe("loadSkillIndex", () => {
  test("loads valid entries lazily, skips invalid/trashed/missing, builtins win", () => {
    const vault = new SkillVault({ readBody: (p) => require("node:fs").readFileSync(p, "utf8") });
    vault.register({ ...entry("keep", ""), body: "builtin body", source: "builtin" } as never);
    const index = join(dir, "index.json");
    writeFileSync(index, JSON.stringify({ version: 1, skills: [
      entry("good", skillFile("good/SKILL.md", "GOOD BODY")),
      entry("keep", skillFile("keep/SKILL.md", "DISK")),
      entry("badgroup", skillFile("bg/SKILL.md"), { group: "nope" }),
      entry("trashed", skillFile(".trash/t/SKILL.md")),
      entry("gone", join(dir, "missing.md")),
    ] }));

    expect(loadSkillIndex(vault, index)).toEqual({ loaded: 1, skipped: 4 });
    expect(vault.get("keep")?.body).toBe("builtin body");
    expect(vault.listByGroup().find((s) => s.id === "good")?.body).toBe("");
    expect(vault.route("use good", { maxResults: 1 }).matched[0]?.body).toBe("GOOD BODY");
  });

  test("missing or broken index is fine", () => {
    const vault = new SkillVault();
    expect(loadSkillIndex(vault, join(dir, "none.json"))).toEqual({ loaded: 0, skipped: 0 });
    writeFileSync(join(dir, "bad.json"), "{nope");
    expect(loadSkillIndex(vault, join(dir, "bad.json"))).toEqual({ loaded: 0, skipped: 0 });
  });
});

describe("registerBuiltinSkills", () => {
  test("registers as builtin, does not override existing ids, routing stays capped", () => {
    const vault = new SkillVault();
    vault.register({ id: "a", title: "A", group: "general", tags: [], trigger: "t", risk: "read", tokenCost: 1, body: "mine" });
    const n = registerBuiltinSkills(vault, [
      { id: "a", description: "x", body: "theirs" },
      { id: "caesar-ui-review", description: "review the ui", body: "b1" },
      { id: "caesar-ui-craft", description: "craft the ui", body: "b2" },
      { id: "caesar-ui-stress", description: "stress the ui", body: "b3" },
    ]);
    expect(n).toBe(3);
    expect(vault.get("a")?.body).toBe("mine");
    expect(vault.get("caesar-ui-review")).toMatchObject({ source: "builtin", group: "ui-design" });
    expect(vault.route("ui").matched.length).toBeLessThanOrEqual(2);
  });
});
