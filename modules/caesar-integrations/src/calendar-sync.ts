import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export type CalendarFeedKind = "ics" | "caldav";

export interface CalendarFeedConfig {
  id: string;
  name: string;
  kind: CalendarFeedKind;
  url: string;
  enabled: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
  eventCount: number;
}

export interface SyncedCalendarEvent {
  id: string;
  feedId: string;
  feedName: string;
  title: string;
  startsAt: string;
  endsAt: string;
  location?: string;
  description?: string;
}

export interface CalendarFeedInput {
  id: string;
  name: string;
  kind: CalendarFeedKind;
  url: string;
}

export interface CalendarEventFilter {
  feedId?: string;
  from?: string;
  to?: string;
}

export interface CalendarSyncResult {
  ok: boolean;
  feedId: string;
  eventCount: number;
  error?: string;
  feed?: CalendarFeedConfig;
}

export interface CalendarSyncManagerOptions {
  filePath?: string;
  fetchFn?: typeof fetch;
  isHostAllowed?: (host: string) => boolean;
  clock?: () => Date;
  maxBytes?: number;
  timeoutMs?: number;
}

interface PersistedCalendarState {
  version: 1;
  feeds: CalendarFeedConfig[];
  events: SyncedCalendarEvent[];
}

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024; // 2 MiB
const DEFAULT_TIMEOUT_MS = 10_000; // 10 seconds
const VALID_KINDS = new Set<CalendarFeedKind>(["ics", "caldav"]);

