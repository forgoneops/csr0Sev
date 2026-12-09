import { SpendTracker, SpendValidationError, type SpendSummary } from "./spend.ts";

export * from "./spend.ts";

export type WaitingItemKind = "approval" | "brain_proposal" | "mission_approval" | "mail_confirm";

export interface WaitingItem {
  id: string;
  kind: WaitingItemKind;
  title: string;
  detail: string;
  source: string;
  createdAt: string;
  actionPath?: string;
}

export type WorkItemKind = "mission" | "order";
export type WorkItemStatus = "queued" | "running" | "review" | "done";

export interface WorkItem {
  id: string;
  kind: WorkItemKind;
  title: string;
  status: WorkItemStatus;
  owner: string;
  progress?: number;
  updatedAt: string;
}

export type CrewMemberStatus = "working" | "idle" | "waiting" | "disabled";

export interface CrewStatusItem {
  id: string;
  name: string;
  role: string;
  enabled: boolean;
  primary: boolean;
  status: CrewMemberStatus;
  activeWork?: string;
}

export interface OperationsWorkBuckets {
  queued: WorkItem[];
  running: WorkItem[];
  review: WorkItem[];
  done: WorkItem[];
}

export interface OperationsSummary {
  generatedAt: string;
  waitingCount: number;
  waiting: WaitingItem[];
  work: OperationsWorkBuckets;
  crew: CrewStatusItem[];
  spend: SpendSummary;
}

export interface OperationsHubOptions {
  getWaiting?: () => WaitingItem[] | Promise<WaitingItem[]>;
  getWork?: () => WorkItem[] | Promise<WorkItem[]>;
  getCrew?: () => CrewStatusItem[] | Promise<CrewStatusItem[]>;
  spend: SpendTracker;
  clock?: () => number;
}

export type OperationsListener = (summary: OperationsSummary) => void;

export interface OperationsApiOptions {
  hub: OperationsHub;
  spend: SpendTracker;
  authorize: (request: Request) => boolean | Promise<boolean>;
}

const RESPONSE_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

const SSE_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache, no-store, must-revalidate",
  connection: "keep-alive",
  "x-content-type-options": "nosniff",
};

const TEXT_ENCODER = new TextEncoder();
export const SSE_PING_MS = 8_000;
const SSE_PING = TEXT_ENCODER.encode(": ping\n\n");

function formatSseEvent(event: string, data: unknown): Uint8Array {
  return TEXT_ENCODER.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: RESPONSE_HEADERS });
}

function errorResponse(status: number, code: string, message?: string): Response {
  return jsonResponse(message ? { ok: false, error: code, message } : { ok: false, error: code }, status);
}

