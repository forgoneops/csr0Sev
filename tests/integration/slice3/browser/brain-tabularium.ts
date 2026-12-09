import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

type PageHandle = {
  ev: <T = unknown>(code: string) => Promise<T>;
  tap: (selector: string, text?: string) => Promise<void>;
  shot: (name: string) => Promise<void>;
  go: () => Promise<void>;
  log: string[];
  sleep: (ms: number) => Promise<void>;
};

let fakeNow = Date.now();

export async function setup({ stateFile }: { stateFile: string }) {
  fakeNow = Date.now();
  const peerRoot = `${stateFile}.peer`;
  await mkdir(join(peerRoot, "notes"), { recursive: true });
  await writeFile(join(peerRoot, "notes/shared.md"), "# Shared memory\n\nPeer's offline edit.\n");
  return {
    serverOptions: {
      brainDir: `${stateFile}.brain`,
      clock: () => new Date(fakeNow),
    },
    api: { peerRoot },
  };
}

export default async function ({ page, url, server, api }: {
  page: (width: number, height: number, touch?: boolean) => Promise<PageHandle>;
  url: string;
  server: { brain: { root: string; write(path: string, content: string): Promise<unknown> } };
  api: { peerRoot: string };
}) {
  const viewports = ([[1440, 900, false], [390, 844, true]] as const).filter(
    ([width]) => !process.env.SIZE || String(width) === process.env.SIZE,
  );
  if (!viewports.length) throw new Error(`Unsupported SIZE=${process.env.SIZE}`);

  for (const [width, height, touch] of viewports) {
    await server.brain.write("notes/owner.md", "# Owner note\n\nOwner's saved text.\n");
    await server.brain.write("notes/shared.md", "# Shared memory\n\nLocal device's offline edit.\n");

    const access = await fetch(`${url}api/brain/access`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agents: [{ name: "hermes", read: ["notes/**"], write: [] }] }),
    });
    if (!access.ok) throw new Error(`fixture access policy failed (${access.status})`);
    const proposal = await fetch(`${url}api/brain/proposals`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-caesar-agent": "hermes" },
      body: JSON.stringify({ path: "notes/owner.md", content: "# Owner note\n\nAgent proposal text.\n" }),
    });
    if (proposal.status !== 201) throw new Error(`fixture proposal failed (${proposal.status})`);
    const settings = await fetch(`${url}api/brain/sync/settings`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "source", device: `browser-${width}`, peerRoot: api.peerRoot }),
    });
    if (!settings.ok) throw new Error(`fixture sync setup failed (${settings.status})`);

    const p = await page(width, height, touch);
    await p.go();
    await p.tap("#navBrain");
    await p.sleep(250);

    const rendered = await p.ev<{
      visible: boolean;
      proposal: boolean;
      diff: boolean;
      accept: boolean;
      reject: boolean;
      grantForm: boolean;
      syncControl: boolean;
    }>(`(() => {
      const card = document.querySelector('#tabProposals [data-proposal]');
      const diff = card?.querySelector('.tab-diff')?.textContent || '';
      return {
        visible: !document.querySelector('#brainView').classList.contains('hidden'),
        proposal: !!card && card.textContent.includes('notes/owner.md'),
        diff: diff.includes('+Agent proposal text.') && diff.includes("-Owner's saved text."),
        accept: !!card?.querySelector('[data-accept]'),
        reject: !!card?.querySelector('[data-reject]'),
        grantForm: !!document.querySelector('#tabGrantForm'),
        syncControl: !!document.querySelector('#tabRunSync'),
      };
    })()`);
    if (Object.values(rendered).some(value => !value)) throw new Error(`${width}px Brain view missing contract UI: ${JSON.stringify(rendered)}`);
    await p.shot(`slice3-brain-proposal-${width}`);

    await p.ev(`(() => {
      document.querySelector('#tabGrantAgent').value = 'hermes';
      document.querySelector('#tabGrantNote').value = 'notes/owner.md';
      document.querySelector('#tabGrantMinutes').value = '1';
      return true;
    })()`);
    await p.tap("#tabGrantSubmit");
    await p.sleep(150);
    if (await p.ev<boolean>("Boolean(document.querySelector('#tabGrants [data-grant]'))") !== true) {
      throw new Error(`${width}px owner grant form did not create a visible timed grant`);
    }

    await p.tap("#tabRunSync");
    await p.sleep(200);
    const originalLocal = await readFile(join(server.brain.root, "notes/shared.md"), "utf8");
    const originalPeer = await readFile(join(api.peerRoot, "notes/shared.md"), "utf8");
    const localNames = await readdir(join(server.brain.root, "notes"));
    const peerNames = await readdir(join(api.peerRoot, "notes"));
    const localConflict = localNames.find(name => name.includes("shared (conflict"));
    const peerConflict = peerNames.find(name => name.includes("shared (conflict"));
    if (!localConflict || !peerConflict) throw new Error(`${width}px sync UI did not create both conflict copies`);
    if (!originalLocal.includes("Local device's offline edit.") || !originalPeer.includes("Peer's offline edit.")) {
      throw new Error(`${width}px additive sync overwrote an original note`);
    }
    const localConflictContents = await Promise.all(localNames.filter((name: string) => name.includes("shared (conflict")).map((name: string) => readFile(join(server.brain.root, "notes", name), "utf8")));
    const peerConflictContents = await Promise.all(peerNames.filter((name: string) => name.includes("shared (conflict")).map((name: string) => readFile(join(api.peerRoot, "notes", name), "utf8")));
    if (!localConflictContents.some((content: string) => content.includes("Peer's offline edit.")) || !localConflictContents.some((content: string) => content.includes("Local device's offline edit."))) {
      throw new Error(`${width}px local root does not retain both conflict versions`);
    }
    if (!peerConflictContents.some((content: string) => content.includes("Peer's offline edit.")) || !peerConflictContents.some((content: string) => content.includes("Local device's offline edit."))) {
      throw new Error(`${width}px peer root does not retain both conflict versions`);
    }

    fakeNow += 60_001;
    await p.tap("#navBrain");
    await p.sleep(150);
    if (await p.ev<boolean>("Boolean(document.querySelector('#tabGrants [data-grant]'))") !== false) {
      throw new Error(`${width}px expired owner-note grant remained visible`);
    }
    await p.shot(`slice3-brain-sync-expired-grant-${width}`);
    if (p.log.length) throw new Error(`${width}px browser console/page errors: ${p.log.join(" | ")}`);
  }
}