function unescapeIcsText(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (ch === "\\" && i + 1 < value.length) {
      const next = value[i + 1]!;
      if (next === "n" || next === "N") {
        out += "\n";
        i++;
        continue;
      }
      if (next === "," || next === ";" || next === "\\") {
        out += next;
        i++;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function unescapeXmlEntities(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function resolveZonedDateTimeToIso(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  tzid?: string,
): string {
  const baseUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  if (!tzid) {
    return new Date(baseUtcMs).toISOString();
  }
  try {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: tzid,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });

    const partsToUtcMs = (ms: number): number => {
      const parts = formatter.formatToParts(new Date(ms));
      const map: Record<string, number> = {};
      for (const p of parts) {
        if (p.type !== "literal") map[p.type] = Number(p.value);
      }
      return Date.UTC(
        map.year ?? year,
        (map.month ?? month) - 1,
        map.day ?? day,
        map.hour ?? hour,
        map.minute ?? minute,
        map.second ?? second,
      );
    };

    // Two-pass fixed-point adjustment for DST transitions.
    let guess = baseUtcMs;
    for (let pass = 0; pass < 2; pass++) {
      const renderedAsUtc = partsToUtcMs(guess);
      const diff = renderedAsUtc - baseUtcMs;
      guess -= diff;
      if (diff === 0) break;
    }
    return new Date(guess).toISOString();
  } catch {
    return new Date(baseUtcMs).toISOString();
  }
}

function parseIcsDateTime(rawValue: string, params: Record<string, string>): string | null {
  const value = rawValue.trim();

  // All-day date: YYYYMMDD
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (dateOnly) {
    const [, y, m, d] = dateOnly;
    const ms = Date.UTC(Number(y), Number(m) - 1, Number(d), 0, 0, 0);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }

  // Date-time: YYYYMMDDTHHMMSS(Z)?
  const dateTime = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/i.exec(value);
  if (dateTime) {
    const [, y, m, d, hh, mm, ss, z] = dateTime;
    const year = Number(y);
    const month = Number(m);
    const day = Number(d);
    const hour = Number(hh);
    const minute = Number(mm);
    const second = Number(ss);
    if (z) {
      const ms = Date.UTC(year, month - 1, day, hour, minute, second);
      return Number.isNaN(ms) ? null : new Date(ms).toISOString();
    }
    const tzid = params.TZID?.replace(/^"|"$/g, "");
    return resolveZonedDateTimeToIso(year, month, day, hour, minute, second, tzid);
  }

  return null;
}

function parseContentLine(line: string): { name: string; params: Record<string, string>; value: string } | null {
  // Find first ':' outside double quotes.
  let inQuotes = false;
  let colonIdx = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ":" && !inQuotes) {
      colonIdx = i;
      break;
    }
  }
  if (colonIdx <= 0) return null;

  const header = line.slice(0, colonIdx);
  const value = line.slice(colonIdx + 1);

  // Split header on ';' outside double quotes.
  const segments: string[] = [];
  let current = "";
  inQuotes = false;
  for (let i = 0; i < header.length; i++) {
    const ch = header[i]!;
    if (ch === '"') inQuotes = !inQuotes;
    if (ch === ";" && !inQuotes) {
      segments.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  segments.push(current);

  const name = segments[0]!.trim().toUpperCase();
  const params: Record<string, string> = {};
  for (let i = 1; i < segments.length; i++) {
    const seg = segments[i]!;
    const eqIdx = seg.indexOf("=");
    if (eqIdx > 0) {
      const key = seg.slice(0, eqIdx).trim().toUpperCase();
      const val = seg.slice(eqIdx + 1).trim();
      params[key] = val;
    }
  }

  return { name, params, value };
}

function extractIcsPayloads(rawText: string): string[] {
  const trimmed = rawText.trim();
  if (trimmed.startsWith("<") && trimmed.toLowerCase().includes("calendar-data")) {
    const lower = trimmed.toLowerCase();
    const payloads: string[] = [];
    let pos = 0;
    while (pos < lower.length) {
      const openIdx = lower.indexOf("calendar-data", pos);
      if (openIdx === -1) break;
      const ltIdx = lower.lastIndexOf("<", openIdx);
      if (ltIdx === -1 || ltIdx < pos) {
        pos = openIdx + 13;
        continue;
      }
      if (trimmed[ltIdx + 1] === "/") {
        pos = openIdx + 13;
        continue;
      }
      const openEnd = lower.indexOf(">", openIdx + 13);
      if (openEnd === -1) break;
      const closeTagIdx = lower.indexOf("calendar-data>", openEnd + 1);
      if (closeTagIdx === -1) break;
      const closeLt = lower.lastIndexOf("</", closeTagIdx);
      if (closeLt === -1 || closeLt < openEnd) {
        pos = closeTagIdx + 14;
        continue;
      }
      payloads.push(unescapeXmlEntities(trimmed.slice(openEnd + 1, closeLt)));
      pos = closeTagIdx + 14;
    }
    if (payloads.length > 0) return payloads;
  }
  return [rawText];
}

/**
 * Parses RFC 5545 iCalendar (.ics) text (or CalDAV multistatus XML wrapping calendar-data)
 * into normalized SyncedCalendarEvent records.
 */
export function parseIcsEvents(icsText: string, feedId: string, feedName: string): SyncedCalendarEvent[] {
  if (typeof icsText !== "string" || !icsText.trim()) return [];

  const events: SyncedCalendarEvent[] = [];
  const payloads = extractIcsPayloads(icsText);

  for (const payload of payloads) {
    // RFC 5545 line unfolding: remove CRLF or LF followed by a single space or tab.
    const unfolded = payload.replace(/\r?\n[ \t]/g, "");
    const lines = unfolded.split(/\r?\n/);

    let inEvent = false;
    let nestedDepth = 0;
    let uid = "";
    let summary = "";
    let startsAt: string | null = null;
    let endsAt: string | null = null;
    let location = "";
    let description = "";

    const resetEvent = () => {
      uid = "";
      summary = "";
      startsAt = null;
      endsAt = null;
      location = "";
      description = "";
    };

    for (const rawLine of lines) {
      if (!rawLine) continue;
      const parsed = parseContentLine(rawLine);
      if (!parsed) continue;

      const { name, params, value } = parsed;

      if (name === "BEGIN") {
        const component = value.trim().toUpperCase();
        if (component === "VEVENT" && !inEvent) {
          inEvent = true;
          nestedDepth = 0;
          resetEvent();
        } else if (inEvent) {
          nestedDepth++;
        }
        continue;
      }

      if (name === "END") {
        const component = value.trim().toUpperCase();
        if (inEvent && nestedDepth > 0) {
          nestedDepth--;
        } else if (inEvent && component === "VEVENT") {
          if (startsAt) {
            const eventId = uid || `${feedId}:${events.length}:${startsAt}`;
            const event: SyncedCalendarEvent = {
              id: eventId,
              feedId,
              feedName,
              title: summary || "(Untitled)",
              startsAt,
              endsAt: endsAt ?? startsAt,
            };
            if (location) event.location = location;
            if (description) event.description = description;
            events.push(event);
          }
          inEvent = false;
          resetEvent();
        }
        continue;
      }

      // Ignore properties outside VEVENT or inside nested sub-components (e.g. VALARM).
      if (!inEvent || nestedDepth > 0) continue;

      switch (name) {
        case "UID":
          uid = unescapeIcsText(value).trim();
          break;
        case "SUMMARY":
          summary = unescapeIcsText(value).trim();
          break;
        case "DTSTART":
          startsAt = parseIcsDateTime(value, params);
          break;
        case "DTEND":
          endsAt = parseIcsDateTime(value, params);
          break;
        case "LOCATION":
          location = unescapeIcsText(value).trim();
          break;
        case "DESCRIPTION":
          description = unescapeIcsText(value).trim();
          break;
      }
    }
  }

  return events;
}

function validateFeedUrl(raw: string): { ok: true; url: URL } | { ok: false; error: string } {
  if (typeof raw !== "string" || !raw.trim()) {
    return { ok: false, error: "invalid_url" };
  }
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return { ok: false, error: "invalid_url" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "unsupported_protocol" };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, error: "embedded_credentials_not_allowed" };
  }
  if (!parsed.hostname) {
    return { ok: false, error: "invalid_url" };
  }
  return { ok: true, url: parsed };
}

