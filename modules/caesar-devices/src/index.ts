import { DEVICE_CATEGORIES } from "./devices.ts";

export { createDeviceApi } from "./api.ts";
export { ConnectedDeviceRegistry, DEVICE_CATEGORIES, DevicePairingError } from "./devices.ts";
export type { ConnectedDevice, DeviceCategory, DeviceRegistryOptions, DeviceRevocation } from "./devices.ts";

/** The module host's smoke contract. The stateful registry is mounted by its local host API. */
export function smoke(): boolean {
  return DEVICE_CATEGORIES.length === 5;
}

/** Minimal manifest-host action. Mutating operations belong to the owner-authenticated local API. */
export async function handle(action: string, _payload: unknown, ctx: { hasGrant(grant: string): boolean }) {
  if (action !== "describe") return { ok: false, code: "use_local_device_api" };
  if (!ctx.hasGrant("ui:panel")) return { ok: false, code: "grant_denied" };
  return { ok: true, categories: DEVICE_CATEGORIES };
}
