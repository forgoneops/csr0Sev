export type ThemeId = "neo-roma" | "neutral";
export type ThemeLang = "en" | "pl";

export type PaletteId = "ember" | "neon" | "ice" | "aurum";
export const PALETTES: readonly PaletteId[] = ["ember", "neon", "ice", "aurum"];
export const PALETTE_STORAGE_KEY = "caesar.palette";
export const DEFAULT_PALETTE: PaletteId = "ember";

export const THEME_STORAGE_KEY = "caesar.theme";
export const DEFAULT_THEME: ThemeId = "neo-roma";
export const THEME_STYLESHEETS: Readonly<Record<ThemeId, string>> = {
  "neo-roma": "/themes/neo-roma/theme.css",
  neutral: "/themes/neutral/theme.css",
};

export function normalizeTheme(value: string | null | undefined): ThemeId {
  return value === "neutral" ? "neutral" : "neo-roma";
}

export function themeToggleLabel(theme: ThemeId, lang: ThemeLang): string {
  if (lang === "pl") {
    return theme === "neutral" ? "Motyw: Neutralny" : "Motyw: Neo-Roma";
  }
  return theme === "neutral" ? "Theme: Neutral" : "Theme: Neo-Roma";
}

export function normalizePalette(value: string | null | undefined): PaletteId {
  return PALETTES.find((id) => id === value) ?? DEFAULT_PALETTE;
}

export function paletteToggleLabel(palette: PaletteId, lang: ThemeLang): string {
  const name = palette.charAt(0).toUpperCase() + palette.slice(1);
  return (lang === "pl" ? "Paleta: " : "Palette: ") + name;
}

function readLang(): ThemeLang {
  return typeof document !== "undefined" && document.documentElement.lang === "pl" ? "pl" : "en";
}

function readStoredTheme(): ThemeId {
  try {
    const stored = typeof localStorage !== "undefined" ? localStorage.getItem(THEME_STORAGE_KEY) : null;
    if (stored === "neo-roma" || stored === "neutral") return stored;
  } catch {
    // Ignore storage errors in restricted environments.
  }
  if (typeof document !== "undefined") {
    const attr = document.documentElement.getAttribute("data-theme");
    if (attr === "neo-roma" || attr === "neutral") return attr;
  }
  return DEFAULT_THEME;
}

function writeStoredTheme(theme: ThemeId): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    }
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

function ensureStylesheetLink(theme: ThemeId): HTMLLinkElement {
  let link = document.getElementById("themeStylesheet") as HTMLLinkElement | null;
  if (!link) {
    link = document.createElement("link");
    link.id = "themeStylesheet";
    link.rel = "stylesheet";
    document.head.appendChild(link);
  }
  const targetHref = THEME_STYLESHEETS[theme];
  if (link.getAttribute("href") !== targetHref) {
    link.setAttribute("href", targetHref);
  }
  return link;
}