async function readResponseTextWithLimit(response: Response, maxBytes: number): Promise<string> {
  const contentLengthHeader = response.headers?.get?.("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error("response_too_large");
    }
  }

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new Error("response_too_large");
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder("utf-8").decode(merged);
  }

  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > maxBytes) {
    throw new Error("response_too_large");
  }
  return new TextDecoder("utf-8").decode(buffer);
}

function isValidFeedRecord(value: unknown): value is CalendarFeedConfig {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    v.id.length > 0 &&
    typeof v.name === "string" &&
    (v.kind === "ics" || v.kind === "caldav") &&
    typeof v.url === "string" &&
    typeof v.enabled === "boolean" &&
    (v.lastSyncedAt === null || typeof v.lastSyncedAt === "string") &&
    (v.lastError === null || typeof v.lastError === "string") &&
    typeof v.eventCount === "number"
  );
}

function isValidEventRecord(value: unknown): value is SyncedCalendarEvent {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    typeof v.feedId === "string" &&
    typeof v.feedName === "string" &&
    typeof v.title === "string" &&
    typeof v.startsAt === "string" &&
    typeof v.endsAt === "string"
  );
}

export class CalendarSyncManager {
  private readonly filePath?: string;
  private readonly fetchFn: typeof fetch;
  private readonly isHostAllowed?: (host: string) => boolean;
  private readonly clock: () => Date;
  private readonly maxBytes: number;
  private readonly timeoutMs: number;

  private feeds = new Map<string, CalendarFeedConfig>();
  private eventsByFeed = new Map<string, SyncedCalendarEvent[]>();

  constructor(options: CalendarSyncManagerOptions = {}) {
    this.filePath = options.filePath;
    this.fetchFn = options.fetchFn ?? fetch;
    this.isHostAllowed = options.isHostAllowed;
    this.clock = options.clock ?? (() => new Date());
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async load(): Promise<{ recovered: boolean }> {
    this.feeds.clear();
    this.eventsByFeed.clear();

    if (!this.filePath) {
      return { recovered: false };
    }

    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        return { recovered: false };
      }
      throw error;
    }

