type PageHandle = {
  ev: <T = unknown>(code: string) => Promise<T>;
  tap: (selector: string, text?: string) => Promise<void>;
  shot: (name: string) => Promise<void>;
  go: () => Promise<void>;
  log: string[];
  sleep: (ms: number) => Promise<void>;
};

export default async function ({ page }: {
  page: (width: number, height: number, touch?: boolean) => Promise<PageHandle>;
}) {
  const viewports = ([[1440, 900, false], [390, 844, true]] as const).filter(
    ([width]) => !process.env.SIZE || String(width) === process.env.SIZE,
  );
  if (!viewports.length) throw new Error("Unsupported slice8-local viewport " + process.env.SIZE);

  for (const [width, height, touch] of viewports) {
    const p = await page(width, height, touch);
    await p.go();

    // Open Desk view
    await p.tap("#navDesk");
    await p.sleep(200);

    // 1. Desktop tab: opt-in paused capture, not_connected drivers, offline Scribe check
    await p.tap("#deskTabDesktop");
    await p.sleep(150);
    const dt = await p.ev<{ visible: boolean; text: string }>(
      "(() => ({ visible: !document.querySelector('#deskDesktopPane').classList.contains('hidden'), text: document.querySelector('#deskDesktopContent').textContent || '' }))()",
    );
    if (!dt.visible || !dt.text.includes("paused") || !dt.text.includes("not_connected")) {
      throw new Error(width + "px caesar-desktop pane did not render expected defaults: " + JSON.stringify(dt));
    }
    await p.ev("(() => { const i = document.querySelector('#deskScribeInput'); i.value = 'Fix teh draft'; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
    await p.tap("#deskScribeCheck");
    await p.sleep(150);
    const scribeText = await p.ev<string>("document.querySelector('#deskDesktopContent').textContent || ''");
    if (!scribeText.includes("teh") || !scribeText.includes("the")) {
      throw new Error(width + "px offline Scribe suggestion did not render: " + scribeText);
    }
    await p.shot("slice8-desktop-" + width);

    // 2. Engines tab: not_connected local engines + AGPL-3.0-or-later open license
    await p.tap("#deskTabEngines");
    await p.sleep(150);
    const eng = await p.ev<{ visible: boolean; text: string }>(
      "(() => ({ visible: !document.querySelector('#deskEnginesPane').classList.contains('hidden'), text: document.querySelector('#deskEnginesContent').textContent || '' }))()",
    );
    if (!eng.visible || !eng.text.includes("AGPL-3.0-or-later") || !eng.text.includes("not_connected")) {
      throw new Error(width + "px caesar-engines pane did not render expected state: " + JSON.stringify(eng));
    }

    // 3. Voice tab: off by default, recognizer not_connected
    await p.tap("#deskTabVoice");
    await p.sleep(150);
    const vc = await p.ev<{ visible: boolean; text: string }>(
      "(() => ({ visible: !document.querySelector('#deskVoicePane').classList.contains('hidden'), text: document.querySelector('#deskVoiceContent').textContent || '' }))()",
    );
    if (!vc.visible || !vc.text.includes("not_connected")) {
      throw new Error(width + "px caesar-voice pane did not render expected state: " + JSON.stringify(vc));
    }

    // 4. Media tab: preview story before render, executor not_connected
    await p.tap("#deskTabMedia");
    await p.sleep(150);
    await p.ev("(() => { document.querySelector('#deskMediaCharName').value = 'Mira'; document.querySelector('#deskMediaCharLook').value = 'yellow raincoat'; document.querySelector('#deskMediaScript').value = 'A cliff at dusk.\\nNarration: She lights the lamp.'; })()");
    await p.tap("#deskMediaPreviewBtn");
    await p.sleep(150);
    const md = await p.ev<{ visible: boolean; text: string }>(
      "(() => ({ visible: !document.querySelector('#deskMediaPane').classList.contains('hidden'), text: document.querySelector('#deskMediaContent').textContent || '' }))()",
    );
    if (!md.visible || !md.text.includes("not_connected") || !md.text.includes("1 shots")) {
      throw new Error(width + "px caesar-media pane did not render preview/status: " + JSON.stringify(md));
    }

    // 5. Integrations tab: google & microsoft connectors not_connected
    await p.tap("#deskTabIntegrations");
    await p.sleep(150);
    const intg = await p.ev<{ visible: boolean; text: string }>(
      "(() => ({ visible: !document.querySelector('#deskIntegrationsPane').classList.contains('hidden'), text: document.querySelector('#deskIntegrationsContent').textContent || '' }))()",
    );
    if (!intg.visible || !intg.text.includes("google") || !intg.text.includes("microsoft") || !intg.text.includes("not_connected")) {
      throw new Error(width + "px caesar-integrations pane did not render connectors: " + JSON.stringify(intg));
    }

    // 6. Verify EN -> PL label switch works on Slice 8 tabs
    await p.tap("#language");
    await p.sleep(150);
    const plLabels = await p.ev<{ engines: string; voice: string; integrations: string }>(
      "(() => ({ engines: document.querySelector('#deskTabEngines').textContent, voice: document.querySelector('#deskTabVoice').textContent, integrations: document.querySelector('#deskTabIntegrations').textContent }))()",
    );
    if (plLabels.engines !== "Silniki" || plLabels.voice !== "Głos" || plLabels.integrations !== "Poczta i kal.") {
      throw new Error(width + "px PL labels did not update: " + JSON.stringify(plLabels));
    }
    await p.shot("slice8-integrations-pl-" + width);

    // Check zero horizontal overflow at both 1440px and 390px
    const overflow = await p.ev<number>("document.documentElement.scrollWidth - window.innerWidth");
    if (overflow > 2) {
      throw new Error(width + "px horizontal overflow detected: " + overflow + "px");
    }

    if (p.log.length) throw new Error(width + "px browser console/page errors: " + p.log.join(" | "));
  }
}
