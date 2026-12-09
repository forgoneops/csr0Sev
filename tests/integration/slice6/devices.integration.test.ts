import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateManifest, verifyModuleEntry } from "../../../core/modules/src/manifest.ts";
import { handle, smoke } from "../../../modules/caesar-devices/src/index.ts";
import { ConnectedDeviceRegistry, createDeviceApi, DEVICE_CATEGORIES } from "../../../modules/caesar-devices/src/index.ts";

let dir: string;
let registry: ConnectedDeviceRegistry;
let api: ReturnType<typeof createDeviceApi>;
let current = new Date("2026-12-07T12:00:00.000Z");
const clock = () => new Date(current);

function request(path: string, method = "GET", body?: unknown, role: "owner" | "agent" = "owner", authorization?: string) {
  return api(new Request(`http://local.test/api/devices${path}`, {
    method,
    headers: {
      "x-caesar-role": role,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(authorization ? { authorization } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }));
}

async function json(response: Response | null) {
  expect(response).not.toBeNull();
  return response!.json() as Promise<Record<string, any>>;
}

async function beginAndClaim(name = "Office laptop") {
  const started = await json(await request("/pairings", "POST"));
  const pairing = started.pairing;
  const claimed = await json(await request("/pair/claim", "POST", {
    challengeId: pairing.challengeId,
    code: pairing.code,
    deviceName: name,
  }));
  return { pairing, device: claimed.device, token: claimed.token };
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "caesar-devices-it-"));
  current = new Date("2026-12-07T12:00:00.000Z");
  registry = new ConnectedDeviceRegistry({ filePath: join(dir, "devices.json"), clock });
  api = createDeviceApi(registry, { authorizeOwner: (req) => req.headers.get("x-caesar-role") === "owner" });
});

afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe("caesar.devices local API", () => {
  test("manifest passes the existing module contract and its verified entry exposes smoke/describe", async () => {
    const moduleDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../../modules/caesar-devices");
    const manifest = validateManifest(JSON.parse(await readFile(join(moduleDir, "manifest.json"), "utf8")));
    await expect(verifyModuleEntry(moduleDir, manifest)).resolves.toBe(join(moduleDir, manifest.entry));
    expect(await smoke()).toBe(true);
    expect(await handle("describe", null, { hasGrant: (grant) => grant === "ui:panel" })).toMatchObject({ ok: true, categories: DEVICE_CATEGORIES });
    expect(await handle("describe", null, { hasGrant: () => false })).toMatchObject({ ok: false, code: "grant_denied" });
    expect(await handle("pair", null, { hasGrant: () => true })).toMatchObject({ ok: false, code: "use_local_device_api" });
  });

  test("requires owner for management and never returns pairing credentials in the device listing", async () => {
    const denied = await request("", "GET", undefined, "agent");
    expect(denied?.status).toBe(403);
    const claimed = await beginAndClaim();
    const listed = await json(await request(""));
    expect(listed.devices).toHaveLength(1);
    expect(listed.devices[0]).toMatchObject({ id: claimed.device.id, name: "Office laptop", revokedAt: null });
    expect(listed.devices[0].token).toBeUndefined();
    expect(listed.devices[0].tokenHash).toBeUndefined();
    expect(listed.devices[0].receives).toEqual(Object.fromEntries(DEVICE_CATEGORIES.map((category) => [category, false])));
  });

  test("pairing code is one-use, expires, and stops after the configured wrong-code limit", async () => {
    const started = await json(await request("/pairings", "POST"));
    const pairing = started.pairing;
    const wrong = () => request("/pair/claim", "POST", { challengeId: pairing.challengeId, code: "wrong", deviceName: "Nope" });
    for (let i = 0; i < pairing.maxAttempts - 1; i++) expect((await wrong())?.status).toBe(401);
    const locked = await wrong();
    expect(locked?.status).toBe(401);
    expect(await (await locked!).json()).toMatchObject({ error: "attempt_limit" });
    expect((await request("/pair/claim", "POST", { challengeId: pairing.challengeId, code: pairing.code, deviceName: "Late" }))?.status).toBe(409);

    const expiring = await json(await request("/pairings", "POST"));
    current = new Date(Date.parse(expiring.pairing.expiresAt) + 1);
    const expired = await request("/pair/claim", "POST", { challengeId: expiring.pairing.challengeId, code: expiring.pairing.code, deviceName: "Expired" });
    expect(expired?.status).toBe(409);
    expect(await (await expired!).json()).toMatchObject({ error: "challenge_expired" });
  });

  test("receive switches, heartbeat last-seen and forget revocation survive reopening", async () => {
    const paired = await beginAndClaim("Tablet");
    const updated = await json(await request(`/${paired.device.id}/receive`, "PATCH", { category: "documents", enabled: true }));
    expect(updated.device.receives.documents).toBe(true);
    current = new Date("2026-12-07T12:01:00.000Z");
    const heartbeat = await json(await request(`/${paired.device.id}/heartbeat`, "POST", {}, "agent", `Bearer ${paired.token}`));
    expect(heartbeat.device.lastSeenAt).toBe(current.toISOString());

    registry = new ConnectedDeviceRegistry({ filePath: join(dir, "devices.json"), clock });
    api = createDeviceApi(registry, { authorizeOwner: (req) => req.headers.get("x-caesar-role") === "owner" });
    expect((await json(await request(""))).devices[0].receives.documents).toBe(true);
    const forgotten = await json(await request(`/${paired.device.id}`, "DELETE"));
    expect(forgotten.revocation).toMatchObject({ deviceId: paired.device.id, revokedAt: current.toISOString() });
    expect(await registry.authenticate(paired.device.id, paired.token)).toBe(false);
    expect(await registry.revocations()).toEqual([forgotten.revocation]);
    const forbiddenReEnable = await request(`/${paired.device.id}/receive`, "PATCH", { category: "documents", enabled: false });
    expect(forbiddenReEnable?.status).toBe(409);
  });

  test("persisted file stores only challenge and device token digests", async () => {
    const pairing = await json(await request("/pairings", "POST"));
    const claim = await json(await request("/pair/claim", "POST", {
      challengeId: pairing.pairing.challengeId,
      code: pairing.pairing.code,
      deviceName: "Key check",
    }));
    const persisted = await readFile(join(dir, "devices.json"), "utf8");
    expect(persisted).not.toContain(pairing.pairing.code);
    expect(persisted).not.toContain(claim.token);
  });

  test("enforces the configured active-device cap and frees a slot after forgetting a device", async () => {
    registry = new ConnectedDeviceRegistry({ filePath: join(dir, "capped.json"), clock, maxDevices: 1 });
    api = createDeviceApi(registry, { authorizeOwner: (req) => req.headers.get("x-caesar-role") === "owner" });
    await beginAndClaim("First device");
    const full = await request("/pairings", "POST");
    expect(full?.status).toBe(409);
    expect(await (await full!).json()).toMatchObject({ error: "device_limit" });
    const first = (await registry.listDevices())[0]!;
    await registry.forget(first.id);
    expect((await request("/pairings", "POST"))?.status).toBe(201);
  });
});
