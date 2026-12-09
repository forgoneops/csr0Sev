import type { VerificationCheck, VerificationReport } from "./types.ts";

export interface VerificationGateOptions {
  clock?: () => Date;
}

export class VerificationGate {
  private readonly clock: () => Date;

  constructor(options: VerificationGateOptions = {}) {
    this.clock = options.clock ?? (() => new Date());
  }

  evaluate(checks: VerificationCheck[]): VerificationReport {
    const checkedAt = this.clock().toISOString();
    if (!Array.isArray(checks) || checks.length === 0) {
      return {
        verdict: "fail",
        checks: [],
        missingEvidence: ["no_checks_provided"],
        checkedAt,
      };
    }

    const normalized: VerificationCheck[] = [];
    const missingEvidence: string[] = [];
    let requiredFailed = false;

    for (const check of checks) {
      const id = typeof check.id === "string" && check.id.trim() ? check.id.trim() : "unknown";
      const label = typeof check.label === "string" ? check.label.trim() : "";
      const passed = Boolean(check.passed);
      const required = Boolean(check.required);
      const evidence = typeof check.evidence === "string" ? check.evidence.trim() : "";

      if (passed && evidence.length === 0) {
        missingEvidence.push(id);
      }

      if (required && !passed) {
        requiredFailed = true;
      }

      normalized.push({
        id,
        label,
        passed,
        evidence,
        required,
      });
    }

    const verdict = !requiredFailed && missingEvidence.length === 0 ? "pass" : "fail";

    return {
      verdict,
      checks: normalized,
      missingEvidence,
      checkedAt,
    };
  }
}
