---
name: caesar-vault-formats
description: "Use before writing or changing any note in the CAESAR Brain vault, or an Obsidian-compatible file: how notes, links, properties, embeds and callouts should look, plus Obsidian interchange guidance for .base and .canvas files. Rules adapted from kepano/obsidian-skills (MIT)."
---

# Vault formats

The vault is plain Markdown files. CAESAR Brain resolves `[[wikilinks]]` (exact path, with `.md`, or a unique basename) and builds its memory map from them. The rest of this page (properties, embeds, callouts, `.base`, `.canvas`) is Obsidian interchange guidance, so the files also open cleanly in Obsidian; Brain does not render them. Source: `kepano/obsidian-skills` (MIT), adapted. Never edit an owner's note without consent (see the brain skill); these rules are for the notes you may write.

## Note
1. **Properties first** (YAML front matter): `title`, `tags` (list), `aliases` (list), `date` as `YYYY-MM-DD`. Keep the vault's own lines untouched: the vault writes them, not you.
2. **One `# Title`** as the first heading after the properties. Titles are how people and links find the note.
3. **Links:** `[[Note]]`, `[[Note|text]]`, `[[Note#Heading]]`, `[[Note#^block-id]]` for notes in the vault; `[text](https://…)` only for the web. A link points at a note that exists; propose the note first when it does not.
4. **Embeds:** `![[Note]]`, `![[Note#Heading]]`, `![[image.png|300]]`, `![[file.pdf#page=3]]`.
5. **Callouts:** `> [!note]`, `> [!warning] Title`, foldable with `-` or `+` (`> [!faq]- Title`). Types: note, tip, warning, info, example, quote, bug, danger, success, failure, question, abstract, todo.
6. **Tags:** `#tag`, `#nested/tag` (letters, digits not first, `_ - /`). Prefer the `tags` property.
7. **Comments** `%%hidden%%`, highlights `==text==`, block id `^id` after a paragraph.
8. Facts the crew remembers go in `facts/`, one short topic per note; sessions and imports stay under `imported/` or `raw/` and are read as they are.

## `.base` (database view of notes, Obsidian only)
Valid YAML, extension `.base`: `filters` (single string or one of `and` / `or` / `not`), `formulas`, `properties` (display names), `summaries`, `views` (`table`, `cards`, `list`, `map`) each with `order`. Operators `== != > < >= <= && || !`; helpers like `file.hasTag("x")`, `file.inFolder("Y")`, `file.hasLink("Z")`. Quote strings that hold YAML characters. Check every referenced property and formula exists.

## `.canvas` (JSON Canvas 1.0, Obsidian only)
`{"nodes": [], "edges": []}`. Node: `id` (16 hex chars, unique across nodes and edges), `type` (`text`, `file`, `link`, `group`), `x`, `y`, `width`, `height`, optional `color` ("1" to "6" or hex); `text` nodes hold Markdown, `file` nodes a vault path (+ optional `#subpath`), `link` nodes a `url`. Edge: `id`, `fromNode`, `toNode`, optional `fromSide`/`toSide` (top, right, bottom, left) and `label`. Leave 50 to 100 px between nodes. Line breaks in JSON are `\n`, never a literal backslash-n. After any edit check that ids are unique and every `fromNode`/`toNode` exists.

## Checks before you finish
- Front matter parses; the title heading exists; every `[[link]]` resolves (`brain_links` omits unresolved targets and the Curator does not scan for broken links, so check each target from the source note against readable vault notes).
- No secret, key or token in the text (the vault refuses them).
- A change to an existing note you do not own is a pending proposal (`brain_propose`), not an applied write. Never report the target or queue as updated until the operator accepts the proposal and a readback of that target shows the change. When reporting a proposal, give the note path and the proposal id, say the owner reviews it in the Brain proposal controls in Tabularium, and check status with `brain_proposals`; do not invent a link when the tool returns none.

## Brain MCP write behavior
- Before writing, check the active Brain destination: the MCP uses `CAESAR_BRAIN_ROOT` (default `$XDG_DATA_HOME/caesar/brain`). If the task forbids changes outside the local machine, confirm that root is local; never print secret values. If it is not what the task allows, stop and report the blocker; never edit vault files directly to bypass Brain.
- `brain_write` is the only vault writer. It signs the note and accepts only Markdown content at a path you are allowed to write (`agents/<name>/`, `Inbox/`, `Daily/`, or a granted note). It may change front matter you supply. Always read the note back after writing; if a property did not survive, do not bypass Brain. Keep the H1 and links, record the limitation, and use `brain_propose` (full new version) for owner notes.
- Verify a proposal through the same Brain instance that created it: `brain_proposals`, or `/api/brain/proposals` on the matching CAESAR instance. A different instance may hold a different vault; an empty result there proves nothing. If you cannot read back the proposal or the target, report visibility as unverified and leave the note unchanged.

Idea parked: export the Map as a `.canvas` file so the owner can open it in Obsidian.