export function wireThemeUi(): void {
  if (typeof document === "undefined") return;

  const rain = document.createElement("canvas");
  rain.id = "neoRomaCodeRain";
  rain.setAttribute("aria-hidden", "true");
  Object.assign(rain.style, { position: "fixed", inset: "0", width: "100%", height: "100%", zIndex: "0", pointerEvents: "none", display: "none" });
  document.body.prepend(rain);
  const ctx = rain.getContext("2d");
  if (ctx) {
    const root = document.documentElement;
    const glyphs = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ<>/{}[]";
    let columns: number[] = [];
    let primary = "226, 122, 67";
    let secondary = "114, 174, 188";
    let timer: ReturnType<typeof setInterval> | null = null;
    let lastDraw = 0;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const resize = () => {
      const width = Math.max(1, Math.floor(window.innerWidth / 2));
      const height = Math.max(1, Math.floor(window.innerHeight / 2));
      rain.width = width;
      rain.height = height;
      columns = Array.from({ length: Math.ceil(width / 14) }, () => Math.random() * height / 14);
      draw(); // a resized canvas starts transparent; never paint it opaque or Motion Off would hide the backdrop art
    };
    const refreshColors = () => {
      const style = getComputedStyle(root);
      primary = style.getPropertyValue("--p1r").trim() || primary;
      secondary = style.getPropertyValue("--p2r").trim() || secondary;
    };
    const draw = () => {
      if (root.dataset.theme !== "neo-roma") return;
      const motionOff = root.dataset.motion === "off" || reducedMotion.matches;
      const mood = document.getElementById("chibiCaesar")?.getAttribute("data-mood") || "idle";
      const working = mood === "working";
      const waiting = mood === "waiting";
      ctx.globalCompositeOperation = "destination-out";
      ctx.fillStyle = "rgba(0,0,0,0.12)";
      ctx.fillRect(0, 0, rain.width, rain.height);
      ctx.globalCompositeOperation = "source-over";
      ctx.font = "10px monospace";
      columns.forEach((y, x) => {
        const glow = working && x % 4 === 0 || waiting && x % 4 === 0;
        ctx.fillStyle = glow ? `rgba(${working ? primary : secondary},0.72)` : `rgba(${primary},${working ? 0.18 : 0.10})`;
        ctx.shadowColor = glow ? `rgb(${working ? primary : secondary})` : "transparent";
        ctx.shadowBlur = glow ? 9 : 0;
        ctx.fillText(glyphs[Math.floor(Math.random() * glyphs.length)]!, x * 14, y * 14);
        if (!motionOff) columns[x] = y > rain.height / 14 && Math.random() > 0.98 ? 0 : y + (working ? 0.9 : waiting ? 0.45 : 0.22);
      });
      ctx.shadowBlur = 0;
    };
    const stop = () => { if (timer !== null) clearInterval(timer); timer = null; };
    const sync = () => {
      const visible = root.dataset.theme === "neo-roma";
      rain.style.display = visible ? "block" : "none";
      refreshColors();
      stop();
      if (!visible || document.hidden) return;
      if (root.dataset.motion === "off" || reducedMotion.matches) { draw(); return; }
      const interval = root.dataset.motion === "reduced" ? 125 : 50;
      timer = setInterval(() => {
        const now = performance.now();
        if (now - lastDraw < interval) return;
        lastDraw = now;
        draw();
      }, interval);
    };
    window.addEventListener("resize", resize);
    document.addEventListener("visibilitychange", sync);
    reducedMotion.addEventListener("change", sync);
    new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ["data-theme", "data-palette", "data-motion"] });
    const moodObserver = new MutationObserver(() => { if (!timer && root.dataset.theme === "neo-roma" && !document.hidden) draw(); });
    // Chibi mounts after this script; watch the body only until it appears, then stop.
    const bodyObserver = new MutationObserver(() => watchMood());
    const watchMood = () => {
      const chibi = document.getElementById("chibiCaesar");
      if (!chibi) return;
      moodObserver.observe(chibi, { attributes: true, attributeFilter: ["data-mood"] });
      bodyObserver.disconnect();
    };
    bodyObserver.observe(document.body, { childList: true, subtree: true });
    watchMood();
    resize();
    sync();
  }

  let activeTheme: ThemeId = readStoredTheme();

  const ensureButton = (): HTMLButtonElement | null => {
    const existing = document.getElementById("themeToggle") as HTMLButtonElement | null;
    if (existing) return existing;
    const topbarRight = document.querySelector<HTMLElement>(".topbar-right");
    if (!topbarRight) return null;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "theme-toggle";
    button.id = "themeToggle";
    const motionBtn = document.getElementById("motionMode");
    if (motionBtn && motionBtn.parentElement === topbarRight) {
      motionBtn.insertAdjacentElement("afterend", button);
    } else {
      topbarRight.prepend(button);
    }
    return button;
  };

  const button = ensureButton();

  // Palette recolours the neo-roma accents only (CSS variables); stored like the theme.
  const ensurePaletteButton = (): HTMLButtonElement | null => {
    const existing = document.getElementById("paletteToggle") as HTMLButtonElement | null;
    if (existing) return existing;
    if (!button) return null;
    const pal = document.createElement("button");
    pal.type = "button";
    pal.className = "theme-toggle";
    pal.id = "paletteToggle";
    button.insertAdjacentElement("afterend", pal);
    return pal;
  };
  const paletteButton = ensurePaletteButton();
  let activePalette: PaletteId = (() => {
    try { return normalizePalette(localStorage.getItem(PALETTE_STORAGE_KEY)); } catch { return DEFAULT_PALETTE; }
  })();

  const updateLabel = () => {
    if (paletteButton) {
      const palLabel = paletteToggleLabel(activePalette, readLang());
      if (paletteButton.textContent !== palLabel) paletteButton.textContent = palLabel;
      paletteButton.setAttribute("aria-label", palLabel);
      paletteButton.hidden = activeTheme !== "neo-roma";
    }
    if (!button) return;
    const lang = readLang();
    const label = themeToggleLabel(activeTheme, lang);
    if (button.textContent !== label) button.textContent = label;
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-pressed", String(activeTheme === "neutral"));
  };

  const apply = (next: ThemeId, persist: boolean) => {
    activeTheme = normalizeTheme(next);
    if (document.documentElement.getAttribute("data-theme") !== activeTheme) {
      document.documentElement.setAttribute("data-theme", activeTheme);
    }
    ensureStylesheetLink(activeTheme);
    if (persist) writeStoredTheme(activeTheme);
    updateLabel();
  };

  const applyPalette = (next: PaletteId, persist: boolean) => {
    activePalette = next;
    document.documentElement.setAttribute("data-palette", activePalette);
    if (persist) {
      try { localStorage.setItem(PALETTE_STORAGE_KEY, activePalette); } catch { /* storage blocked */ }
    }
    updateLabel();
  };

  applyPalette(activePalette, false);
  apply(activeTheme, false);

  paletteButton?.addEventListener("click", () => {
    applyPalette(PALETTES[(PALETTES.indexOf(activePalette) + 1) % PALETTES.length]!, true);
  });

  button?.addEventListener("click", () => {
    const next: ThemeId = activeTheme === "neo-roma" ? "neutral" : "neo-roma";
    apply(next, true);
  });

  document.getElementById("language")?.addEventListener("click", () => {
    setTimeout(updateLabel, 0);
  });

  if (typeof MutationObserver !== "undefined") {
    const observer = new MutationObserver(() => {
      const attr = document.documentElement.getAttribute("data-theme");
      if ((attr === "neo-roma" || attr === "neutral") && attr !== activeTheme) {
        apply(attr, false);
        return;
      }
      updateLabel();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["lang", "data-theme"],
    });
  }

  wireAppearancePanel(button, (p) => applyPalette(p, true), () => activePalette);
}

