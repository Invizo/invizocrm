/**
 * Color tokens for light and dark, as [light, dark]. `app/globals.css` declares the same names and values with
 * `light-dark()`. CSS cannot import TypeScript, so `lib/invizo/design-tokens.test.ts` fails when the two differ, and
 * it recalculates every contrast value in DESIGN.md.
 */
export const COLOR_TOKENS = {
  // Page and text
  "--color-shell-bg": ["#FAFAFA", "#0F0F11"],
  "--color-shell-surface": ["#FFFFFF", "#18181B"],
  "--color-shell-subtle": ["#F4F4F5", "#27272A"],
  "--color-shell-border": ["#E4E4E7", "#303036"],
  "--color-shell-border-strong": ["#8E8E96", "#71717A"],
  "--color-shell-text": ["#18181B", "#F4F4F5"],
  "--color-shell-text-2": ["#3F3F46", "#D4D4D8"],
  "--color-shell-muted": ["#52525B", "#A1A1AA"],
  /** 4.40 on the subtle surface in light, so use it on white and on the page only. */
  "--color-shell-label": ["#71717A", "#A1A1AA"],

  // The one accent
  "--color-brand-50": ["#EEF2FF", "#26244A"],
  "--color-brand-100": ["#E0E7FF", "#2F2C5E"],
  "--color-brand-200": ["#C7D2FE", "#45418A"],
  "--color-brand-500": ["#6366F1", "#818CF8"],
  "--color-brand-600": ["#4F46E5", "#A5B4FC"],
  "--color-brand-700": ["#4338CA", "#C7D2FE"],
  "--color-brand-800": ["#3730A3", "#C7D2FE"],
  "--color-brand-900": ["#312E81", "#E0E7FF"],
  /** Text on a brand-600 or brand-700 fill. */
  "--color-on-brand": ["#FFFFFF", "#1E1B4B"],

  // Status colors, always with a word
  "--color-growth-50": ["#ECFDF5", "#0B2E24"],
  "--color-growth-200": ["#A7F3D0", "#17614A"],
  "--color-growth-500": ["#10B981", "#34D399"],
  "--color-growth-700": ["#047857", "#6EE7B7"],
  "--color-growth-800": ["#065F46", "#A7F3D0"],
  "--color-warning-50": ["#FFFBEB", "#33240A"],
  "--color-warning-200": ["#FDE68A", "#6B4A10"],
  "--color-warning-500": ["#F59E0B", "#FBBF24"],
  "--color-warning-700": ["#B45309", "#FCD34D"],
  "--color-danger-50": ["#FFF1F2", "#3A1220"],
  "--color-danger-200": ["#FECACA", "#7A2440"],
  "--color-danger-600": ["#E11D48", "#FB7185"],
  "--color-danger-700": ["#BE123C", "#FDA4AF"],
  /** Fill of the button that deletes; white text in both themes. */
  "--color-danger-solid": ["#BE123C", "#BE123C"],
  "--color-danger-solid-hover": ["#9F1239", "#9F1239"],
  "--color-info-50": ["#EFF6FF", "#14264A"],
  "--color-info-600": ["#2563EB", "#93C5FD"],
  "--color-info-700": ["#1D4ED8", "#93C5FD"],
  "--color-violet-50": ["#F5F3FF", "#2A2047"],
  "--color-violet-600": ["#7C3AED", "#C4B5FD"],
  "--color-chart-chatbot": ["#6366F1", "#6366F1"],
  "--color-chart-team": ["#047857", "#10B981"],
  "--color-chart-none": ["#8E8E96", "#71717A"],

  // Behind an open dialog or menu panel
  "--color-backdrop": ["#18181B66", "#000000A6"],
} as const satisfies Record<string, readonly [light: string, dark: string]>;

export type ColorToken = keyof typeof COLOR_TOKENS;
export type Theme = "light" | "dark";

export const tokenHex = (name: ColorToken, theme: Theme = "light"): string => COLOR_TOKENS[name][theme === "light" ? 0 : 1];
