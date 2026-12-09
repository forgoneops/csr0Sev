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
  if (!viewports.length) throw new Error("Unsupported slice9-themes viewport " + process.env.SIZE);

  for (const [width, height, touch] of viewports) {
    const p = await page(width, height, touch);
    await p.go();

    // Reset stored theme so each viewport tests the fresh default independently.
    await p.ev("(() => { localStorage.removeItem('caesar.theme'); localStorage.removeItem('caesar.palette'); document.documentElement.removeAttribute('data-theme'); })()");
    await p.go();

    // 1. Default neo-roma theme, stylesheet, 44px touch target, and 0px border-radius
    const initial = await p.ev<{
      theme: string | null;
      href: string | null;
      label: string;
      radius: string;
      btnRadius: string;
      width: number;
      height: number;
      canvasVisible: boolean;
      canvasHit: boolean;
    }>(`(() => {
      const btn = document.querySelector('#themeToggle');
      const entry = document.querySelector('#appearanceBtn');
      const link = document.querySelector('#themeStylesheet');
      const primary = document.querySelector('.button.primary');
      const rect = entry ? entry.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
      return {
        theme: document.documentElement.getAttribute('data-theme'),
        href: link ? link.getAttribute('href') : null,
        label: btn ? (btn.textContent || '') : '',
        radius: entry ? getComputedStyle(entry).borderRadius : '',
        btnRadius: primary ? getComputedStyle(primary).borderRadius : '',
        width: rect.width,
        height: rect.height,
        canvasVisible: !!document.querySelector('#neoRomaCodeRain') && getComputedStyle(document.querySelector('#neoRomaCodeRain')).display !== 'none',
        canvasHit: !!document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)?.closest('#neoRomaCodeRain'),
      };
    })()`);

    if (
      initial.theme !== "neo-roma"
      || initial.href !== "/themes/neo-roma/theme.css"
      || initial.label !== "Theme: Neo-Roma"
      || !initial.canvasVisible
      || initial.canvasHit
    ) {
      throw new Error(width + "px expected default neo-roma theme: " + JSON.stringify(initial));
    }
    if (initial.radius !== "0px" || initial.btnRadius !== "0px") {
      throw new Error(width + "px expected 0px border-radius in neo-roma: " + JSON.stringify(initial));
    }
    if (initial.height < 44 || initial.width < 44) {
      throw new Error(width + "px Appearance button below 44px target size: " + JSON.stringify(initial));
    }
    await p.shot("slice9-neo-roma-" + width);

    const pick = async (group: string, value: string) => {
      await p.tap("#appearanceBtn");
      await p.sleep(80);
      await p.tap(`#appearanceDialog [data-group=${group}] button[data-value=${value}]`);
      await p.sleep(120);
      await p.tap("#appearanceDialog .appearance-close");
      await p.sleep(80);
    };

    // 2. Switch to neutral through the Appearance panel
    await pick("theme", "neutral");
    await p.sleep(150);
    const neutral = await p.ev<{
      theme: string | null;
      href: string | null;
      label: string;
      stored: string | null;
      radius: string;
      canvasHidden: boolean;
    }>(`(() => {
      const btn = document.querySelector('#themeToggle');
      const link = document.querySelector('#themeStylesheet');
      return {
        theme: document.documentElement.getAttribute('data-theme'),
        href: link ? link.getAttribute('href') : null,
        label: btn ? (btn.textContent || '') : '',
        stored: localStorage.getItem('caesar.theme'),
        radius: btn ? getComputedStyle(btn).borderRadius : '',
        canvasHidden: !document.querySelector('#neoRomaCodeRain') || getComputedStyle(document.querySelector('#neoRomaCodeRain')).display === 'none',
      };
    })()`);

    if (
      neutral.theme !== "neutral"
      || neutral.href !== "/themes/neutral/theme.css"
      || neutral.label !== "Theme: Neutral"
      || neutral.stored !== "neutral"
      || neutral.radius !== "0px"
      || !neutral.canvasHidden
    ) {
      throw new Error(width + "px neutral theme switch failed: " + JSON.stringify(neutral));
    }
    await p.shot("slice9-neutral-" + width);

    // 3. Reload to confirm persistence
    await p.go();
    const persisted = await p.ev<{
      theme: string | null;
      href: string | null;
      label: string;
      radius: string;
    }>(`(() => {
      const btn = document.querySelector('#themeToggle');
      const link = document.querySelector('#themeStylesheet');
      return {
        theme: document.documentElement.getAttribute('data-theme'),
        href: link ? link.getAttribute('href') : null,
        label: btn ? (btn.textContent || '') : '',
        radius: btn ? getComputedStyle(btn).borderRadius : '',
      };
    })()`);

    if (
      persisted.theme !== "neutral"
      || persisted.href !== "/themes/neutral/theme.css"
      || persisted.label !== "Theme: Neutral"
      || persisted.radius !== "0px"
    ) {
      throw new Error(width + "px neutral theme did not persist across reload: " + JSON.stringify(persisted));
    }

    // 4. Toggle PL/EN to verify translated label in both themes
    await p.tap("#language");
    await p.sleep(150);
    const plNeutral = await p.ev<string>("document.querySelector('#themeToggle').textContent || ''");
    if (plNeutral !== "Motyw: Neutralny") {
      throw new Error(width + "px expected PL neutral label 'Motyw: Neutralny', got: " + JSON.stringify(plNeutral));
    }

    await pick("theme", "neo-roma");
    const plNeoRoma = await p.ev<{ theme: string | null; label: string }>(
      "(() => ({ theme: document.documentElement.getAttribute('data-theme'), label: document.querySelector('#themeToggle').textContent || '' }))()",
    );
    if (plNeoRoma.theme !== "neo-roma" || plNeoRoma.label !== "Motyw: Neo-Roma") {
      throw new Error(width + "px expected PL neo-roma label 'Motyw: Neo-Roma': " + JSON.stringify(plNeoRoma));
    }

    await p.tap("#language");
    await p.sleep(150);
    const enNeoRoma = await p.ev<string>("document.querySelector('#themeToggle').textContent || ''");
    if (enNeoRoma !== "Theme: Neo-Roma") {
      throw new Error(width + "px expected EN neo-roma label 'Theme: Neo-Roma', got: " + JSON.stringify(enNeoRoma));
    }

    // 5a. Palette toggle: cycles, recolours accent variables, persists, keeps the 44px target
    const palState = () => p.ev<{ attr: string | null; label: string; ember: string; stored: string | null; h: number }>(`(() => {
      const b = document.querySelector('#paletteToggle');
      const entry = document.querySelector('#appearanceBtn');
      return {
        attr: document.documentElement.getAttribute('data-palette'),
        label: b ? (b.textContent || '') : '',
        ember: getComputedStyle(document.documentElement).getPropertyValue('--color-ember').trim().toUpperCase(),
        stored: localStorage.getItem('caesar.palette'),
        h: entry ? entry.getBoundingClientRect().height : 0,
      };
    })()`);
    const pal0 = await palState();
    if (pal0.attr !== "ember" || pal0.label !== "Palette: Ember" || pal0.ember !== "#E27A43" || pal0.h < 44) {
      throw new Error(width + "px default palette wrong: " + JSON.stringify(pal0));
    }
    await pick("palette", "neon");
    const pal1 = await palState();
    if (pal1.attr !== "neon" || pal1.label !== "Palette: Neon" || pal1.ember !== "#39FF9C" || pal1.stored !== "neon") {
      throw new Error(width + "px neon palette switch failed: " + JSON.stringify(pal1));
    }
    await p.shot("slice9-palette-neon-" + width);
    await p.go();
    const pal2 = await palState();
    if (pal2.attr !== "neon" || pal2.ember !== "#39FF9C") {
      throw new Error(width + "px palette did not persist across reload: " + JSON.stringify(pal2));
    }
    for (const expected of ["ice", "aurum", "ember"]) {
      await pick("palette", expected);
      const cycled = await palState();
      if (cycled.attr !== expected) throw new Error(width + "px palette cycle expected " + expected + ": " + JSON.stringify(cycled));
    }

    // 5b. Motion through the panel drives the existing #motionMode owner
    await pick("motion", "off");
    if (await p.ev<string>("document.documentElement.dataset.motion || ''") !== "off") throw new Error(width + "px Appearance motion Off did not apply");
    await pick("motion", "full");
    if (await p.ev<string>("document.documentElement.dataset.motion || ''") !== "full") throw new Error(width + "px Appearance motion Full did not apply");

    // 5. Verify zero horizontal overflow and no console/page errors
    const overflow = await p.ev<number>("document.documentElement.scrollWidth - window.innerWidth");
    if (overflow > 2) {
      throw new Error(width + "px horizontal overflow detected: " + overflow + "px");
    }

    if (p.log.length) throw new Error(width + "px browser console/page errors: " + p.log.join(" | "));
  }
}
