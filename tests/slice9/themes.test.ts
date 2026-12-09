import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createThemeRegistry, THEMES, TRANSLATIONS } from "../../themes/src/index.ts";

const root = resolve(import.meta.dir, "../..");
const cssFor = (id: string) => readFile(resolve(root, `themes/${id}/theme.css`), "utf8");
const ratio = (foreground: string, background: string) => {
  const luminance = (hex: string) => {
    const rgb = hex.slice(1).match(/.{2}/g)!.map((part) => parseInt(part, 16) / 255).map((value) =>
      value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * rgb[0]! + 0.7152 * rgb[1]! + 0.0722 * rgb[2]!;
  };
  const a = luminance(foreground), b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

describe("Slice 9 theme contracts", () => {
  test("both themes provide WCAG AA contrast for semantic text and accent pairings", async () => {
    for (const theme of THEMES) {
      const { colors } = theme.tokens;
      const pairs: Array<[string, string, string]> = [
        ["text/canvas", colors.text, colors.canvas], ["text/surface", colors.text, colors.surface],
        ["muted/canvas", colors.muted, colors.canvas], ["muted/surface", colors.muted, colors.surface],
        ["ember/canvas", colors.ember, colors.canvas], ["cyan/canvas", colors.cyan, colors.canvas],
        ["laurelGold/canvas", colors.laurelGold, colors.canvas], ["danger/canvas", colors.danger, colors.canvas],
        ["onAccent/ember", colors.onAccent, colors.ember], ["onAccent/cyan", colors.onAccent, colors.cyan],
        ["onAccent/laurelGold", colors.onAccent, colors.laurelGold],
      ];
      for (const [label, foreground, background] of pairs) {
        expect(ratio(foreground, background), `${theme.id} ${label}`).toBeGreaterThanOrEqual(4.5);
      }
      const css = await cssFor(theme.id);
      for (const [variable, color] of Object.entries(colors)) {
        const cssVariable = `--color-${variable.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
        expect(css).toContain(`${cssVariable}: ${color};`);
      }
    }
  });

  test("theme tokens and both CSS sheets use zero border radius", async () => {
    for (const theme of THEMES) {
      expect(theme.tokens.metrics.borderRadiusPx).toBe(0);
      const css = await cssFor(theme.id);
      const radiusValues = [...css.matchAll(/border-radius\s*:\s*([^;]+);/gi)].map((match) => match[1]!.trim());
      expect(radiusValues.length).toBeGreaterThan(0);
      for (const value of radiusValues) expect(Number.parseFloat(value)).toBe(0);
    }
  });

  test("interactive controls meet the 44px minimum target size in both sheets", async () => {
    for (const theme of THEMES) {
      expect(theme.tokens.metrics.touchTargetMinPx).toBeGreaterThanOrEqual(44);
      const css = await cssFor(theme.id);
      const targetRule = css.match(/button,[\s\S]*?\[role="button"\]\s*\{([^}]+)\}/i)?.[1];
      expect(targetRule).toBeDefined();
      expect(targetRule).toMatch(/min-height:\s*var\(--touch-target-min\)/);
      expect(targetRule).toMatch(/min-width:\s*var\(--touch-target-min\)/);
      expect(css).toContain("--touch-target-min: 44px;");
    }
  });

  test("English and Polish translations have identical keys and the registry switches/applies themes", () => {
    expect(Object.keys(TRANSLATIONS.en).sort()).toEqual(Object.keys(TRANSLATIONS.pl).sort());
    const registry = createThemeRegistry();
    expect(registry.active().id).toBe("neo-roma");
    expect(registry.label("neutral", "pl")).toBe("Neutralny");
    let notified = "";
    const unsubscribe = registry.subscribe((theme) => { notified = theme.id; });
    expect(registry.switchTo("neutral").stylesheet).toBe("/themes/neutral/theme.css");
    expect(notified).toBe("neutral");
    const attrs = new Map<string, string>();
    registry.applyTo({ setAttribute: (key, value) => attrs.set(key, value) });
    expect(attrs.get("data-theme")).toBe("neutral");
    unsubscribe();
  });
});
