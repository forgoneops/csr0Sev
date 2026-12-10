// A-001..A-003: detect agents with installed / signed in / proven as separate states, and earn
// "proven" only with one real test turn that returns text without an error.
import { runWithEgressPolicy, type EgressPolicyStore } from "../../egress/src/index.ts";
import type { ConnectorEvent, ConnectorId, ConnectorRegistry, TransportState } from "../../connectors/src/index.ts";

export type AgentState = "ready" | "proven" | "signed_out" | "not_installed" | "needs_update" | "failing" | "error" | "egress_blocked";

export interface AgentDetection {
  id: ConnectorId;
  label: string;
  installed: boolean;
  signedIn: boolean;
  proven: boolean;
  state: AgentState;
  detail: string;
  fix: string | null;
  /** Set only for egress_blocked: what the owner can allow with one click. */
  egress?: { host: string; trigger: string };
}

const FIX: Partial<Record<TransportState, string>> = {
  not_installed: "Install it, then press Check again.",
  signed_out: "Sign in to it in a terminal once, then press Check again.",
  version_unsupported: "Update it to the version shown, then press Check again.",
  connected_useless: "It answers with errors: check its account or model, then run the test again.",
  error: "Open the details and follow the hint, then press Check again.",
};

function stateOf(t: TransportState, proven: boolean): AgentState {
  if (t === "ready" || t === "installed_only") return proven ? "proven" : "ready";
  if (t === "signed_out") return "signed_out";
  if (t === "not_installed") return "not_installed";
  if (t === "version_unsupported") return "needs_update";
  if (t === "connected_useless") return "failing";
  return "error";
}

/** Probes every enabled connector. Disabled connectors are skipped; only installed tools end up offered (see offerable()). */
export async function detectAgents(registry: ConnectorRegistry): Promise<AgentDetection[]> {
  const out: AgentDetection[] = [];
  for (const adapter of registry.listEnabledAdapters()) {
    const eg = adapter.egress;
    // Fail-closed stays: a denied host is never probed, only explained.
    if (registry.egressPolicy && eg?.host && eg.trigger && !(await registry.egressPolicy.allows(eg.host, eg.trigger).catch(() => false))) {
      out.push({
        id: adapter.id, label: adapter.label, installed: false, signedIn: false, proven: false, state: "egress_blocked",
        detail: `Outbound call to '${eg.host}' is disabled for trigger '${eg.trigger}'.`,
        fix: `Allow ${eg.host} so CAESAR can check and use ${adapter.label}.`, egress: { host: eg.host, trigger: eg.trigger },
      });
      continue;
    }
    const h = await registry.probe(adapter.id).catch((err: unknown) => ({
      installed: false, signedIn: false, proven: false, transportState: "error" as const,
      detail: err instanceof Error ? err.message : String(err),
    }));
    if (!h) continue;
    out.push({
      id: adapter.id, label: adapter.label, installed: h.installed, signedIn: h.signedIn, proven: h.proven,
      state: stateOf(h.transportState, h.proven), detail: h.detail ?? "", fix: FIX[h.transportState] ?? null,
    });
  }
  return out;
}

/** What the wizard offers: installed and signed in. Proven ones first, then the rest. */
export function offerable(agents: AgentDetection[]): AgentDetection[] {
  return agents.filter(a => a.installed && a.signedIn && a.state !== "error")
    .sort((a, b) => Number(b.proven) - Number(a.proven));
}

export interface ProofResult {
  id: ConnectorId;
  ok: boolean;
  modelId: string | null;
  reply: string;
  durationMs: number;
  error: { code: string; cause: string; fix: string } | null;
}

const PROOF_PROMPT = "Reply with the single word: ready";

/**
 * A-003: setup succeeds for an agent only when it answers once. A process that exits cleanly with a
 * provider error, an empty answer, or no `done` is a failure. Goes through the egress policy like chat.
 */
export async function proveAgent(
  registry: ConnectorRegistry,
  id: ConnectorId,
  opts: { timeoutMs?: number; egressPolicy?: EgressPolicyStore; clock?: () => Date } = {},
): Promise<ProofResult> {
  const clock = opts.clock ?? (() => new Date());
  const started = Date.now();
  const fail = (code: string, cause: string, fix: string, modelId: string | null = null, reply = ""): ProofResult => {
    registry.recordTransportFailure(id, cause);
    return { id, ok: false, modelId, reply, durationMs: Date.now() - started, error: { code, cause, fix } };
  };
  const adapter = registry.get(id);
  if (!adapter) return { id, ok: false, modelId: null, reply: "", durationMs: 0, error: { code: "connector_not_found", cause: `No agent called '${id}'.`, fix: "Pick one from the list." } };

  const signal = AbortSignal.timeout(opts.timeoutMs ?? 60_000);
  const models = await adapter.models({ signal }).catch(() => []);
  const modelId = models[0]?.id ?? null;
  if (!modelId) return fail("no_model", `${adapter.label} lists no model.`, "Check the agent's account or install a model, then test again.");

  const request = { sessionId: "setup-proof", turnId: `proof-${clock().getTime()}`, model: modelId, room: adapter.crew.defaultRoom, messages: [{ role: "user" as const, content: PROOF_PROMPT }] };
  let reply = "", done = false;
  try {
    let events: AsyncIterable<ConnectorEvent>;
    if (opts.egressPolicy) {
      if (!adapter.egress?.host || !adapter.egress?.trigger) {
        return fail("egress_undeclared", `${adapter.label} does not declare where it connects.`, "This agent cannot be tested until it declares its host.", modelId);
      }
      events = await runWithEgressPolicy(opts.egressPolicy, adapter.egress.host, adapter.egress.trigger, () => adapter.stream(request, { signal }));
    } else {
      events = adapter.stream(request, { signal });
    }
    for await (const ev of events) {
      if (ev.type === "delta") reply += ev.text;
      else if (ev.type === "error") return fail(ev.error.code, ev.error.cause, ev.error.fix, modelId, reply);
      else if (ev.type === "done") { done = true; break; }
    }
  } catch (err: unknown) {
    if (signal.aborted) return fail("timeout", `${adapter.label} did not answer in time.`, "Check that it works in a terminal, then test again.", modelId, reply);
    const code = (err as { code?: string })?.code ?? "proof_failed";
    return fail(code, err instanceof Error ? err.message : String(err), code === "egress_denied" ? "Allow this agent's host in Settings, then test again." : "Open the details and test again.", modelId, reply);
  }
  if (!done) return fail("incomplete", `${adapter.label} stopped without finishing its answer.`, "Test again; if it repeats, check the agent.", modelId, reply);
  if (!reply.trim()) return fail("empty_answer", `${adapter.label} finished without saying anything.`, "Check the agent's account or model, then test again.", modelId);
  registry.recordTransportSuccess(id);
  return { id, ok: true, modelId, reply: reply.trim().slice(0, 200), durationMs: Date.now() - started, error: null };
}
