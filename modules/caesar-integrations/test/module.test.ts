import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { ModuleHost } from "../../../core/modules/src/index.ts";
import {
  createCaesarIntegrations,
  handle,
  renderIntegrationsPanel,
  type CalendarItem,
  type CredentialStore,
  type MailCalendarProvider,
  type MailItem,
  type OutboundDraft,
  type ProviderId,
} from "../src/index.ts";

let tempDir = "";
afterEach(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
  tempDir = "";
});

class FakeCredentials implements CredentialStore {
  readonly values = new Map<ProviderId, string>();
  deletes = 0;
  async get(provider: ProviderId) { return this.values.get(provider) ?? null; }
  async set(provider: ProviderId, token: string) { this.values.set(provider, token); }
  async delete(provider: ProviderId) { this.deletes++; this.values.delete(provider); }
}

class FakeProvider implements MailCalendarProvider {
  readonly sent: OutboundDraft[] = [];
  mailReads = 0;
  calendarReads = 0;
  async readMail(token: string): Promise<MailItem[]> {
    this.mailReads++;
    return [{ id: "mail-1", from: "sender@example.test", to: ["owner@example.test"], subject: "Fixture mail", preview: `fixture text ${token}`, receivedAt: "2026-12-07T09:00:00.000Z", accessToken: token } as MailItem];
  }
  async readCalendar(token: string): Promise<CalendarItem[]> {
    this.calendarReads++;
    return [{ id: "event-1", title: `Fixture event ${token}`, startsAt: "2026-12-08T10:00:00.000Z", endsAt: "2026-12-08T10:30:00.000Z" }];
  }
  async sendMail(token: string, draft: OutboundDraft) {
    expect(token).toBe("fake-secret-token-123");
    this.sent.push(structuredClone(draft));
  }
}

function fixture() {
  const credentials = new FakeCredentials();
  const google = new FakeProvider();
  const microsoft = new FakeProvider();
  const service = createCaesarIntegrations({
    credentials,
    providers: { google, microsoft },
    now: () => new Date("2026-12-07T12:00:00.000Z"),
    createId: () => "confirm-1",
  });
  return { credentials, google, microsoft, service };
}

describe("caesar integrations with fake providers", () => {
  test("manifest installs through ModuleHost and exports a compatible isolated handler", async () => {
    tempDir = await mkdtemp(resolve(tmpdir(), "slice8-module-host-"));
    const moduleDir = resolve(import.meta.dir, "..");
    const manifest = JSON.parse(await readFile(resolve(moduleDir, "manifest.json"), "utf8"));
    const host = new ModuleHost({ stateFile: resolve(tempDir, "modules.json") });
    const installed = await host.install(manifest, moduleDir);
    expect(installed.ok).toBe(true);
    expect(await host.invoke("caesar-integrations", "ping", null, "ui:panel")).toMatchObject({
      ok: true,
      result: { module: "caesar-integrations", ok: true },
    });
    expect(handle("contract")).toMatchObject({ module: "caesar-integrations", actions: ["ping", "contract"] });
  });

  test("fake-provider mail and calendar reads redact credentials and disconnect deletes them", async () => {
    const { credentials, google, service } = fixture();
    expect(await service.connections()).toEqual([
      { provider: "google", connected: false },
      { provider: "microsoft", connected: false },
    ]);
    expect(await service.connect("google", "fake-secret-token-123")).toEqual({ ok: true, connection: { provider: "google", connected: true } });
    const mail = await service.readMail("google");
    const calendar = await service.readCalendar("google");
    expect(google.mailReads).toBe(1);
    expect(google.calendarReads).toBe(1);
    expect(JSON.stringify({ mail, calendar, connections: await service.connections() })).not.toContain("fake-secret-token-123");
    expect(mail).toMatchObject({ ok: true, messages: [{ subject: "Fixture mail", preview: "fixture text [redacted]", accessToken: "[redacted]" }] });
    expect(calendar).toMatchObject({ ok: true, events: [{ title: "Fixture event [redacted]" }] });
    expect(await service.disconnect("google")).toEqual({ ok: true });
    expect(credentials.values.has("google")).toBe(false);
    expect(credentials.deletes).toBe(1);
    expect(await service.readMail("google")).toEqual({ ok: false, error: "not_connected" });
  });

  test("outbound mail is not called until the displayed confirmation is explicitly accepted once", async () => {
    const { google, service } = fixture();
    await service.connect("google", "fake-secret-token-123");
    const draft = { to: "recipient@example.test", subject: "Fixture subject", body: "Fixture message body" };
    const prepared = await service.prepareSend("google", draft);
    expect(prepared.ok).toBe(true);
    expect(google.sent).toEqual([]);
    const card = prepared.confirmation!;
    const markup = renderIntegrationsPanel({ connections: await service.connections(), confirmation: card });
    expect(markup).toContain("recipient@example.test");
    expect(markup).toContain("Fixture subject");
    expect(markup).toContain("Fixture message body");
    expect(markup).toContain('data-action="confirm-send"');
    expect(await service.confirmSend(card.id)).toEqual({ ok: true, sent: true });
    expect(google.sent).toEqual([draft]);
    expect(await service.confirmSend(card.id)).toEqual({ ok: false, error: "confirmation_not_found" });
    expect(google.sent).toHaveLength(1);
  });

  test("cancel and disconnect discard pending confirmations without sending", async () => {
    const { google, service } = fixture();
    await service.connect("google", "fake-secret-token-123");
    const a = await service.prepareSend("google", { to: "a@example.test", subject: "A", body: "Body A" });
    expect(await service.cancelSend(a.confirmation!.id)).toBe(true);
    const b = await service.prepareSend("google", { to: "b@example.test", subject: "B", body: "Body B" });
    await service.disconnect("google");
    expect(await service.confirmSend(b.confirmation!.id)).toEqual({ ok: false, error: "confirmation_not_found" });
    expect(google.sent).toEqual([]);
  });
});
