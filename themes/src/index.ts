import neoRomaRaw from "../neo-roma/tokens.json" with { type: "json" };
import neutralRaw from "../neutral/tokens.json" with { type: "json" };

export type ThemeId = "neo-roma" | "neutral";
export type ThemeLanguage = "en" | "pl";

export interface ThemeTokens {
  id: ThemeId;
  labels: Record<ThemeLanguage, string>;
  colors: {
    canvas: string; surface: string; surfaceRaised: string; text: string; muted: string;
    ember: string; cyan: string; laurelGold: string; onAccent: string; border: string; focus: string; danger: string;
  };
  typography: { ui: string; display: string; mono: string };
  metrics: { borderRadiusPx: 0; touchTargetMinPx: 44; spaceUnitPx: number };
  effects: { shadow: string; focusWidthPx: number; motionMs: number };
}

export interface ThemeDefinition {
  id: ThemeId;
  tokens: ThemeTokens;
  stylesheet: string;
}

export const TRANSLATIONS = {
  en: { title: "Appearance", theme: "Theme", neoRoma: "Neo-Roma", neutral: "Neutral", apply: "Apply theme" },
  pl: { title: "Wygląd", theme: "Motyw", neoRoma: "Neo-Roma", neutral: "Neutralny", apply: "Zastosuj motyw" },
} as const;

export const THEMES: readonly ThemeDefinition[] = [
  { id: "neo-roma", tokens: neoRomaRaw as ThemeTokens, stylesheet: "/themes/neo-roma/theme.css" },
  { id: "neutral", tokens: neutralRaw as ThemeTokens, stylesheet: "/themes/neutral/theme.css" },
];

export class ThemeRegistry {
  private readonly definitions: ReadonlyMap<ThemeId, ThemeDefinition>;
  private activeTheme: ThemeId;
  private readonly listeners = new Set<(theme: ThemeDefinition) => void>();

  constructor(themes: readonly ThemeDefinition[] = THEMES, initial: ThemeId = "neo-roma") {
    this.definitions = new Map(themes.map((theme) => [theme.id, theme]));
    if (this.definitions.size !== themes.length || !this.definitions.has(initial)) throw new Error("invalid_theme_registry");
    this.activeTheme = initial;
  }

  list(): readonly ThemeDefinition[] { return [...this.definitions.values()]; }

  get(id: ThemeId): ThemeDefinition {
    const theme = this.definitions.get(id);
    if (!theme) throw new Error("unknown_theme");
    return theme;
  }

  active(): ThemeDefinition { return this.get(this.activeTheme); }

  label(id: ThemeId, language: ThemeLanguage): string { return this.get(id).tokens.labels[language]; }

  switchTo(id: ThemeId): ThemeDefinition {
    const selected = this.get(id);
    this.activeTheme = id;
    for (const listener of this.listeners) listener(selected);
    return selected;
  }

  subscribe(listener: (theme: ThemeDefinition) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  applyTo(rootElement: { setAttribute(name: string, value: string): void }, id: ThemeId = this.activeTheme): ThemeDefinition {
    const selected = this.get(id);
    rootElement.setAttribute("data-theme", selected.id);
    return selected;
  }
}

export function createThemeRegistry(initial: ThemeId = "neo-roma"): ThemeRegistry {
  return new ThemeRegistry(THEMES, initial);
}