async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  const ct = request.headers.get("content-type") ?? "";
  if (!/^application\/json(?:\s*;|\s*$)/i.test(ct)) return null;
  const text = await request.text();
  if (text.length > 64 * 1024) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export class OperationsHub {
  private readonly getWaiting: () => WaitingItem[] | Promise<WaitingItem[]>;
  private readonly getWork: () => WorkItem[] | Promise<WorkItem[]>;
  private readonly getCrew: () => CrewStatusItem[] | Promise<CrewStatusItem[]>;
  private readonly spend: SpendTracker;
  private readonly clock: () => number;

  private readonly listeners = new Set<OperationsListener>();
  private broadcasting = false;
  private pendingNotify = false;

  constructor(options: OperationsHubOptions) {
    this.getWaiting = options.getWaiting ?? (() => []);
    this.getWork = options.getWork ?? (() => []);
    this.getCrew = options.getCrew ?? (() => []);
    this.spend = options.spend;
    this.clock = options.clock ?? Date.now;
  }

  get subscriberCount(): number {
    return this.listeners.size;
  }

  async getSummary(): Promise<OperationsSummary> {
    const [waitingRaw, workRaw, crewRaw] = await Promise.all([
      this.getWaiting(),
      this.getWork(),
      this.getCrew(),
    ]);

    const waiting = Array.isArray(waitingRaw) ? [...waitingRaw] : [];
    const workList = Array.isArray(workRaw) ? workRaw : [];
    const crew = Array.isArray(crewRaw) ? [...crewRaw] : [];

    const work: OperationsWorkBuckets = {
      queued: [],
      running: [],
      review: [],
      done: [],
    };

    for (const item of workList) {
      if (item.status === "queued") work.queued.push(item);
      else if (item.status === "running") work.running.push(item);
      else if (item.status === "review") work.review.push(item);
      else if (item.status === "done") work.done.push(item);
    }

    const nowMs = this.clock();
    return {
      generatedAt: new Date(nowMs).toISOString(),
      waitingCount: waiting.length,
      waiting,
      work,
      crew,
      spend: this.spend.summary(nowMs),
    };
  }

  subscribe(listener: OperationsListener): () => void {
    this.listeners.add(listener);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.listeners.delete(listener);
    };
  }

  notify(): void {
    if (this.listeners.size === 0) return;
    if (this.broadcasting) {
      this.pendingNotify = true;
      return;
    }
    void this.flushBroadcast();
  }

  private async flushBroadcast(): Promise<void> {
    this.broadcasting = true;
    try {
      do {
        this.pendingNotify = false;
        if (this.listeners.size === 0) break;
        const summary = await this.getSummary();
        for (const listener of Array.from(this.listeners)) {
          try {
            listener(summary);
          } catch {
            // Isolate broken subscribers so remaining subscribers still receive updates.
          }
        }
      } while (this.pendingNotify && this.listeners.size > 0);
    } catch {
      // Avoid unhandled rejection if a getter throws during async notify.
    } finally {
      this.broadcasting = false;
    }
  }
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function createOperationsApi({ hub, spend, authorize }: OperationsApiOptions) {
  return async function operationsApi(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    if (pathname !== "/api/operations" && !pathname.startsWith("/api/operations/")) {
      return null;
    }

    const isOwner = await authorize(request);
    if (!isOwner) {
      return errorResponse(403, "owner_only");
    }

    const method = request.method.toUpperCase();

    try {
      if (pathname === "/api/operations/summary") {
        if (method !== "GET") return errorResponse(405, "method_not_allowed");
        const summary = await hub.getSummary();
        return jsonResponse({ ok: true, summary });
      }

      if (pathname === "/api/operations/events") {
        if (method !== "GET") return errorResponse(405, "method_not_allowed");

        const signal = request.signal;
        if (signal.aborted) {
          return new Response(null, { status: 204, headers: RESPONSE_HEADERS });
        }

        const initialSummary = await hub.getSummary();
        if (signal.aborted) {
          return new Response(null, { status: 204, headers: RESPONSE_HEADERS });
        }

        let closed = false;
        let unsubscribe: (() => void) | null = null;
        let onAbort: (() => void) | null = null;

        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const cleanup = () => {
              if (closed) return;
              closed = true;
              if (unsubscribe) {
                unsubscribe();
                unsubscribe = null;
              }
              if (onAbort) {
                signal.removeEventListener("abort", onAbort);
                onAbort = null;
              }
              try {
                controller.close();
              } catch {
                // Stream may already be closed or errored.
              }
            };

            onAbort = cleanup;
            if (signal.aborted) {
              cleanup();
              return;
            }
            signal.addEventListener("abort", onAbort, { once: true });

            try {
              controller.enqueue(formatSseEvent("summary", initialSummary));
            } catch {
              cleanup();
              return;
            }

            // Bun closes connections idle for 10s; a comment line keeps the stream open between summaries.
            const ping = setInterval(() => {
              if (closed) return clearInterval(ping);
              try {
                controller.enqueue(SSE_PING);
              } catch {
                clearInterval(ping);
                cleanup();
              }
            }, SSE_PING_MS);

            unsubscribe = hub.subscribe((summary) => {
              if (closed) return;
              try {
                controller.enqueue(formatSseEvent("summary", summary));
              } catch {
                cleanup();
              }
            });
          },
          cancel() {
            if (closed) return;
            closed = true;
            if (unsubscribe) {
              unsubscribe();
              unsubscribe = null;
            }
            if (onAbort) {
              signal.removeEventListener("abort", onAbort);
              onAbort = null;
            }
          },
        });

        return new Response(stream, {
          status: 200,
          headers: SSE_HEADERS,
        });
      }

      if (pathname === "/api/operations/spend") {
        if (method !== "GET") return errorResponse(405, "method_not_allowed");
        const limitParam = url.searchParams.get("limit");
        let limit = 50;
        if (limitParam !== null) {
          const parsed = Number.parseInt(limitParam, 10);
          if (!Number.isFinite(parsed) || parsed <= 0) {
            return errorResponse(400, "invalid_limit", "limit must be a positive integer.");
          }
          limit = Math.min(parsed, 500);
        }
        return jsonResponse({
          ok: true,
          summary: spend.summary(),
          recent: spend.listRecent(limit),
        });
      }

      if (pathname === "/api/operations/spend/record") {
        if (method !== "POST") return errorResponse(405, "method_not_allowed");
        const body = await readJsonBody(request);
        if (!body) {
          return errorResponse(400, "invalid_request", "Expected JSON object body.");
        }

        const connectorId = typeof body.connectorId === "string" ? body.connectorId.trim() : "";
        const modelId = typeof body.modelId === "string" ? body.modelId.trim() : "";
        const inputTokens = body.inputTokens;
        const outputTokens = body.outputTokens;
        const costUsd = body.costUsd;

        if (!connectorId || !modelId) {
          return errorResponse(400, "invalid_request", "connectorId and modelId must be non-empty strings.");
        }
        if (!isNonNegativeFinite(inputTokens) || !isNonNegativeFinite(outputTokens)) {
          return errorResponse(
            400,
            "invalid_request",
            "inputTokens and outputTokens must be non-negative finite numbers.",
          );
        }
        if (costUsd !== undefined && !isNonNegativeFinite(costUsd)) {
          return errorResponse(400, "invalid_request", "costUsd must be a non-negative finite number.");
        }
        const hasPositiveMetric =
          isPositiveFinite(inputTokens) ||
          isPositiveFinite(outputTokens) ||
          (costUsd !== undefined && isPositiveFinite(costUsd));
        if (!hasPositiveMetric) {
          return errorResponse(
            400,
            "invalid_request",
            "At least one of inputTokens, outputTokens, or costUsd must be a positive finite number.",
          );
        }

        const record = await spend.record({
          connectorId,
          modelId,
          inputTokens,
          outputTokens,
          ...(costUsd !== undefined ? { costUsd } : {}),
        });
        hub.notify();
        return jsonResponse({ ok: true, record, summary: spend.summary() });
      }

      if (pathname === "/api/operations/spend/budget") {
        if (method !== "PUT") return errorResponse(405, "method_not_allowed");
        const body = await readJsonBody(request);
        if (!body || !("monthlyBudgetUsd" in body)) {
          return errorResponse(400, "invalid_request", "monthlyBudgetUsd is required.");
        }
        const monthlyBudgetUsd = body.monthlyBudgetUsd;
        if (monthlyBudgetUsd !== null && !isPositiveFinite(monthlyBudgetUsd)) {
          return errorResponse(
            400,
            "invalid_request",
            "monthlyBudgetUsd must be a positive finite number or null.",
          );
        }

        const updated = await spend.setBudget(monthlyBudgetUsd);
        hub.notify();
        return jsonResponse({ ok: true, monthlyBudgetUsd: updated, summary: spend.summary() });
      }

      return errorResponse(404, "not_found");
    } catch (err: unknown) {
      if (err instanceof SpendValidationError) {
        return errorResponse(400, err.code, err.message);
      }
      return errorResponse(500, "internal_error", err instanceof Error ? err.message : "Unknown error");
    }
  };
}