const APPEARANCE_TEXT = {
  en: { title: "Appearance", open: "Appearance", close: "Close", theme: "Theme", palette: "Palette", motion: "Motion", language: "Language",
    neoRoma: "Neo-Roma", neutral: "Neutral", full: "Full", reduced: "Reduced", off: "Off", paletteHint: "Palettes recolour Neo-Roma: chrome, glow and the code rain." },
  pl: { title: "Wygląd", open: "Wygląd", close: "Zamknij", theme: "Motyw", palette: "Paleta", motion: "Ruch", language: "Język",
    neoRoma: "Neo-Roma", neutral: "Neutralny", full: "Pełny", reduced: "Ograniczony", off: "Wyłączony", paletteHint: "Palety zmieniają kolory Neo-Romy: interfejs, poświatę i deszcz kodu." },
} as const;
type AppearanceKey = keyof typeof APPEARANCE_TEXT.en;
const MOTION_MODES = ["full", "reduced", "off"] as const;

// One panel for theme, palette, motion and language. It drives the existing controls
// (#themeToggle, #motionMode, #language) so their owners keep their logic and storage.
function wireAppearancePanel(
  themeButton: HTMLButtonElement | null,
  setPalette: (p: PaletteId) => void,
  getPalette: () => PaletteId,
): void {
  const topbarRight = document.querySelector<HTMLElement>(".topbar-right");
  if (!topbarRight || document.getElementById("appearanceBtn")) return;
  const root = document.documentElement;
  const t = (k: AppearanceKey) => APPEARANCE_TEXT[readLang()][k];

  const openBtn = document.createElement("button");
  openBtn.type = "button";
  openBtn.id = "appearanceBtn";
  openBtn.className = "theme-toggle appearance-btn";
  openBtn.setAttribute("aria-haspopup", "dialog");
  openBtn.innerHTML = '<span class="appearance-swatch" aria-hidden="true"></span><span class="appearance-label"></span>';
  if (themeButton) themeButton.before(openBtn); else topbarRight.prepend(openBtn);
  root.classList.add("appearance-panel-ready"); // hides the old one-click toggles; they stay in the DOM as the state owners

  const dlg = document.createElement("dialog");
  dlg.id = "appearanceDialog";
  dlg.className = "appearance-dialog";
  dlg.setAttribute("aria-labelledby", "appearanceTitle");
  const seg = (group: string, values: readonly string[]) =>
    `<div class="appearance-seg" role="group" data-group="${group}">${values.map((v) => `<button type="button" data-value="${v}"></button>`).join("")}</div>`;
  dlg.innerHTML = `
    <div class="appearance-head"><h2 id="appearanceTitle"></h2><button type="button" class="icon-button appearance-close"><span class="icon" data-icon="close" aria-hidden="true"></span></button></div>
    <section class="appearance-row"><h3 data-k="theme"></h3>${seg("theme", ["neo-roma", "neutral"])}</section>
    <section class="appearance-row" data-row="palette"><h3 data-k="palette"></h3>
      <div class="appearance-swatches" role="group" data-group="palette">${PALETTES.map((p) => `<button type="button" class="appearance-sw" data-value="${p}"><span class="appearance-chip" aria-hidden="true"></span><span class="appearance-name">${p.charAt(0).toUpperCase() + p.slice(1)}</span></button>`).join("")}</div>
      <p class="appearance-hint" data-k="paletteHint"></p></section>
    <section class="appearance-row"><h3 data-k="motion"></h3>${seg("motion", MOTION_MODES)}</section>
    <section class="appearance-row"><h3 data-k="language"></h3>${seg("lang", ["en", "pl"])}</section>`;
  document.body.appendChild(dlg);
  // Icons are hydrated once at startup by client.ts; this dialog is created later, so set its icon directly.
  dlg.querySelector<HTMLElement>(".appearance-close .icon")?.style.setProperty("--icon", 'url("/icons/close.svg")');

  const render = () => {
    openBtn.querySelector(".appearance-label")!.textContent = t("open");
    openBtn.setAttribute("aria-label", t("open"));
    dlg.querySelector("#appearanceTitle")!.textContent = t("title");
    dlg.querySelector(".appearance-close")!.setAttribute("aria-label", t("close"));
    dlg.querySelectorAll<HTMLElement>("[data-k]").forEach((el) => { el.textContent = t(el.dataset.k as AppearanceKey); });
    const theme = normalizeTheme(root.getAttribute("data-theme"));
    const current: Record<string, string> = { theme, palette: getPalette(), motion: root.dataset.motion || "full", lang: readLang() };
    const names: Record<string, string> = { "neo-roma": t("neoRoma"), neutral: t("neutral"), full: t("full"), reduced: t("reduced"), off: t("off"), en: "English", pl: "Polski" };
    dlg.querySelectorAll<HTMLElement>("[data-group]").forEach((group) => {
      group.querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
        const v = b.dataset.value!;
        if (group.dataset.group !== "palette") b.textContent = names[v] ?? v;
        b.setAttribute("aria-pressed", String(current[group.dataset.group!] === v));
        if (group.dataset.group === "palette") b.disabled = theme !== "neo-roma";
      });
    });
  };

  dlg.addEventListener("click", (e) => {
    if (e.target === dlg) { dlg.close(); return; } // click on the backdrop
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-group] button");
    if (b) {
      const group = b.closest<HTMLElement>("[data-group]")!.dataset.group;
      const v = b.dataset.value!;
      if (group === "theme" && normalizeTheme(root.getAttribute("data-theme")) !== v) themeButton?.click();
      if (group === "palette") setPalette(normalizePalette(v));
      if (group === "lang" && readLang() !== v) document.getElementById("language")?.click();
      if (group === "motion") {
        const motionBtn = document.getElementById("motionMode");
        for (let i = 0; i < MOTION_MODES.length && (root.dataset.motion || "full") !== v; i++) motionBtn?.click();
      }
      setTimeout(render, 0);
    }
  });
  dlg.querySelector(".appearance-close")!.addEventListener("click", () => dlg.close());
  dlg.addEventListener("close", () => openBtn.focus());
  openBtn.addEventListener("click", () => { render(); dlg.showModal(); });
  new MutationObserver(render).observe(root, { attributes: true, attributeFilter: ["lang", "data-theme", "data-palette", "data-motion"] });
  render();
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => wireThemeUi(), { once: true });
  } else {
    wireThemeUi();
  }
}

if (
  typeof navigator !== "undefined" &&
  "serviceWorker" in navigator &&
  typeof location !== "undefined" &&
  (location.protocol === "https:" || location.hostname === "127.0.0.1" || location.hostname === "localhost")
) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }, { once: true });
}
