import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";

export const DEVICE_CATEGORIES = ["chats", "projects", "documents", "model-settings", "task-runs"] as const;
export type DeviceCategory = typeof DEVICE_CATEGORIES[number];

export interface ConnectedDevice {
  id: string;
  name: string;
  pairedAt: string;
  lastSeenAt: string;
  receives: Record<DeviceCategory, boolean>;
  revokedAt: string | null;
}

export interface DeviceRevocation { deviceId: string; revokedAt: string }
interface StoredDevice extends ConnectedDevice { tokenHash: string }
interface PairingChallenge { id: string; codeHash: string; expiresAt: string; attempts: number; maxAttempts: number }
interface DeviceState { version: 1; challenges: PairingChallenge[]; devices: StoredDevice[]; revocations: DeviceRevocation[] }

export class DevicePairingError extends Error {
  constructor(readonly code: "invalid_input" | "challenge_not_found" | "challenge_expired" | "attempt_limit" | "invalid_code" | "device_not_found" | "device_revoked" | "unauthorized_device" | "device_limit") {
    super(code);
  }
}

export interface DeviceRegistryOptions {
  filePath: string;
  clock?: () => Date;
  randomBytes?: (size: number) => Uint8Array;
  randomId?: () => string;
  pairingLifetimeMs?: number;
  maxPairingAttempts?: number;
  maxDevices?: number;
}

const emptyState = (): DeviceState => ({ version: 1, challenges: [], devices: [], revocations: [] });
const digest = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const safeEqualHex = (left: string, right: string) => {
  if (!/^[\da-f]{64}$/.test(left) || !/^[\da-f]{64}$/.test(right)) return false;
  return timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
};
const snapshotDevice = (d: StoredDevice): ConnectedDevice => ({
  id: d.id, name: d.name, pairedAt: d.pairedAt, lastSeenAt: d.lastSeenAt,
  receives: { ...d.receives }, revokedAt: d.revokedAt,
});

function parseState(value: unknown): DeviceState {
  if (!value || typeof value !== "object") throw new Error("Invalid connected-device state.");
  const state = value as Partial<DeviceState>;
  if (state.version !== 1 || !Array.isArray(state.challenges) || !Array.isArray(state.devices) || !Array.isArray(state.revocations)) {
    throw new Error("Invalid connected-device state.");
  }
  for (const challenge of state.challenges) {
    if (!challenge || typeof challenge.id !== "string" || !/^[\da-f]{64}$/.test(challenge.codeHash) ||
        typeof challenge.expiresAt !== "string" || !Number.isInteger(challenge.attempts) || !Number.isInteger(challenge.maxAttempts)) {
      throw new Error("Invalid pairing challenge in device state.");
    }
  }
  for (const device of state.devices) {
    if (!device || typeof device.id !== "string" || typeof device.name !== "string" || typeof device.tokenHash !== "string" ||
        typeof device.pairedAt !== "string" || typeof device.lastSeenAt !== "string" || typeof device.revokedAt !== "string" && device.revokedAt !== null ||
        !device.receives || DEVICE_CATEGORIES.some((category) => typeof device.receives[category] !== "boolean")) {
      throw new Error("Invalid connected device in device state.");
    }
  }
  return structuredClone(state as DeviceState);
}

/** Host-side, persistent pairing registry. It never discovers peers or sends device traffic. */
export class ConnectedDeviceRegistry {
  private readonly filePath: string;
  private readonly clock: () => Date;
  private readonly bytes: (size: number) => Uint8Array;
  private readonly id: () => string;
  private readonly pairingLifetimeMs: number;
  private readonly maxPairingAttempts: number;
  private readonly maxDevices: number;
  private state: DeviceState = emptyState();
  private loaded = false;
  private chain: Promise<void> = Promise.resolve();

