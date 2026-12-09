import { randomUUID } from "node:crypto";

export type ProviderId = "google" | "microsoft";

export interface MailItem {
  id: string;
  from: string;
  to: string[];
  subject: string;
  preview: string;
  receivedAt: string;
}

export interface CalendarItem {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  location?: string;
}

export interface OutboundDraft {
  to: string;
  subject: string;
  body: string;
}

/** Host supplies an OS-backed secret adapter. This module never persists credentials itself. */
export interface CredentialStore {
  get(provider: ProviderId): Promise<string | null>;
  set(provider: ProviderId, token: string): Promise<void>;
  delete(provider: ProviderId): Promise<void>;
}

/** Provider calls are injected by the host; tests use local fakes and this module makes no requests. */
export interface MailCalendarProvider {
  readMail(token: string): Promise<MailItem[]>;
  readCalendar(token: string): Promise<CalendarItem[]>;
  sendMail(token: string, draft: OutboundDraft): Promise<void>;
}

export interface ConfirmationCard extends OutboundDraft {
  id: string;
  provider: ProviderId;
  createdAt: string;
}

export interface ConnectionView {
  provider: ProviderId;
  connected: boolean;
}

const PROVIDERS: readonly ProviderId[] = ["google", "microsoft"];
const safeError = (error: unknown) => (error instanceof Error && error.message === "not_connected" ? "not_connected" : "provider_unavailable");
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function scrub(value: unknown, secret: string): unknown {
  if (typeof value === "string") return secret ? value.split(secret).join("[redacted]") : value;
  if (Array.isArray(value)) return value.map((v) => scrub(v, secret));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      if (/^(access[_-]?token|refresh[_-]?token|token|authorization)$/i.test(key)) out[key] = "[redacted]";
      else out[key] = scrub(val, secret);
    }
    return out;
  }
  return value;
}

export function createCaesarIntegrations(options: {
  credentials: CredentialStore;
  providers: Record<ProviderId, MailCalendarProvider>;
  now?: () => Date;
  createId?: () => string;
}) {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? randomUUID;
  const pending = new Map<string, ConfirmationCard>();

  async function requireToken(provider: ProviderId): Promise<string> {
    const token = await options.credentials.get(provider);
    if (!token) throw new Error("not_connected");
    return token;
  }

  return {
    async connect(provider: ProviderId, token: string): Promise<{ ok: boolean; error?: string; connection?: ConnectionView }> {
      if (!PROVIDERS.includes(provider) || typeof token !== "string" || token.trim().length < 8) {
        return { ok: false, error: "invalid_connection" };
      }
      await options.credentials.set(provider, token);
      return { ok: true, connection: { provider, connected: true } };
    },

    async connections(): Promise<ConnectionView[]> {
      const entries = await Promise.all(PROVIDERS.map(async (provider) => ({
        provider,
        connected: Boolean(await options.credentials.get(provider)),
      })));
      return entries;
    },

    async readMail(provider: ProviderId): Promise<{ ok: boolean; error?: string; messages?: MailItem[] }> {
      let token = "";
      try {
        token = await requireToken(provider);
        const messages = await options.providers[provider].readMail(token);
        return { ok: true, messages: scrub(messages, token) as MailItem[] };
      } catch (error) {
        return { ok: false, error: safeError(error) };
      }
    },

    async readCalendar(provider: ProviderId): Promise<{ ok: boolean; error?: string; events?: CalendarItem[] }> {
      let token = "";
      try {
        token = await requireToken(provider);
        const events = await options.providers[provider].readCalendar(token);
        return { ok: true, events: scrub(events, token) as CalendarItem[] };
      } catch (error) {
        return { ok: false, error: safeError(error) };
      }
    },

    async prepareSend(provider: ProviderId, draft: OutboundDraft): Promise<{ ok: boolean; error?: string; confirmation?: ConfirmationCard }> {
      try {
        await requireToken(provider);
      } catch (error) {
        return { ok: false, error: safeError(error) };
      }
      if (!draft || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.to) || !draft.subject.trim() || !draft.body.trim() || draft.body.length > 20_000) {
        return { ok: false, error: "invalid_draft" };
      }
      const confirmation: ConfirmationCard = {
        id: createId(), provider, to: draft.to.trim(), subject: draft.subject.trim(), body: draft.body,
        createdAt: now().toISOString(),
      };
      pending.set(confirmation.id, confirmation);
      return { ok: true, confirmation: structuredClone(confirmation) };
    },

    pendingConfirmations(): ConfirmationCard[] {
      return [...pending.values()].map((item) => structuredClone(item));
    },

    async cancelSend(id: string): Promise<boolean> {
      return pending.delete(id);
    },

    /** Host must call only after its authenticated owner-confirmation action. The card is one-use. */
    async confirmSend(id: string): Promise<{ ok: boolean; error?: string; sent?: true }> {
      const confirmation = pending.get(id);
      if (!confirmation) return { ok: false, error: "confirmation_not_found" };
      pending.delete(id);
      try {
        const token = await requireToken(confirmation.provider);
        await options.providers[confirmation.provider].sendMail(token, {
          to: confirmation.to, subject: confirmation.subject, body: confirmation.body,
        });
        return { ok: true, sent: true };
      } catch {
        return { ok: false, error: "provider_unavailable" };
      }
    },

    async disconnect(provider: ProviderId): Promise<{ ok: true }> {
      await options.credentials.delete(provider);
      for (const [id, item] of pending) if (item.provider === provider) pending.delete(id);
      return { ok: true };
    },
  };
}

