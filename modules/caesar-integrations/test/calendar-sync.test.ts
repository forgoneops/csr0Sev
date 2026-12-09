import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { CalendarSyncManager, parseIcsEvents } from "../src/index.ts";

let tempDir = "";
afterEach(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
    tempDir = "";
  }
});

describe("parseIcsEvents (RFC 5545)", () => {
  test("unfolds CRLF/LF continuation lines, parses UTC, TZID, all-day dates, and unescapes text", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//CAESAR//Test Calendar//EN",
      "BEGIN:VEVENT",
      "UID:evt-utc-1@example.test",
      "SUMMARY:Quarterly Review\\, Phase 1\\; ",
      " Team Sync",
      "DTSTART:20261208T140000Z",
      "DTEND:20261208T153000Z",
      "LOCATION:Room 4B\\, North Wing",
      "DESCRIPTION:Agenda:\\n1. Roadmap\\n2. Risks\\\\Mitigations",
      "\t\\n3. Q&A",
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      "SUMMARY:Alarm summary must not overwrite event summary",
      "DESCRIPTION:Alarm description must not overwrite event description",
      "END:VALARM",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:evt-tzid-2@example.test",
      "SUMMARY:New York Standup",
      "DTSTART;TZID=America/New_York:20261209T090000",
      "DTEND;TZID=America/New_York:20261209T093000",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:evt-allday-3@example.test",
      "SUMMARY:Company Offsite",
      "DTSTART;VALUE=DATE:20261215",
      "DTEND;VALUE=DATE:20261216",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const events = parseIcsEvents(ics, "work", "Work Calendar");
    expect(events).toHaveLength(3);

    expect(events[0]).toEqual({
      id: "evt-utc-1@example.test",
      feedId: "work",
      feedName: "Work Calendar",
      title: "Quarterly Review, Phase 1; Team Sync",
      startsAt: "2026-12-08T14:00:00.000Z",
      endsAt: "2026-12-08T15:30:00.000Z",
      location: "Room 4B, North Wing",
      description: "Agenda:\n1. Roadmap\n2. Risks\\Mitigations\n3. Q&A",
    });

    // America/New_York in December is EST (UTC-5): 09:00 EST -> 14:00Z
    expect(events[1]).toEqual({
      id: "evt-tzid-2@example.test",
      feedId: "work",
      feedName: "Work Calendar",
      title: "New York Standup",
      startsAt: "2026-12-09T14:00:00.000Z",
      endsAt: "2026-12-09T14:30:00.000Z",
    });

    expect(events[2]).toEqual({
      id: "evt-allday-3@example.test",
      feedId: "work",
      feedName: "Work Calendar",
      title: "Company Offsite",
      startsAt: "2026-12-15T00:00:00.000Z",
      endsAt: "2026-12-16T00:00:00.000Z",
    });
  });

  test("extracts VEVENTs from CalDAV multistatus XML calendar-data blocks", () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:propstat>
      <d:prop>
        <c:calendar-data>BEGIN:VCALENDAR
BEGIN:VEVENT
UID:caldav-1
SUMMARY:Design &amp; Architecture
DTSTART:20261210T100000Z
DTEND:20261210T110000Z
END:VEVENT
END:VCALENDAR</c:calendar-data>
      </d:prop>
    </d:propstat>
  </d:response>
</d:multistatus>`;

    const events = parseIcsEvents(xml, "dav", "CalDAV Feed");
    expect(events).toEqual([
      {
        id: "caldav-1",
        feedId: "dav",
        feedName: "CalDAV Feed",
        title: "Design & Architecture",
        startsAt: "2026-12-10T10:00:00.000Z",
        endsAt: "2026-12-10T11:00:00.000Z",
      },
    ]);
  });
});

describe("CalendarSyncManager", () => {
  test("syncs multiple feeds with injected fetchFn, passes redirect: 'error', and respects enabled state", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const responses: Record<string, string> = {
      "https://cal.example.test/work.ics": [
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT",
        "UID:w-1",
        "SUMMARY:Work Sprint",
        "DTSTART:20261208T090000Z",
        "DTEND:20261208T100000Z",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n"),
      "https://dav.example.test/personal/": [
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT",
        "UID:p-1",
        "SUMMARY:Dentist",
        "DTSTART:20261212T160000Z",
        "DTEND:20261212T170000Z",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n"),
    };

    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ url, init });
      const body = responses[url];
      if (!body) return new Response("Not Found", { status: 404 });
      return new Response(body, { status: 200, headers: { "content-type": "text/calendar" } });
    }) as typeof fetch;

    const manager = new CalendarSyncManager({
      fetchFn,
      clock: () => new Date("2026-12-08T12:00:00.000Z"),
    });

    const add1 = await manager.addFeed({
      id: "work",
      name: "Work",
      kind: "ics",
      url: "https://cal.example.test/work.ics",
    });
    const add2 = await manager.addFeed({
      id: "personal",
      name: "Personal",
      kind: "caldav",
      url: "https://dav.example.test/personal/",
    });
    expect(add1.ok).toBe(true);
    expect(add2.ok).toBe(true);

    const results = await manager.syncAll();
    expect(results).toHaveLength(2);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.init?.redirect).toBe("error");
    }

    expect(manager.listEvents()).toHaveLength(2);
    expect(manager.listFeeds().map((f) => ({ id: f.id, eventCount: f.eventCount, lastSyncedAt: f.lastSyncedAt }))).toEqual([
      { id: "work", eventCount: 1, lastSyncedAt: "2026-12-08T12:00:00.000Z" },
      { id: "personal", eventCount: 1, lastSyncedAt: "2026-12-08T12:00:00.000Z" },
    ]);

    // Disabling a feed skips it in syncAll()
    const disabled = await manager.setEnabled("personal", false);
    expect(disabled.ok).toBe(true);
    const secondRun = await manager.syncAll();
    expect(secondRun).toHaveLength(1);
    expect(secondRun[0]?.feedId).toBe("work");

    // Removing a feed deletes its cached events
    expect(await manager.removeFeed("personal")).toBe(true);
    expect(manager.listFeeds()).toHaveLength(1);
    expect(manager.listEvents()).toHaveLength(1);
  });

  test("blocks disallowed hosts with egress_denied without calling fetchFn", async () => {
    let fetchCalls = 0;
    const fetchFn = (async () => {
      fetchCalls++;
      return new Response("", { status: 200 });
    }) as typeof fetch;

    const manager = new CalendarSyncManager({
      fetchFn,
      isHostAllowed: (host) => host === "allowed.example.test",
    });

    await manager.addFeed({
      id: "blocked",
      name: "Blocked Feed",
      kind: "ics",
      url: "https://blocked.example.test/calendar.ics",
    });

    const result = await manager.syncFeed("blocked");
    expect(result.ok).toBe(false);
    expect(result.error).toBe("egress_denied");
    expect(fetchCalls).toBe(0);
    expect(manager.listFeeds()[0]?.lastError).toBe("egress_denied");
  });

  test("rejects file:// URLs, embedded credentials, and invalid URLs", async () => {
    const manager = new CalendarSyncManager();

    const fileRes = await manager.addFeed({
      id: "local-file",
      name: "Local",
      kind: "ics",
      url: "file:///etc/passwd",
    });
    expect(fileRes).toEqual({ ok: false, error: "unsupported_protocol" });

    const credsRes = await manager.addFeed({
      id: "creds",
      name: "With Creds",
      kind: "caldav",
      url: "https://alice:secret@cal.example.test/feed.ics",
    });
    expect(credsRes).toEqual({ ok: false, error: "embedded_credentials_not_allowed" });

    const userOnlyRes = await manager.addFeed({
      id: "user-only",
      name: "With User",
      kind: "ics",
      url: "https://alice@cal.example.test/feed.ics",
    });
    expect(userOnlyRes).toEqual({ ok: false, error: "embedded_credentials_not_allowed" });

    const invalidRes = await manager.addFeed({
      id: "bad",
      name: "Invalid",
      kind: "ics",
      url: "not a valid url",
    });
    expect(invalidRes).toEqual({ ok: false, error: "invalid_url" });

    expect(manager.listFeeds()).toEqual([]);
  });

  test("enforces maxBytes and timeoutMs limits", async () => {
    const oversizedFetch = (async () => {
      return new Response("X".repeat(1024), { status: 200 });
    }) as typeof fetch;

    const sizeMgr = new CalendarSyncManager({ fetchFn: oversizedFetch, maxBytes: 128 });
    await sizeMgr.addFeed({ id: "big", name: "Big", kind: "ics", url: "https://cal.example.test/big.ics" });
    const sizeRes = await sizeMgr.syncFeed("big");
    expect(sizeRes.ok).toBe(false);
    expect(sizeRes.error).toBe("response_too_large");

    const slowFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
    }) as typeof fetch;

    const timeoutMgr = new CalendarSyncManager({ fetchFn: slowFetch, timeoutMs: 25 });
    await timeoutMgr.addFeed({ id: "slow", name: "Slow", kind: "ics", url: "https://cal.example.test/slow.ics" });
    const timeoutRes = await timeoutMgr.syncFeed("slow");
    expect(timeoutRes.ok).toBe(false);
    expect(timeoutRes.error).toBe("timeout");
  });

  test("persists atomically with 0o600 permissions, reloads cleanly, filters by date range, and recovers from corrupt JSON", async () => {
    tempDir = await mkdtemp(resolve(tmpdir(), "caesar-calendar-sync-"));
    const filePath = resolve(tempDir, "calendar-sync.json");

    const icsBody = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:e-early",
      "SUMMARY:Early December",
      "DTSTART:20261202T100000Z",
      "DTEND:20261202T110000Z",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:e-mid",
      "SUMMARY:Mid December",
      "DTSTART:20261210T100000Z",
      "DTEND:20261210T120000Z",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:e-late",
      "SUMMARY:Late December",
      "DTSTART:20261228T100000Z",
      "DTEND:20261228T110000Z",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const fetchFn = (async () => new Response(icsBody, { status: 200 })) as typeof fetch;

    const mgr1 = new CalendarSyncManager({
      filePath,
      fetchFn,
      clock: () => new Date("2026-12-08T08:00:00.000Z"),
    });
    await mgr1.load();
    await mgr1.addFeed({
      id: "main",
      name: "Main Calendar",
      kind: "ics",
      url: "https://cal.example.test/main.ics",
    });
    const synced = await mgr1.syncFeed("main");
    expect(synced.ok).toBe(true);
    expect(synced.eventCount).toBe(3);

    // Verify 0o600 file permissions
    const info = await stat(filePath);
    expect(info.mode & 0o777).toBe(0o600);

    // Reload in a fresh manager instance
    const mgr2 = new CalendarSyncManager({ filePath, fetchFn });
    const loaded = await mgr2.load();
    expect(loaded.recovered).toBe(false);
    expect(mgr2.listFeeds()).toHaveLength(1);
    expect(mgr2.listEvents()).toHaveLength(3);

    // Date-range + feedId filtering
    const midOnly = mgr2.listEvents({
      feedId: "main",
      from: "2026-12-05T00:00:00.000Z",
      to: "2026-12-20T00:00:00.000Z",
    });
    expect(midOnly.map((e) => e.id)).toEqual(["e-mid"]);

    const otherFeed = mgr2.listEvents({ feedId: "nonexistent" });
    expect(otherFeed).toEqual([]);

    // Corrupt JSON recovery
    await writeFile(filePath, "{corrupt json!!!", "utf8");
    const mgr3 = new CalendarSyncManager({ filePath, fetchFn });
    const recovered = await mgr3.load();
    expect(recovered.recovered).toBe(true);
    expect(mgr3.listFeeds()).toEqual([]);
    expect(mgr3.listEvents()).toEqual([]);
  });
});