  constructor(options: DeviceRegistryOptions) {
    if (!options.filePath.trim()) throw new TypeError("filePath must not be empty.");
    this.filePath = resolve(options.filePath);
    this.clock = options.clock ?? (() => new Date());
    this.bytes = options.randomBytes ?? ((size) => randomBytes(size));
    this.id = options.randomId ?? randomUUID;
    this.pairingLifetimeMs = options.pairingLifetimeMs ?? 5 * 60_000;
    this.maxPairingAttempts = options.maxPairingAttempts ?? 5;
    this.maxDevices = options.maxDevices ?? 10;
    if (!Number.isInteger(this.pairingLifetimeMs) || this.pairingLifetimeMs < 1 || !Number.isInteger(this.maxPairingAttempts) || this.maxPairingAttempts < 1 || !Number.isInteger(this.maxDevices) || this.maxDevices < 1) {
      throw new RangeError("Pairing lifetime, attempt limit, and device limit must be positive integers.");
    }
  }

  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.chain;
    let release!: () => void;
    this.chain = new Promise<void>((resolveLock) => { release = resolveLock; });
    await previous;
    try { await this.loadUnlocked(); return await fn(); }
    finally { release(); }
  }

  private async loadUnlocked(): Promise<void> {
    if (this.loaded) return;
    try { this.state = parseState(JSON.parse(await readFile(this.filePath, "utf8"))); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.state = emptyState();
      await this.persist(this.state);
    }
    this.loaded = true;
  }

  private async persist(state: DeviceState): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp-${this.id()}`;
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(tmp, "wx", 0o600);
      await handle.writeFile(JSON.stringify(state, null, 2));
      await handle.sync();
      await handle.close(); handle = undefined;
      await rename(tmp, this.filePath);
    } catch (error) {
      try { await handle?.close(); } catch {}
      try { await rm(tmp, { force: true }); } catch {}
      throw error;
    }
  }

  async beginPairing(): Promise<{ challengeId: string; code: string; expiresAt: string; maxAttempts: number }> {
    return this.exclusive(async () => {
      if (this.state.devices.filter((device) => !device.revokedAt).length >= this.maxDevices) throw new DevicePairingError("device_limit");
      const now = this.clock();
      this.state.challenges = this.state.challenges.filter((c) => Date.parse(c.expiresAt) > now.getTime() && c.attempts < c.maxAttempts);
      const code = Buffer.from(this.bytes(32)).toString("base64url");
      if (code.length < 40) throw new Error("Pairing code source returned insufficient entropy.");
      const challenge = {
        id: this.id(), codeHash: digest(code), expiresAt: new Date(now.getTime() + this.pairingLifetimeMs).toISOString(),
        attempts: 0, maxAttempts: this.maxPairingAttempts,
      };
      this.state.challenges.push(challenge);
      await this.persist(this.state);
      return { challengeId: challenge.id, code, expiresAt: challenge.expiresAt, maxAttempts: challenge.maxAttempts };
    });
  }

  async claimPairing(input: { challengeId: string; code: string; deviceName: string }): Promise<{ device: ConnectedDevice; token: string }> {
    const name = input.deviceName.trim();
    if (!input.challengeId || typeof input.code !== "string" || !name || [...name].length > 80) throw new DevicePairingError("invalid_input");
    return this.exclusive(async () => {
      const index = this.state.challenges.findIndex((challenge) => challenge.id === input.challengeId);
      if (index < 0) throw new DevicePairingError("challenge_not_found");
      const challenge = this.state.challenges[index]!;
      if (Date.parse(challenge.expiresAt) <= this.clock().getTime()) {
        this.state.challenges.splice(index, 1); await this.persist(this.state);
        throw new DevicePairingError("challenge_expired");
      }
      if (!safeEqualHex(challenge.codeHash, digest(input.code))) {
        challenge.attempts++;
        if (challenge.attempts >= challenge.maxAttempts) this.state.challenges.splice(index, 1);
        await this.persist(this.state);
        throw new DevicePairingError(challenge.attempts >= challenge.maxAttempts ? "attempt_limit" : "invalid_code");
      }
      if (this.state.devices.filter((device) => !device.revokedAt).length >= this.maxDevices) throw new DevicePairingError("device_limit");
      this.state.challenges.splice(index, 1);
      const now = this.clock().toISOString();
      const token = Buffer.from(this.bytes(32)).toString("base64url");
      if (token.length < 40) throw new Error("Device token source returned insufficient entropy.");
      const device: StoredDevice = {
        id: this.id(), name, pairedAt: now, lastSeenAt: now, tokenHash: digest(token), revokedAt: null,
        receives: Object.fromEntries(DEVICE_CATEGORIES.map((category) => [category, false])) as Record<DeviceCategory, boolean>,
      };
      this.state.devices.push(device);
      await this.persist(this.state);
      return { device: snapshotDevice(device), token };
    });
  }

  async listDevices(): Promise<ConnectedDevice[]> {
    return this.exclusive(async () => this.state.devices.map(snapshotDevice).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)));
  }

  async setReceive(id: string, category: DeviceCategory, enabled: boolean): Promise<ConnectedDevice> {
    if (!DEVICE_CATEGORIES.includes(category) || typeof enabled !== "boolean") throw new DevicePairingError("invalid_input");
    return this.exclusive(async () => {
      const device = this.state.devices.find((candidate) => candidate.id === id);
      if (!device) throw new DevicePairingError("device_not_found");
      if (device.revokedAt) throw new DevicePairingError("device_revoked");
      device.receives[category] = enabled;
      await this.persist(this.state);
      return snapshotDevice(device);
    });
  }

  async authenticate(id: string, token: string): Promise<boolean> {
    return this.exclusive(async () => {
      const device = this.state.devices.find((candidate) => candidate.id === id);
      return Boolean(device && !device.revokedAt && safeEqualHex(device.tokenHash, digest(token)));
    });
  }

  async markSeen(id: string, token: string): Promise<ConnectedDevice> {
    return this.exclusive(async () => {
      const device = this.state.devices.find((candidate) => candidate.id === id);
      if (!device) throw new DevicePairingError("device_not_found");
      if (device.revokedAt) throw new DevicePairingError("device_revoked");
      if (!safeEqualHex(device.tokenHash, digest(token))) throw new DevicePairingError("unauthorized_device");
      device.lastSeenAt = this.clock().toISOString();
      await this.persist(this.state);
      return snapshotDevice(device);
    });
  }

  async forget(id: string): Promise<DeviceRevocation> {
    return this.exclusive(async () => {
      const device = this.state.devices.find((candidate) => candidate.id === id);
      if (!device) throw new DevicePairingError("device_not_found");
      if (!device.revokedAt) {
        device.revokedAt = this.clock().toISOString();
        device.tokenHash = "";
        this.state.revocations.push({ deviceId: device.id, revokedAt: device.revokedAt });
        await this.persist(this.state);
      }
      return { deviceId: device.id, revokedAt: device.revokedAt };
    });
  }

  async revocations(): Promise<DeviceRevocation[]> {
    return this.exclusive(async () => structuredClone(this.state.revocations));
  }
}
