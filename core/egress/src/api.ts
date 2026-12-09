import { EgressPolicyStore } from "./policy.ts";

const MAX_BODY_BYTES = 8 * 1024;

export interface EgressPolicyApiOptions {
  /** Must be wired to the host's authenticated owner check. */
  authorize: (request: Request) => boolean | Promise<boolean>;
}

function errorResponse(status: number, error: string): Response {
  return Response.json({ ok: false, error }, { status });
}

/**
 * Standalone handler to compose into the Caesar API fallback after the host's
 * Host/Origin checks. Both the audit listing and switch mutations are owner-gated.
 */
export function createEgressPolicyApi(
  store: EgressPolicyStore,
  options: EgressPolicyApiOptions,
): (request: Request) => Promise<Response | null> {
  return async (request) => {
    const url = new URL(request.url);
    if (url.pathname !== "/api/egress/policy") return null;
    if (request.method !== "GET" && request.method !== "PUT") return errorResponse(405, "method_not_allowed");

    let authorized = false;
    try {
      authorized = await options.authorize(request);
    } catch {
      authorized = false;
    }
    if (!authorized) return errorResponse(403, "owner_required");

    if (request.method === "GET") {
      return Response.json({ ok: true, hosts: await store.listTargets() });
    }

    const contentType = request.headers.get("content-type") ?? "";
    if (!/^application\/json(?:\s*;|\s*$)/i.test(contentType)) return errorResponse(400, "invalid_content_type");
    const contentLength = Number(request.headers.get("content-length") ?? 0);
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) return errorResponse(413, "too_large");

    let text: string;
    try {
      text = await request.text();
    } catch {
      return errorResponse(400, "invalid_request");
    }
    if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return errorResponse(413, "too_large");

    let body: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return errorResponse(400, "invalid_request");
      body = parsed as Record<string, unknown>;
    } catch {
      return errorResponse(400, "invalid_json");
    }
    if (typeof body.host !== "string" || typeof body.trigger !== "string" || typeof body.enabled !== "boolean") {
      return errorResponse(400, "invalid_request");
    }

    try {
      const target = await store.setTarget(body.host, body.trigger, body.enabled);
      return Response.json({ ok: true, target });
    } catch (error) {
      if (error instanceof TypeError) return errorResponse(400, "invalid_egress_target");
      throw error;
    }
  };
}
