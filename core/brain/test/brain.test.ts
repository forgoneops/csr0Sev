import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BrainError, BrainVault, bodyOf, looksLikeCredential, notePath, parseLinks, readSignature, verifySigned,
} from "../src/index.ts";

const dirs: string[] = [];
const clockAt = (iso: string) => () => new Date(iso);
const vaultIn = async (clock?: () => Date) => {
  const root = await mkdtemp(join(tmpdir(), "brain-"));
  dirs.push(root);
  const vault = new BrainVault({ root, clock });
  await vault.init();
  return { root, vault };
};
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

describe("B-030 plain Markdown vault", () => {
  test("notes are plain Markdown files and the index rebuilds to the same answers", async () => {
    const { root, vault } = await vaultIn();
    await vault.write("notes/alpha.md", "# Alpha\n\nSee [[Beta]] #work\n");
    await vault.write("notes/beta.md", "# Beta\n\nPlain text.\n");
    const before = await vault.list();
    const indexFile = join(root, ".brain", "index.json");
    await rm(indexFile, { force: true });
    const rebuilt = await vault.rebuildIndex();
    expect(rebuilt.map(n => n.path)).toEqual(before.map(n => n.path));
    expect(rebuilt.find(n => n.path === "notes/alpha.md")!.links).toEqual(["Beta"]);
    expect(await readFile(join(root, "notes/alpha.md"), "utf8")).toContain("[[Beta]]");
    expect(await vault.search("plain")).toHaveLength(1);
  });

  test("paths outside the vault are refused", async () => {
    expect(() => notePath("../escape.md")).toThrow(BrainError);
    expect(() => notePath("notes/../../x.md")).toThrow(BrainError);
    expect(() => notePath(".brain/key")).toThrow(BrainError);
    expect(() => notePath("notes/x.txt")).toThrow(BrainError);
  });

  test("links parse without aliases and graph keeps only real targets", async () => {
    expect(parseLinks("[[A]] [[B|alias]] [[C#head]] [[https://x]]")).toEqual(["A", "B", "C"]);
    const { vault } = await vaultIn();
    await vault.write("notes/a.md", "# A\n\n[[B]] and [[Missing]]\n");
    await vault.write("notes/b.md", "# B\n\ntext\n");
    const graph = await vault.graph();
    expect(graph.nodes).toHaveLength(2);
    expect(graph.edges).toEqual([{ from: "notes/a.md", to: "notes/b.md" }]);
    expect(await vault.backlinks("notes/b.md")).toEqual([{ from: "notes/a.md", to: "notes/b.md" }]);
  });

  test("a note without links has no edges", async () => {
    const { vault } = await vaultIn();
    await vault.write("notes/lonely.md", "# Lonely\n\nNo links here.\n");
    const graph = await vault.graph();
    expect(graph.nodes).toHaveLength(1);
    expect(graph.edges).toEqual([]);
  });
});

describe("B-036 signed notes, one commit per writer", () => {
  test("two writers produce two commits with their names and verifiable signatures", async () => {
    const { vault } = await vaultIn(clockAt("2026-12-07T10:00:00.000Z"));
    await vault.write("agents/hermes/a.md", "# A\n", { writer: "hermes", sign: true });
    await vault.write("agents/codex/b.md", "# B\n", { writer: "codex", sign: true });
    const commits = await vault.commits();
    expect(commits.map(c => c.writer)).toEqual(["hermes", "codex"]);
    const note = (await vault.read("agents/hermes/a.md"))!;
    const sig = readSignature(note.content)!;
    expect(sig.agent).toBe("hermes");
    expect(verifySigned(note.content, await vault.key()).ok).toBe(true);
    const tampered = note.content.replace("# A", "# Changed");
    expect(verifySigned(tampered, await vault.key()).ok).toBe(false);
    expect(bodyOf(note.content)).toBe("# A\n");
  });
});

describe("B-037 credential stop", () => {
  test("a note with a key-like string blocks the write and names the file", async () => {
    const { vault } = await vaultIn();
    await expect(vault.write("notes/key.md", "token sk-abcdefghijklmnopqrstuvwx\n")).rejects.toMatchObject({ code: "credential_in_note", detail: "notes/key.md" });
    expect(await vault.commits()).toHaveLength(0);
    expect(looksLikeCredential("-----BEGIN RSA PRIVATE KEY-----")).toBeTruthy();
    expect(looksLikeCredential("just text")).toBeNull();
  });
});

describe("Daily and Inbox", () => {
  test("daily note is created once and agents write signed inbox drops", async () => {
    const { vault } = await vaultIn();
    const first = await vault.daily("2026-12-07");
    expect(first.created).toBe(true);
    expect((await vault.daily("2026-12-07")).created).toBe(false);
    const drop = await vault.drop("Idea One", "# Idea\n\nbody\n", "hermes");
    expect(drop.path).toBe("Inbox/idea-one.md");
    const note = (await vault.read(drop.path))!;
    expect(readSignature(note.content)?.agent).toBe("hermes");
    const second = await vault.drop("Idea One", "# Idea\n\nbody\n", "hermes");
    expect(second.path).toBe("Inbox/idea-one-2.md");
  });
});
