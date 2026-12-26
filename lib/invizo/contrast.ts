import { tokenHex, type ColorToken, type Theme } from "@/lib/invizo/design-tokens";

/** WCAG 2.1 AA: 4.5 for text, 3 for large text and for the edges of controls. */
export type ContrastPair = { use: string; text: ColorToken; background: ColorToken; required?: number };

const SURFACES: ColorToken[] = ["--color-shell-surface", "--color-shell-bg", "--color-shell-subtle"];

export const PAIRS: readonly ContrastPair[] = [
  ...SURFACES.flatMap((background) => [
    { use: "text", text: "--color-shell-text", background } as const,
    { use: "second text", text: "--color-shell-text-2", background } as const,
    { use: "muted text", text: "--color-shell-muted", background } as const,
  ]),
  { use: "label on surface", text: "--color-shell-label", background: "--color-shell-surface" },
  { use: "label on page", text: "--color-shell-label", background: "--color-shell-bg" },
  { use: "control border", text: "--color-shell-border-strong", background: "--color-shell-surface", required: 3 },
  { use: "primary button", text: "--color-on-brand", background: "--color-brand-600" },
  { use: "primary button, pointer over it", text: "--color-on-brand", background: "--color-brand-700" },
  { use: "disabled primary button", text: "--color-brand-900", background: "--color-brand-200" },
  { use: "link on surface", text: "--color-brand-700", background: "--color-shell-surface" },
  { use: "link on page", text: "--color-brand-700", background: "--color-shell-bg" },
  { use: "current page", text: "--color-brand-700", background: "--color-brand-50" },
  { use: "focus ring", text: "--color-brand-600", background: "--color-shell-surface", required: 3 },
  ...(["growth", "warning", "danger", "info"] as const).flatMap((tone) => [
    { use: `${tone} on its tint`, text: `--color-${tone}-700`, background: `--color-${tone}-50` } as const,
    { use: `${tone} on surface`, text: `--color-${tone}-700`, background: "--color-shell-surface" } as const,
  ]),
  { use: "violet on its tint", text: "--color-violet-600", background: "--color-violet-50" },
];

const channel = (value: number): number => {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

/** Reads `#RGB` or `#RRGGBB`. Throws on anything else. */
export function parseHex(hex: string): [number, number, number] {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) throw new Error(`Not a hex color: ${hex}`);
  const digits = match[1].length === 3 ? [...match[1]].map((digit) => digit + digit).join("") : match[1];
  return [0, 2, 4].map((start) => parseInt(digits.slice(start, start + 2), 16)) as [number, number, number];
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(a: string, b: string): number {
  const [low, high] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

export function contrastFailures(theme: Theme): string[] {
  return PAIRS.flatMap(({ use, text, background, required = 4.5 }) => {
    const ratio = contrastRatio(tokenHex(text, theme), tokenHex(background, theme));
    return ratio < required ? [`${theme}: ${use} is ${ratio.toFixed(2)}, needs ${required}`] : [];
  });
}
