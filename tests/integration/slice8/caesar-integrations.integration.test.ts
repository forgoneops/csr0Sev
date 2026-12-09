import { describe, expect, test } from "bun:test";
import {
  createCaesarIntegrations,
  type CalendarItem,
  type CredentialStore,
  type MailCalendarProvider,
  type MailItem,
  type OutboundDraft,
  type ProviderId,
} from "../../../modules/caesar-integrations/src/index.ts";

class MemoryCredentialStore implements CredentialStore {
  private readonly tokens = new Map<ProviderId, string>();
  readonly deleted: ProviderId[] = [];
  async get(id: ProviderId) { return this.tokens.get(id) ?? null; }
  async set(id: ProviderId, token: string) { this.tokens.set(id, token); }
  async delete(id: ProviderId) { this.tokens.delete(id); this.deleted.push(id); }
}

class FakeMailCalendarProvider implements MailCalendarProvider {
  readonly sends: OutboundDraft[] = [];
  reads = { mail: 0, calendar: 0 };
  async readMail(token: string): Promise<MailItem[]> {
    this.reads.mail++;
    return [{ id: "fake-mail-1", from: "sender@example.test", to: ["owner@example.test"], subject: "Quarterly fixture", preview: `hello ${token}`, receivedAt: "2026-12-07T08:00:00.000Z" }];
  }
  async readCalendar(token: string): Promise<CalendarItem[]> {
    this.reads.calendar++;
    return [{ id: "fake-event-1", title: `Planning ${token}`, startsAt: "2026-12-08T09:00:00.000Z", endsAt: "2026-12-08T09:30:00.000Z" }];
  }
  async sendMail(token: string, draft: OutboundDraft) {
    if (token !== "integration-fake-token-456") throw new Error("wrong fake token");
    this.sends.push(structuredClone(draft));
  }
}

describe("caesar integrations host integration", () => {
  test("fake providers support read, redaction, deletion, and explicit send confirmation only", async () => {
    const credentials = new MemoryCredentialStore();
    const fake = new FakeMailCalendarProvider();
    let id = 0;
    const service = createCaesarIntegrations({
      credentials,
      providers: { google: fake, microsoft: fake },
      createId: () => `confirm-${++id}`,
      now: () => new Date("2026-12-07T12:00:00.000Z"),
    });

    expect(await service.connect("microsoft", "integration-fake-token-456")).toMatchObject({ ok: true });
    const mail = await service.readMail("microsoft");
    const calendar = await service.readCalendar("microsoft");
    expect(mail).toMatchObject({ ok: true, messages: [{ subject: "Quarterly fixture", preview: "hello [redacted]" }] });
    expect(calendar).toMatchObject({ ok: true, events: [{ title: "Planning [redacted]" }] });
    expect(JSON.stringify({ mail, calendar, connections: await service.connections() })).not.toContain("integration-fake-token-456");
    expect(fake.reads).toEqual({ mail: 1, calendar: 1 });

    const draft = { to: "recipient@example.test", subject: "Meeting notes", body: "Please review the fixture notes." };
    const prepared = await service.prepareSend("microsoft", draft);
    expect(prepared.ok).toBe(true);
    expect(fake.sends).toEqual([]);
    expect(service.pendingConfirmations()).toMatchObject([{ to: draft.to, subject: draft.subject, body: draft.body }]);
    expect(await service.confirmSend(prepared.confirmation!.id)).toEqual({ ok: true, sent: true });
    expect(fake.sends).toEqual([draft]);
    expect(await service.confirmSend(prepared.confirmation!.id)).toMatchObject({ ok: false, error: "confirmation_not_found" });
    expect(fake.sends).toHaveLength(1);

    await service.disconnect("microsoft");
    expect(credentials.deleted).toEqual(["microsoft"]);
    expect(await service.connections()).toMatchObject([{ provider: "google", connected: false }, { provider: "microsoft", connected: false }]);
    expect(await service.readMail("microsoft")).toEqual({ ok: false, error: "not_connected" });
  });
});
