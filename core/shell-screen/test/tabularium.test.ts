import { describe, expect, test } from "bun:test";
import {
  createTabulariumState, renderGrants, renderInbox, renderMap, renderNeeds, renderProposals, safe,
  type BrainProposal,
} from "../src/tabularium.ts";

const now = Date.parse("2026-12-07T10:00:00.000Z");
const proposal = (over: Partial<BrainProposal> = {}): BrainProposal => ({
  id: "p1", agent: "hermes", note: "notes/a.md", baseHash: "a".repeat(64), title: "A",
  diff: "-old\n+new", content: "new\n", createdAt: "2026-12-07T09:00:00.000Z", status: "pending", ...over,
});

describe("Tabularium rendering", () => {
  test("proposals show a diff, escape HTML and mark a stale conflict", () => {
    const html = renderProposals([proposal({ title: "<script>x</script>" }), proposal({ id: "p2", status: "conflict" })], "en", now);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("+new");
    expect(html).toContain("tab-stale");
    expect(html).toContain('data-accept="p1"');
  });

  test("empty lists explain themselves in both languages", () => {
    expect(renderProposals([], "en")).toContain("Nothing is waiting");
    expect(renderProposals([], "pl")).toContain("Nic nie czeka");
    expect(renderGrants([], "en")).toContain("No agent may edit");
    expect(renderInbox([], "pl")).toContain("Skrzynka jest pusta");
  });

  test("grants hide expired entries and offers revoke", () => {
    const html = renderGrants([
      { id: "g1", agent: "hermes", note: "notes/a.md", expiresAt: "2026-12-07T10:30:00.000Z" },
      { id: "g2", agent: "codex", note: "notes/b.md", expiresAt: "2026-12-07T09:00:00.000Z", expired: true },
    ], "en", now);
    expect(html).toContain("hermes");
    expect(html).not.toContain("codex");
    expect(html).toContain('data-revoke="g1"');
  });

  test("the map draws edges only from real links and needs-you counts pending", () => {
    const state = { ...createTabulariumState(), proposals: [proposal(), proposal({ id: "p2", status: "conflict" })], grants: [], inbox: [] };
    expect(renderNeeds(state, "en")).toContain("conflict");
    const map = renderMap({ nodes: [{ id: "notes/a.md", title: "A" }, { id: "notes/b.md", title: "B" }], edges: [{ from: "notes/a.md", to: "notes/b.md" }] }, "en");
    expect(map).toContain("A");
    expect(map).toContain("→");
    expect(renderMap({ nodes: [{ id: "notes/a.md", title: "A" }], edges: [] }, "pl")).toContain("Brak prawdziwych");
    expect(safe('"x"')).toBe("&quot;x&quot;");
  });
});
