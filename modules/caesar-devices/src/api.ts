import { ConnectedDeviceRegistry, DevicePairingError, DEVICE_CATEGORIES, type DeviceCategory } from "./devices.ts";

export interface DeviceApiOptions {
  authorizeOwner: (request: Request) => boolean | Promise<boolean>;
}

const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers });
const error = (status: number, code: string) => json({ ok: false, error: code }, status);

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  if (!/^application\/json(?:\s*;|\s*$)/i.test(request.headers.get("content-type") ?? "")) return null;
  const raw = await request.text();
  if (raw.length > 8 * 1024) return null;
  try { const value: unknown = JSON.parse(raw); return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null; }
  catch { return null; }
}

export function createDeviceApi(registry: ConnectedDeviceRegistry, options: DeviceApiOptions) {
  return async function deviceApi(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/devices")) return null;
    const path = url.pathname.replace(/\/$/, "") || "/";
    try {
      if (request.method === "POST" && path === "/api/devices/pair/claim") {
        const body = await readBody(request);
        if (!body || typeof body.challengeId !== "string" || typeof body.code !== "string" || typeof body.deviceName !== "string") return error(400, "invalid_request");
        const result = await registry.claimPairing({ challengeId: body.challengeId, code: body.code, deviceName: body.deviceName });
        return json({ ok: true, ...result }, 201);
      }
      const matchHeartbeat = /^\/api\/devices\/([\da-f-]+)\/heartbeat$/i.exec(path);
      if (request.method === "POST" && matchHeartbeat) {
        const id = matchHeartbeat[1]!;
        const token = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
        if (!token || !(await registry.authenticate(id, token))) return error(401, "device_unauthorized");
        return json({ ok: true, device: await registry.markSeen(id, token) });
      }
      if (!(await options.authorizeOwner(request))) return error(403, "owner_only");
      if (request.method === "GET" && path === "/api/devices") return json({ ok: true, devices: await registry.listDevices(), categories: DEVICE_CATEGORIES });
      if (request.method === "POST" && path === "/api/devices/pairings") return json({ ok: true, pairing: await registry.beginPairing() }, 201);
      const categoryMatch = /^\/api\/devices\/([\da-f-]+)\/receive$/i.exec(path);
      if (request.method === "PATCH" && categoryMatch) {
        const body = await readBody(request);
        if (!body || typeof body.category !== "string" || !DEVICE_CATEGORIES.includes(body.category as DeviceCategory) || typeof body.enabled !== "boolean") return error(400, "invalid_request");
        return json({ ok: true, device: await registry.setReceive(categoryMatch[1]!, body.category as DeviceCategory, body.enabled) });
      }
      const forgetMatch = /^\/api\/devices\/([\da-f-]+)$/i.exec(path);
      if (request.method === "DELETE" && forgetMatch) return json({ ok: true, revocation: await registry.forget(forgetMatch[1]!) });
      return error(404, "not_found");
    } catch (err: unknown) {
      if (err instanceof DevicePairingError) {
        const status = err.code === "invalid_code" || err.code === "attempt_limit" ? 401 : err.code === "invalid_input" ? 400 : 409;
        return error(status, err.code);
      }
      return error(500, "device_api_failed");
    }
  };
}
