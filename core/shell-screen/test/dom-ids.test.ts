import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const screen = resolve(import.meta.dir, "..");
const html = await readFile(resolve(screen, "index.html"), "utf8");
const client = await readFile(resolve(screen, "src/client.ts"), "utf8");

const idsIn = (source: string, pattern: RegExp): Set<string> =>
  new Set(Array.from(source.matchAll(pattern), match => match[1]).filter((id): id is string => Boolean(id)));

describe("screen DOM contract", () => {
  test("every client-required id exists in HTML or is created by the client", () => {
    const htmlIds = idsIn(html, /\bid=["']([^"']+)["']/g);
    const clientCreatedIds = idsIn(client, /\bid=["']([^"']+)["']/g);
    const requiredIds = new Set([
      ...idsIn(client, /byId\(["']([^"']+)["']\)/g),
      ...idsIn(client, /["'`]#([A-Za-z][\w-]*)/g),
    ]);
    const unavailable = [...requiredIds].filter(id => !htmlIds.has(id) && !clientCreatedIds.has(id));
    expect(unavailable).toEqual([]);
  });

  test("typed required lookup throws when an element is absent", () => {
    expect(client).toContain("if (!element) throw new Error(`Required screen element #${id} is missing`)");
  });
});
