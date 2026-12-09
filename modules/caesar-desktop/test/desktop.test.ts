import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ActivityMemoryStore,
  ClipboardHistoryStore,
  ScribeEngine,
  UniversalSearchIndex,
} from "../src/index.ts";

let dir = "";
afterEach(async () => {
  if (dir) {
    await rm(dir, { recursive: true, force: true });
    dir = "";
  }
});

describe("modules/caesar-desktop (B-001..B-004, B-009, B-011, B-020, B-021, B-027)", () => {
  test("B-001/B-002/B-003/B-020/B-021/B-027: opt-in memory, capture admission, reversible merge, retention, reflect", async () => {
    dir = await mkdtemp(join(tmpdir(), "caesar-desktop-"));
    const now = new Date("2026-12-07T12:00:00Z");
    const mem = new ActivityMemoryStore({ filePath: join(dir, "mem.json"), clock: () => now });

    // Opt-in by default (paused: true) and reports driver_not_connected when no capture driver injected
    const init = await mem.getState();
    expect(init.paused).toBe(true);
    expect(init.driverStatus).toBe("not_connected");
    expect((await mem.pollDriver()).status).toBe("not_connected");

    // Paused -> refuses event
    expect((await mem.ingestEvent({ appName: "Editor", windowTitle: "plan.md", summary: "Drafting plan" })).admitted).toBe(false);

    // Unpause -> skips idle, locked, privateWindow, and blocked password managers
    await mem.setPaused(false);
    expect((await mem.ingestEvent({ appName: "Editor", windowTitle: "a", summary: "x", idle: true })).reason).toBe("idle");
    expect((await mem.ingestEvent({ appName: "Editor", windowTitle: "a", summary: "x", locked: true })).reason).toBe("locked");
    expect((await mem.ingestEvent({ appName: "Browser", windowTitle: "Incognito", summary: "x", privateWindow: true })).reason).toBe("private_window");
    expect((await mem.ingestEvent({ appName: "1Password", windowTitle: "Vault", summary: "x" })).reason).toBe("blocked_app");

    // Admitted events extract entities and build bounded day journal
    const r1 = await mem.ingestEvent({
      timestamp: "2026-12-07T09:00:00Z",
      appName: "Editor",
      windowTitle: "notes.md",
      summary: "Reviewed architecture with Alex",
      entities: ["Alex"],
    });
    const r2 = await mem.ingestEvent({
      timestamp: "2026-12-07T10:00:00Z",
      appName: "Editor",
      windowTitle: "review.md",
      summary: "Paired with K. Bat on release",
      entities: ["K. Bat"],
    });
    expect(r1.admitted).toBe(true);
    expect(r2.admitted).toBe(true);

    const journal = await mem.buildDayJournal("2026-12-07");
    expect(journal.totalObservations).toBe(2);
    expect(journal.entities).toHaveLength(2);

    // B-003: No automatic merge; propose -> accept -> undo restores both entities cleanly
    const [e1, e2] = journal.entities;
    const prop = await mem.proposeEntityMerge(e2!.id, e1!.id, "Same person");
    expect(prop.status).toBe("pending");
    const mergeRec = await mem.acceptEntityMerge(prop.id);
    expect(mergeRec).not.toBeNull();
    expect((await mem.buildDayJournal("2026-12-07")).entities).toHaveLength(1);
    expect((await mem.buildDayJournal("2026-12-07")).entities[0]!.aliases).toContain("K. Bat");

    const undone = await mem.undoEntityMerge(mergeRec!.id);
    expect(undone?.undoneAt).toBeTruthy();
    expect((await mem.buildDayJournal("2026-12-07")).entities).toHaveLength(2);

    // B-021 & B-027: Reflect generates proposals only and respects preferences
    await mem.setPreference("focusTopic", "release");
    const proposals = await mem.runReflect();
    expect(proposals.length).toBeGreaterThan(0);
    expect(proposals[0]!.status).toBe("pending");
    expect(proposals[0]!.reason).toContain("release");

    // B-020: Retention rule prunes expired observations
    await mem.ingestEvent({
      timestamp: "2026-11-01T08:00:00Z",
      appName: "Editor",
      windowTitle: "old.md",
      summary: "Old note",
    });
    expect(await mem.pruneExpired("2026-12-07T12:00:00Z")).toBe(1);
  });

  test("B-009: Scribe checks offline with reasons, mutable rules, and reports model_not_connected for translate", async () => {
    const scribe = new ScribeEngine();
    expect(scribe.hasModelDriver()).toBe(false);
    const res = scribe.check("We will recieve teh the report.");
    expect(res.offline).toBe(true);
    expect(res.suggestions.map((s) => s.ruleId)).toContain("spelling-recieve");
    expect(res.suggestions.map((s) => s.ruleId)).toContain("spelling-teh");
    expect(res.suggestions.every((s) => s.reason.length > 0)).toBe(true);

    // Mute rule suppresses only that rule
    scribe.muteRule("spelling-teh");
    expect(scribe.check("teh").suggestions).toHaveLength(0);

    // Translate without local model reports model_not_connected honestly
    expect(await scribe.transform("Hello", "translate", "pl")).toEqual({ ok: false, code: "model_not_connected" });
    const formal = await scribe.transform("We can't ship yet.", "formal");
    expect(formal.ok).toBe(true);
    if (formal.ok) expect(formal.text).toBe("We cannot ship yet.");
  });

  test("B-011: Clipboard filters secrets and password managers, supports search/delete and 30-day retention", async () => {
    dir = await mkdtemp(join(tmpdir(), "caesar-clip-"));
    const clip = new ClipboardHistoryStore({ filePath: join(dir, "clip.json"), clock: () => new Date("2026-12-07T12:00:00Z") });
    expect((await clip.getState()).retentionDays).toBe(30);
    expect((await clip.getState()).driverStatus).toBe("not_connected");

    // Rejects password manager & secret-looking content
    expect((await clip.copy("my-secret-value", "Bitwarden")).stored).toBe(false);
    expect((await clip.copy("sk-1234567890abcdef1234567890", "Terminal")).reason).toBe("secret_detected");
    expect((await clip.copy("-----BEGIN RSA PRIVATE KEY-----\nabc", "Editor")).reason).toBe("secret_detected");

    // Stores normal clipboard items, supports search & delete
    const saved = await clip.copy("Release checklist item", "Editor");
    expect(saved.stored).toBe(true);
    expect((await clip.search("checklist")).length).toBe(1);
    expect(await clip.delete(saved.item!.id)).toBe(true);
    expect((await clip.search("")).length).toBe(0);
  });

  test("B-004: UniversalSearchIndex returns ranked keyword and meaning matches across notes, memory, and chats", () => {
    const idx = new UniversalSearchIndex();
    idx.upsert({ id: "n1", source: "note", title: "Q4 Budget", body: "Quarterly invoice review" });
    idx.upsert({ id: "m1", source: "memory", title: "Editor", body: "Investigated crash regression" });
    idx.upsert({ id: "c1", source: "chat", title: "Hermes", body: "Payment schedule approved" });

    const financeHits = idx.search("finance");
    expect(financeHits.map((r) => r.source)).toContain("note");
    expect(financeHits.map((r) => r.source)).toContain("chat");

    const bugHits = idx.search("bug");
    expect(bugHits[0]?.id).toBe("m1");
    expect(bugHits[0]?.matchKind).toBe("meaning");
  });
});