export function renderIntegrationsPanel(view: {
  connections: ConnectionView[];
  messages?: MailItem[];
  events?: CalendarItem[];
  confirmation?: ConfirmationCard | null;
  status?: string;
}): string {
  const connections = view.connections.map((c) => `<li data-provider="${c.provider}">${c.provider}: ${c.connected ? "Connected" : "Disconnected"}</li>`).join("");
  const mail = (view.messages ?? []).map((m) => `<li><strong>${escapeHtml(m.subject)}</strong> · ${escapeHtml(m.from)} · ${escapeHtml(m.preview)}</li>`).join("");
  const calendar = (view.events ?? []).map((e) => `<li><strong>${escapeHtml(e.title)}</strong> · ${escapeHtml(e.startsAt)}</li>`).join("");
  const c = view.confirmation;
  const confirmation = c
    ? `<section role="alertdialog" aria-label="Confirm email"><h3>Review message before sending</h3><p>To: <span data-confirm-recipient>${escapeHtml(c.to)}</span></p><p>Subject: <span data-confirm-subject>${escapeHtml(c.subject)}</span></p><p data-confirm-body>${escapeHtml(c.body)}</p><button type="button" data-action="confirm-send" data-confirmation-id="${escapeHtml(c.id)}">Confirm send</button><button type="button" data-action="cancel-send" data-confirmation-id="${escapeHtml(c.id)}">Cancel</button></section>`
    : "";
  return `<section class="caesar-integrations" aria-labelledby="caesar-integrations-title"><h2 id="caesar-integrations-title">Mail and calendar</h2><ul aria-label="Connections">${connections}</ul><button type="button" data-action="read-mail">Read mail</button><button type="button" data-action="read-calendar">Read calendar</button><ul aria-label="Mail">${mail}</ul><ul aria-label="Calendar">${calendar}</ul><form data-action="prepare-send"><label>Recipient <input name="to" type="email" required></label><label>Subject <input name="subject" required></label><label>Message <textarea name="body" required></textarea></label><button type="submit">Review before sending</button></form>${confirmation}<output aria-live="polite">${escapeHtml(view.status ?? "")}</output></section>`;
}

export const CONTRACT = {
  module: "caesar-integrations",
  actions: ["ping", "contract"],
  integration: "The host injects provider adapters and an OS-backed CredentialStore. Read operations never return credentials. A send requires a separately rendered, one-use confirmation card and an authenticated host owner action.",
} as const;

export function smoke(): boolean {
  return CONTRACT.module === "caesar-integrations" && PROVIDERS.length === 2;
}

export function handle(action: string): unknown {
  if (action === "ping") return { module: CONTRACT.module, ok: true };
  if (action === "contract") return CONTRACT;
  return { ok: false, error: "unknown_action", action };
}

export {
  CalendarSyncManager,
  parseIcsEvents,
  type CalendarEventFilter,
  type CalendarFeedConfig,
  type CalendarFeedInput,
  type CalendarFeedKind,
  type CalendarSyncManagerOptions,
  type CalendarSyncResult,
  type SyncedCalendarEvent,
} from "./calendar-sync.ts";
