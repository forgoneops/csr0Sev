// A-001, A-006: the first-run wizard. Every step can move on (skip is always there, so nothing ever
// blocks), every reachable state can reach the finish, and the summary says plainly what is not set up.
export type WizardStep = "welcome" | "language" | "agents" | "proof" | "model" | "finish";
export const STEPS: WizardStep[] = ["welcome", "language", "agents", "proof", "model", "finish"];

export interface WizardState {
  step: WizardStep;
  lang: "en" | "pl";
  agent: string | null;
  proven: boolean;
  skipped: WizardStep[];
  completed: boolean;
}

export type WizardAction =
  | { type: "next" } | { type: "back" } | { type: "skip" } | { type: "finish" }
  | { type: "set_language"; lang: "en" | "pl" }
  | { type: "choose_agent"; id: string }
  | { type: "proof_result"; id: string; ok: boolean };

export const initialWizard = (lang: "en" | "pl" = "en"): WizardState =>
  ({ step: "welcome", lang, agent: null, proven: false, skipped: [], completed: false });

const SKIPPABLE: ReadonlySet<WizardStep> = new Set(["language", "agents", "proof", "model"]);

/** The actions that do something in this state. The UI shows exactly these. */
export function availableActions(s: WizardState): WizardAction["type"][] {
  if (s.completed) return [];
  const out: WizardAction["type"][] = [];
  if (s.step !== "welcome") out.push("back");
  if (s.step === "finish") return [...out, "finish"];
  if (s.step === "language") out.push("set_language");
  if (s.step === "agents") out.push("choose_agent");
  if (s.step === "proof" && s.agent) out.push("proof_result");
  if (canGoNext(s)) out.push("next");
  if (SKIPPABLE.has(s.step)) out.push("skip");
  return out;
}

function canGoNext(s: WizardState): boolean {
  if (s.step === "agents") return s.agent !== null;
  if (s.step === "proof") return s.proven;
  return s.step !== "finish";
}

const move = (s: WizardState, by: number): WizardStep => STEPS[Math.min(STEPS.length - 1, Math.max(0, STEPS.indexOf(s.step) + by))]!;

export class WizardError extends Error {
  constructor(readonly code: "not_allowed" | "invalid_action") { super(code); }
}

export function applyWizard(s: WizardState, a: WizardAction): WizardState {
  if (!a || typeof a !== "object" || typeof (a as { type?: unknown }).type !== "string") throw new WizardError("invalid_action");
  if (!availableActions(s).includes(a.type)) throw new WizardError("not_allowed");
  switch (a.type) {
    case "back": return { ...s, step: move(s, -1) };
    case "next": return { ...s, step: move(s, 1), skipped: s.skipped.filter(x => x !== s.step) };
    case "skip": {
      // Skipping agents skips the test too: there is nothing to test.
      const to = s.step === "agents" ? "model" : move(s, 1);
      const skipped = [...new Set([...s.skipped, s.step, ...(s.step === "agents" ? ["proof" as const] : [])])];
      return { ...s, step: to, skipped };
    }
    case "set_language":
      if (a.lang !== "en" && a.lang !== "pl") throw new WizardError("invalid_action");
      return { ...s, lang: a.lang };
    case "choose_agent":
      if (typeof a.id !== "string" || !a.id) throw new WizardError("invalid_action");
      return { ...s, agent: a.id, proven: s.agent === a.id ? s.proven : false };
    case "proof_result":
      if (a.id !== s.agent || typeof a.ok !== "boolean") throw new WizardError("invalid_action");
      return { ...s, proven: a.ok };
    case "finish": return { ...s, completed: true };
  }
}

/** The finish screen's plain summary of what is and is not set up. */
export function summary(s: WizardState): { agentReady: boolean; notes: string[] } {
  const notes: string[] = [];
  if (!s.agent) notes.push("No agent chosen: you can chat once you add one in Settings.");
  else if (!s.proven) notes.push(`${s.agent} has not answered a test yet: chat may fail until it does.`);
  if (s.skipped.includes("model")) notes.push("No local model chosen: agents use their own models.");
  return { agentReady: Boolean(s.agent && s.proven), notes };
}

/** Restores a saved state, falling back to a fresh wizard when anything is off. */
export function parseWizard(raw: unknown): WizardState {
  const s = raw as Partial<WizardState> | null;
  if (!s || typeof s !== "object" || !STEPS.includes(s.step as WizardStep) || (s.lang !== "en" && s.lang !== "pl") ||
      !(s.agent === null || typeof s.agent === "string") || typeof s.proven !== "boolean" || typeof s.completed !== "boolean" ||
      !Array.isArray(s.skipped) || !s.skipped.every(x => STEPS.includes(x))) return initialWizard();
  return { step: s.step!, lang: s.lang, agent: s.agent ?? null, proven: s.proven, skipped: [...s.skipped], completed: s.completed };
}
