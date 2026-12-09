import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEgressPolicyApi } from "../src/api.ts";
import { EgressDeniedError, EgressPolicyStore, runWithEgressPolicy } from "../src/policy.ts";

let tempDir = "";

afterEach(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
    tempDir = "";
  }
});

async function setup() {
  tempDir = await mkdtemp(join(tmpdir(), "caesar-egress-policy-"));
  const filePath = join(tempDir, "egress-policy.json");
  const store = new EgressPolicyStore({ filePath });
  await store.load();
  return { filePath, store };
}

describe("A-045 outbound egress policy", () => {
  test("fresh install denies calls and records the attempted host+trigger as off", async () => {
    const { store } = await setup();
    let calls = 0;

    expect(await store.listTargets()).toEqual([]);
    expect(JSON.parse(await readFile(join(tempDir, "egress-policy.json"), "utf8"))).toEqual({ version: 1, targets: [] });
    await expect(
      runWithEgressPolicy(store, "https://api.example.test/v1/messages", "connector:claude:chat", async () => {
        calls++;
        return "sent";
      }),
    ).rejects.toBeInstanceOf(EgressDeniedError);

    expect(calls).toBe(0);
    expect(await store.listTargets()).toMatchObject([
      { host: "api.example.test", trigger: "connector:claude:chat", enabled: false },
    ]);
  });

  test("requires explicit enable and enforces exact host and trigger, then honors disable", async () => {
    const { store } = await setup();
    let calls = 0;
    await store.setTarget("API.EXAMPLE.TEST.", "connector:claude:chat", true);

    const result = await runWithEgressPolicy(store, new URL("https://api.example.test/v1/messages"), "connector:claude:chat", async () => {
      calls++;
      return "sent";
    });
    expect(result).toBe("sent");
    expect(calls).toBe(1);

    await expect(runWithEgressPolicy(store, "https://api.example.test", "connector:claude:models", () => {
      calls++;
    })).rejects.toBeInstanceOf(EgressDeniedError);
    await expect(runWithEgressPolicy(store, "https://sub.api.example.test", "connector:claude:chat", () => {
      calls++;
    })).rejects.toBeInstanceOf(EgressDeniedError);

    await store.setTarget("api.example.test", "connector:claude:chat", false);
    await expect(runWithEgressPolicy(store, "api.example.test", "connector:claude:chat", () => {
      calls++;
    })).rejects.toBeInstanceOf(EgressDeniedError);
    expect(calls).toBe(1);
    expect(await store.allows("API.EXAMPLE.TEST.", "connector:claude:chat")).toBe(false);
  });

  test("persists switches and returns the owner audit listing through the API", async () => {
    const { filePath, store } = await setup();
    await store.registerTarget("api.example.test", "connector:codex:chat");
    await store.setTarget("telemetry.example.test", "usage:upload", true);

    let isOwner = false;
    const api = createEgressPolicyApi(store, { authorize: () => isOwner });
    const deniedRead = await api(new Request("http://caesar.test/api/egress/policy"));
    expect(deniedRead?.status).toBe(403);

    isOwner = true;
    const listing = await api(new Request("http://caesar.test/api/egress/policy"));
    expect(listing?.status).toBe(200);
    expect((await listing!.json()) as { hosts: unknown[] }).toMatchObject({
      hosts: [
        { host: "api.example.test", trigger: "connector:codex:chat", enabled: false },
        { host: "telemetry.example.test", trigger: "usage:upload", enabled: true },
      ],
    });

    const changed = await api(new Request("http://caesar.test/api/egress/policy", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ host: "api.example.test", trigger: "connector:codex:chat", enabled: true }),
    }));
    expect(changed?.status).toBe(200);

    const reopened = new EgressPolicyStore({ filePath });
    expect(await reopened.load()).toMatchObject([
      { host: "api.example.test", trigger: "connector:codex:chat", enabled: true },
      { host: "telemetry.example.test", trigger: "usage:upload", enabled: true },
    ]);
  });
});
