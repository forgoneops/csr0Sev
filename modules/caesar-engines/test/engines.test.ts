import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AiActivityLog,
  evaluatePrivacyAdGate,
  LicenseComplianceRegistry,
  LocalEngineRegistry,
} from "../src/index.ts";

let dir = "";
afterEach(async () => {
  if (dir) {
    await rm(dir, { recursive: true, force: true });
    dir = "";
  }
});

describe("modules/caesar-engines (Local Engines, B-022 License, B-029 Audit, B-156 Privacy)", () => {
  test("LocalEngineRegistry reports not_connected without drivers, enforces AGPL license and hardware fit, and runs injected driver", async () => {
    const reg = new LocalEngineRegistry();
    expect(reg.status().engines.every((e) => e.state === "not_connected")).toBe(true);

    reg.registerModel({
      id: "llama-local-7b",
      kind: "llm",
      name: "Local 7B",
      format: "gguf",
      sizeBytes: 4_000_000_000,
      spdxLicense: "Apache-2.0",
    });
    reg.registerModel({
      id: "proprietary-model",
      kind: "llm",
      name: "Closed Model",
      format: "bin",
      sizeBytes: 1_000_000,
      spdxLicense: "PROPRIETARY",
    });

    // Hardware fit check
    expect(reg.checkHardwareFit("llama-local-7b", { ramBytes: 2_000_000_000 }).fits).toBe(false);
    expect(reg.checkHardwareFit("llama-local-7b", { ramBytes: 8_000_000_000 }).fits).toBe(true);

    // Without driver -> not_connected; non-AGPL model blocked before driver
    expect((await reg.loadModel("proprietary-model")).error).toBe("license_incompatible_with_agpl3");
    expect((await reg.loadModel("llama-local-7b")).state).toBe("not_connected");

    // Inject mock driver -> load & infer succeed locally
    reg.registerDriver({
      id: "mock-llm",
      kind: "llm",
      loadModel: () => ({ ok: true }),
      unloadModel: () => ({ ok: true }),
      infer: (_id, input) => ({ ok: true, output: `echo:${String(input.prompt ?? "")}` }),
    });
    expect((await reg.loadModel("llama-local-7b")).ok).toBe(true);
    expect(await reg.infer("llama-local-7b", { prompt: "hello" })).toEqual({ ok: true, output: "echo:hello" });
  });

  test("B-022: LicenseComplianceRegistry has zero Pro gating and fails on non-AGPL-compatible SPDX", () => {
    const lic = new LicenseComplianceRegistry([
      { name: "caesar-core", kind: "dependency", spdx: "AGPL-3.0-or-later" },
      { name: "helper-lib", kind: "dependency", spdx: "MIT" },
    ]);
    const ok = lic.evaluateCompliance();
    expect(ok.productLicense).toBe("AGPL-3.0-or-later");
    expect(ok.proGating).toBe(false);
    expect(ok.compliant).toBe(true);

    lic.register({ name: "closed-codec", kind: "binary", spdx: "Proprietary" });
    const bad = lic.evaluateCompliance();
    expect(bad.compliant).toBe(false);
    expect(bad.violations).toHaveLength(1);
    expect(bad.violations[0]?.name).toBe("closed-codec");
  });

  test("B-029: AiActivityLog scrubs secrets, filters by agent/note/approval, and exports JSON", async () => {
    dir = await mkdtemp(join(tmpdir(), "caesar-audit-"));
    const log = new AiActivityLog({ filePath: join(dir, "audit.json") });
    const rec = await log.record({
      agentId: "hermes",
      action: "propose_edit",
      provenance: "chat:session-1",
      targetNote: "notes/plan.md",
      approvalId: "apr-42",
      summary: "Used key sk-1234567890abcdef1234567890 to test",
    });
    expect(rec.redacted).toBe(true);
    expect(rec.summary).not.toContain("sk-1234567890abcdef1234567890");
    expect(rec.summary).toContain("[REDACTED]");

    expect(await log.query({ agentId: "hermes", targetNote: "notes/plan.md", approvalId: "apr-42" })).toHaveLength(1);
    expect(await log.query({ agentId: "other" })).toHaveLength(0);
    expect(await log.exportJson()).not.toContain("sk-1234567890abcdef1234567890");
  });

  test("B-156: PrivacyAdGate passes clean endpoints and flags ad networks or sponsored markers", () => {
    expect(evaluatePrivacyAdGate({ urls: ["http://127.0.0.1:8080/api/health"], payloads: ["Plain UI"] }).passed).toBe(true);
    const bad = evaluatePrivacyAdGate({
      urls: ["https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"],
      payloads: ["enable sponsored_prompt slot"],
    });
    expect(bad.passed).toBe(false);
    expect(bad.violations.length).toBeGreaterThanOrEqual(2);
  });
});