    try {
      const parsed = JSON.parse(raw) as Partial<PersistedCalendarState>;
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.feeds) || !Array.isArray(parsed.events)) {
        await this.persist();
        return { recovered: true };
      }

      for (const feed of parsed.feeds) {
        if (isValidFeedRecord(feed)) {
          this.feeds.set(feed.id, { ...feed });
        }
      }

      for (const event of parsed.events) {
        if (isValidEventRecord(event) && this.feeds.has(event.feedId)) {
          const list = this.eventsByFeed.get(event.feedId) ?? [];
          list.push({ ...event });
          this.eventsByFeed.set(event.feedId, list);
        }
      }

      return { recovered: false };
    } catch {
      // Corrupt JSON recovery: reset to clean empty state and persist atomically.
      this.feeds.clear();
      this.eventsByFeed.clear();
      await this.persist();
      return { recovered: true };
    }
  }

  listFeeds(): CalendarFeedConfig[] {
    return [...this.feeds.values()].map((feed) => structuredClone(feed));
  }

  async addFeed(input: CalendarFeedInput): Promise<{ ok: true; feed: CalendarFeedConfig } | { ok: false; error: string }> {
    const id = typeof input?.id === "string" ? input.id.trim() : "";
    const name = typeof input?.name === "string" ? input.name.trim() : "";
    if (!id || !name) {
      return { ok: false, error: "invalid_feed" };
    }
    if (!VALID_KINDS.has(input.kind)) {
      return { ok: false, error: "invalid_feed_kind" };
    }
    if (this.feeds.has(id)) {
      return { ok: false, error: "duplicate_feed_id" };
    }

    const validated = validateFeedUrl(input.url);
    if (!validated.ok) {
      return { ok: false, error: validated.error };
    }

    const feed: CalendarFeedConfig = {
      id,
      name,
      kind: input.kind,
      url: validated.url.toString(),
      enabled: true,
      lastSyncedAt: null,
      lastError: null,
      eventCount: 0,
    };

    this.feeds.set(id, feed);
    await this.persist();
    return { ok: true, feed: structuredClone(feed) };
  }

  async removeFeed(id: string): Promise<boolean> {
    const existed = this.feeds.delete(id);
    if (!existed) return false;
    this.eventsByFeed.delete(id);
    await this.persist();
    return true;
  }

  async setEnabled(
    id: string,
    enabled: boolean,
  ): Promise<{ ok: true; feed: CalendarFeedConfig } | { ok: false; error: string }> {
    const feed = this.feeds.get(id);
    if (!feed) {
      return { ok: false, error: "feed_not_found" };
    }
    feed.enabled = Boolean(enabled);
    await this.persist();
    return { ok: true, feed: structuredClone(feed) };
  }

  async syncFeed(id: string): Promise<CalendarSyncResult> {
    const feed = this.feeds.get(id);
    if (!feed) {
      return { ok: false, feedId: id, eventCount: 0, error: "feed_not_found" };
    }

    const validated = validateFeedUrl(feed.url);
    if (!validated.ok) {
      feed.lastError = validated.error;
      await this.persist();
      return { ok: false, feedId: id, eventCount: feed.eventCount, error: validated.error, feed: structuredClone(feed) };
    }

    if (this.isHostAllowed && !this.isHostAllowed(validated.url.host)) {
      feed.lastError = "egress_denied";
      await this.persist();
      return { ok: false, feedId: id, eventCount: feed.eventCount, error: "egress_denied", feed: structuredClone(feed) };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetchFn(validated.url.toString(), {
        method: "GET",
        redirect: "error",
        signal: controller.signal,
        headers: {
          Accept: "text/calendar, application/xml;q=0.5, text/plain;q=0.5",
        },
      });

      if (!response.ok) {
        const errorCode = `http_${response.status}`;
        feed.lastError = errorCode;
        await this.persist();
        return { ok: false, feedId: id, eventCount: feed.eventCount, error: errorCode, feed: structuredClone(feed) };
      }

      const bodyText = await readResponseTextWithLimit(response, this.maxBytes);
      const events = parseIcsEvents(bodyText, feed.id, feed.name);

      this.eventsByFeed.set(feed.id, events);
      feed.lastSyncedAt = this.clock().toISOString();
      feed.lastError = null;
      feed.eventCount = events.length;
      await this.persist();

      return { ok: true, feedId: id, eventCount: events.length, feed: structuredClone(feed) };
    } catch (error) {
      let errorCode = "fetch_failed";
      if (error instanceof Error) {
        if (error.message === "response_too_large") {
          errorCode = "response_too_large";
        } else if (error.name === "AbortError" || controller.signal.aborted) {
          errorCode = "timeout";
        }
      }
      feed.lastError = errorCode;
      await this.persist();
      return { ok: false, feedId: id, eventCount: feed.eventCount, error: errorCode, feed: structuredClone(feed) };
    } finally {
      clearTimeout(timer);
    }
  }

  async syncAll(): Promise<CalendarSyncResult[]> {
    const results: CalendarSyncResult[] = [];
    for (const feed of this.feeds.values()) {
      if (!feed.enabled) continue;
      results.push(await this.syncFeed(feed.id));
    }
    return results;
  }

  listEvents(filter?: CalendarEventFilter): SyncedCalendarEvent[] {
    const feedId = filter?.feedId;
    const fromMs = filter?.from ? Date.parse(filter.from) : Number.NaN;
    const toMs = filter?.to ? Date.parse(filter.to) : Number.NaN;
    const hasFrom = !Number.isNaN(fromMs);
    const hasTo = !Number.isNaN(toMs);

    const out: SyncedCalendarEvent[] = [];
    const lists = feedId ? [this.eventsByFeed.get(feedId) ?? []] : [...this.eventsByFeed.values()];

    for (const list of lists) {
      for (const event of list) {
        if (hasFrom) {
          const endMs = Date.parse(event.endsAt);
          if (!Number.isNaN(endMs) && endMs < fromMs) continue;
        }
        if (hasTo) {
          const startMs = Date.parse(event.startsAt);
          if (!Number.isNaN(startMs) && startMs > toMs) continue;
        }
        out.push(structuredClone(event));
      }
    }

    out.sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id));
    return out;
  }

  private async persist(): Promise<void> {
    if (!this.filePath) return;

    const dir = dirname(this.filePath);
    await mkdir(dir, { recursive: true, mode: 0o700 });

    const payload: PersistedCalendarState = {
      version: 1,
      feeds: [...this.feeds.values()],
      events: [...this.eventsByFeed.values()].flat(),
    };

    const tmpPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmpPath, JSON.stringify(payload, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
      await chmod(tmpPath, 0o600);
      await rename(tmpPath, this.filePath);
    } catch (error) {
      await unlink(tmpPath).catch(() => {});
      throw error;
    }
  }
}
