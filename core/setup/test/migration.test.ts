import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnectorRegistry } from "../../connectors/src/index.ts";
import {
  applyMigration,
  createSetupApi,
  discoverMigrationSources,
  previewMigration,
  redactSecrets,
  type DoctorDeps,
} from "../src/index.ts";

let root = "";
let fakeHome = "";
let outsideDir = "";
let extraNotesDir = "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "caesar-migration-"));
  fakeHome = join(root, "home");
  outsideDir = join(root, "outside");
  extraNotesDir = join(root, "my-notes");

  await mkdir(join(fakeHome, ".claude", "skills", "deploy-helper"), { recursive: true });
  await mkdir(join(fakeHome, ".codex"), { recursive: true });
  await mkdir(join(fakeHome, ".hermes", "notes"), { recursive: true });
  await mkdir(join(fakeHome, ".config", "opencode"), { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  await mkdir(extraNotesDir, { recursive: true });

  // Skill, instruction, and note in .claude (including secrets and an escaping symlink)
  await writeFile(
    join(fakeHome, ".claude", "skills", "deploy-helper", "SKILL.md"),
    "# Deploy Helper\n\nUse token sk-proj-superSecretKey1234567890 to deploy.\n",
  );
  await writeFile(
    join(fakeHome, ".claude", "CLAUDE.md"),
    "# Workspace Instructions\n\nAlways verify before shipping.\n",
  );
  await writeFile(
    join(fakeHome, ".claude", "runbook.md"),
    [
      "# Ops Runbook",
      "GitHub: ghp_1234567890abcdefghij1234567890",
      "Google: AIzaSyD1234567890abcdef1234567890",
      "Auth: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig",
      "-----BEGIN RSA PRIVATE KEY-----",
      "MIIEowIBAAKCAQEAfakekeybody1234567890",
      "-----END RSA PRIVATE KEY-----",
    ].join("\n"),
  );
  await writeFile(join(fakeHome, ".claude", "ignored.json"), '{"not":"markdown"}');

  // Outside secret file + escaping symlinks inside .claude
  await writeFile(join(outsideDir, "secret-outside.md"), "# Secret Outside\nShould never be read.\n");
  await symlink(join(outsideDir, "secret-outside.md"), join(fakeHome, ".claude", "escaped-file.md"));
  await symlink(outsideDir, join(fakeHome, ".claude", "escaped-dir"));

  // Codex instruction
  await writeFile(join(fakeHome, ".codex", "AGENTS.md"), "# Codex Agents\nFollow rules.\n");

  // Hermes instruction + note
  await writeFile(join(fakeHome, ".hermes", "SOUL.md"), "# Hermes Soul\nStay focused.\n");
  await writeFile(join(fakeHome, ".hermes", "notes", "daily.md"), "# Daily Note\nAll good.\n");

  // Extra Markdown folder
  await writeFile(join(extraNotesDir, "project.md"), "# Project Ideas\nBuild CAESAR.\n");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("redactSecrets", () => {
  test("scrubs sk-, ghp_, AIza, Bearer, and PEM private keys idempotently", () => {
    const sample = [
      "a=sk-ant-api03-abcdefghijklmnop1234",
      "b=ghp_0123456789abcdef0123456789abcdef",
      "c=AIzaSyA1234567890_abcdef1234567890",
      "Authorization: Bearer tok_1234567890abcdef",
      "-----BEGIN PRIVATE KEY-----\nABCDEF123456\n-----END PRIVATE KEY-----",
    ].join("\n");

    const first = redactSecrets(sample);
    expect(first.count).toBe(5);
    expect(first.content).not.toContain("sk-ant-");
    expect(first.content).not.toContain("ghp_");
    expect(first.content).not.toContain("AIzaSy");
    expect(first.content).not.toContain("tok_1234567890");
    expect(first.content).not.toContain("ABCDEF123456");

    // Second pass should be a no-op
    const second = redactSecrets(first.content);
    expect(second.count).toBe(0);
    expect(second.content).toBe(first.content);
  });
});

describe("discoverMigrationSources", () => {
  test("discovers standard home directories and extra folders while refusing escaping symlinks", async () => {
    const sources = await discoverMigrationSources({
      homeDir: fakeHome,
      extraFolders: [extraNotesDir, join(root, "does-not-exist")],
    });

    const byId = new Map(sources.map((s) => [s.id, s]));
    expect(byId.get("claude-code")).toMatchObject({
      kind: "claude-code",
      exists: true,
      detectedFiles: { skills: 1, instructions: 1, notes: 1 },
    });
    expect(byId.get("codex")).toMatchObject({
      kind: "codex",
      exists: true,
      detectedFiles: { skills: 0, instructions: 1, notes: 0 },
    });
    expect(byId.get("hermes")).toMatchObject({
      kind: "hermes",
      exists: true,
      detectedFiles: { skills: 0, instructions: 1, notes: 1 },
    });
    expect(byId.get("ollama")).toMatchObject({
      kind: "ollama",
      exists: false,
      detectedFiles: { skills: 0, instructions: 0, notes: 0 },
    });
    expect(byId.get("opencode")).toMatchObject({
      kind: "opencode",
      exists: true,
      detectedFiles: { skills: 0, instructions: 0, notes: 0 },
    });

    const extras = sources.filter((s) => s.kind === "markdown-folder");
    expect(extras).toHaveLength(2);
    expect(extras[0]).toMatchObject({
      exists: true,
      rootDir: extraNotesDir,
      detectedFiles: { skills: 0, instructions: 0, notes: 1 },
    });
    expect(extras[1]).toMatchObject({
      exists: false,
      detectedFiles: { skills: 0, instructions: 0, notes: 0 },
    });
  });

  test("enforces maxFileBytes and maxFiles caps", async () => {
    await writeFile(join(extraNotesDir, "huge.md"), `# Huge\n${"x".repeat(4096)}\n`);
    await writeFile(join(extraNotesDir, "second.md"), "# Second\nok\n");

    const cappedBytes = await discoverMigrationSources({
      homeDir: fakeHome,
      extraFolders: [extraNotesDir],
      maxFileBytes: 512,
    });
    const extra = cappedBytes.find((s) => s.rootDir === extraNotesDir);
    expect(extra?.detectedFiles.notes).toBe(2); // project.md + second.md, huge.md skipped

    const cappedCount = await discoverMigrationSources({
      homeDir: fakeHome,
      extraFolders: [extraNotesDir],
      maxFiles: 1,
    });
    const extraLimited = cappedCount.find((s) => s.rootDir === extraNotesDir);
    expect(extraLimited?.detectedFiles.notes).toBe(1);
  });
});

describe("previewMigration & applyMigration", () => {
  test("previews items with secret counts, refuses escaping symlinks, and imports safely via proposals", async () => {
    const claudeRoot = join(fakeHome, ".claude");
    const items = await previewMigration(claudeRoot);

    expect(items).toHaveLength(3);
    expect(items.some((i) => i.sourcePath.includes("escaped"))).toBe(false);

    const skill = items.find((i) => i.category === "skill");
    const instruction = items.find((i) => i.category === "instruction");
    const note = items.find((i) => i.category === "note");

    expect(skill).toMatchObject({
      title: "Deploy Helper",
      targetPath: "skills/imported/deploy-helper/SKILL.md",
      redactedSecrets: 1,
    });
    expect(instruction).toMatchObject({
      title: "Workspace Instructions",
      targetPath: "brain/imported/instructions/CLAUDE.md",
      redactedSecrets: 0,
    });
    expect(note).toMatchObject({
      title: "Ops Runbook",
      targetPath: "brain/imported/notes/runbook.md",
      redactedSecrets: 4,
    });

    const proposedNotes: Array<{ path: string; content: string; source: string }> = [];
    const registeredSkills: Array<{ id: string; title: string; body: string; source: string }> = [];

    const result = await applyMigration(items, {
      async proposeBrainNote(path, content, source) {
        proposedNotes.push({ path, content, source });
      },
      async registerSkill(entry) {
        registeredSkills.push(entry);
      },
    }, { allowedRoot: claudeRoot });

    expect(result).toEqual({
      imported: 3,
      skipped: 0,
      redactedSecrets: 5,
      errors: [],
    });

    expect(proposedNotes).toHaveLength(2);
    expect(registeredSkills).toHaveLength(1);

    // Ensure no raw secrets leaked into imported payloads
    const allImportedText = [
      ...proposedNotes.map((n) => n.content),
      ...registeredSkills.map((s) => s.body),
    ].join("\n");
    expect(allImportedText).not.toContain("sk-proj-superSecretKey1234567890");
    expect(allImportedText).not.toContain("ghp_1234567890abcdefghij1234567890");
    expect(allImportedText).not.toContain("AIzaSyD1234567890abcdef1234567890");
    expect(allImportedText).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
    expect(allImportedText).not.toContain("MIIEowIBAAKCAQEAfakekeybody1234567890");
    expect(allImportedText).toContain("[REDACTED_SECRET]");
    expect(allImportedText).toContain("[REDACTED_PRIVATE_KEY]");
  });

  test("refuses forged escaping symlink in applyMigration when allowedRoot is set", async () => {
    const claudeRoot = join(fakeHome, ".claude");
    const proposed: string[] = [];
    const result = await applyMigration(
      [
        {
          id: "mig-forged",
          category: "note",
          sourcePath: join(claudeRoot, "escaped-file.md"),
          targetPath: "brain/imported/notes/escaped-file.md",
          title: "Escaped",
          bytes: 32,
          redactedSecrets: 0,
        },
      ],
      {
        async proposeBrainNote(path) {
          proposed.push(path);
        },
      },
      { allowedRoot: claudeRoot },
    );

    expect(result.imported).toBe(0);
    expect(result.skipped).toBe(1);
    expect(result.errors).toHaveLength(1);
    expect(proposed).toHaveLength(0);
  });
});

describe("Setup API migration routes (owner-only)", () => {
  function makeApi(targets: {
    proposed: Array<{ path: string; content: string; source: string }>;
    skills: Array<{ id: string; title: string; body: string; source: string }>;
  }) {
    const registry = new ConnectorRegistry({ adapters: [], routing: { filePath: join(root, "routing.json") } });
    const doctorDeps: DoctorDeps = {
      dataDir: join(root, "data"),
      registry,
    };

    return createSetupApi({
      stateFile: join(root, "wizard.json"),
      registry,
      doctor: doctorDeps,
      authorize: (req) => req.headers.get("x-owner") === "1",
      migration: {
        homeDir: fakeHome,
        extraFolders: [extraNotesDir],
        targets: {
          async proposeBrainNote(path, content, source) {
            targets.proposed.push({ path, content, source });
          },
          async registerSkill(entry) {
            targets.skills.push(entry);
          },
        },
      },
    });
  }

  test("rejects non-owner requests with 403 owner_only on all migration endpoints", async () => {
    const api = makeApi({ proposed: [], skills: [] });

    const r1 = await api(new Request("http://local/api/setup/migration/sources"));
    expect(r1?.status).toBe(403);
    expect(await r1?.json()).toEqual({ ok: false, error: "owner_only" });

    const r2 = await api(new Request("http://local/api/setup/migration/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ rootDir: join(fakeHome, ".claude") }),
    }));
    expect(r2?.status).toBe(403);

    const r3 = await api(new Request("http://local/api/setup/migration/apply", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ rootDir: join(fakeHome, ".claude"), itemIds: [] }),
    }));
    expect(r3?.status).toBe(403);
  });

  test("owner can discover, preview, and apply selected migration items", async () => {
    const targets: {
      proposed: Array<{ path: string; content: string; source: string }>;
      skills: Array<{ id: string; title: string; body: string; source: string }>;
    } = { proposed: [], skills: [] };
    const api = makeApi(targets);
    const ownerHeaders = { "x-owner": "1", "content-type": "application/json" };

    // 1. Discover sources
    const srcRes = await api(new Request("http://local/api/setup/migration/sources", {
      headers: { "x-owner": "1" },
    }));
    expect(srcRes?.status).toBe(200);
    const srcBody = await srcRes?.json() as { ok: boolean; sources: Array<{ id: string; rootDir: string; exists: boolean }> };
    expect(srcBody.ok).toBe(true);
    const claudeSource = srcBody.sources.find((s) => s.id === "claude-code");
    expect(claudeSource?.exists).toBe(true);

    // 2. Preview .claude
    const prevRes = await api(new Request("http://local/api/setup/migration/preview", {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ rootDir: claudeSource!.rootDir }),
    }));
    expect(prevRes?.status).toBe(200);
    const prevBody = await prevRes?.json() as {
      ok: boolean;
      items: Array<{ id: string; category: string; redactedSecrets: number }>;
    };
    expect(prevBody.ok).toBe(true);
    expect(prevBody.items).toHaveLength(3);

    // 3. Apply only the skill and the runbook note
    const selectedIds = prevBody.items
      .filter((i) => i.category === "skill" || i.category === "note")
      .map((i) => i.id);

    const applyRes = await api(new Request("http://local/api/setup/migration/apply", {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ rootDir: claudeSource!.rootDir, itemIds: selectedIds }),
    }));
    expect(applyRes?.status).toBe(200);
    const applyBody = await applyRes?.json() as {
      ok: boolean;
      result: { imported: number; skipped: number; redactedSecrets: number; errors: string[] };
    };
    expect(applyBody.ok).toBe(true);
    expect(applyBody.result).toEqual({
      imported: 2,
      skipped: 0,
      redactedSecrets: 5,
      errors: [],
    });
    expect(targets.skills).toHaveLength(1);
    expect(targets.proposed).toHaveLength(1);
    expect(targets.skills[0]?.body).not.toContain("sk-proj-superSecretKey1234567890");
    expect(targets.proposed[0]?.content).not.toContain("ghp_1234567890abcdefghij1234567890");

    // 4. Invalid request body returns 400
    const badRes = await api(new Request("http://local/api/setup/migration/apply", {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ rootDir: claudeSource!.rootDir, itemIds: [123] }),
    }));
    expect(badRes?.status).toBe(400);
  });
});
