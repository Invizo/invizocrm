/**
 * Color names for inline styles. Each is a reference to a token in `app/globals.css`, so it follows the theme. Names
 * are kept from the shell this came from, because the copied support screens use them.
 */
export const C = {
  green: "var(--color-brand-600)",
  greenLight: "var(--color-growth-50)",
  greenMid: "var(--color-growth-200)",
  greenDark: "var(--color-growth-800)",
  surface: "var(--color-shell-surface)",
  bg: "var(--color-shell-subtle)",
  bgDeep: "var(--color-shell-border)",
  border: "var(--color-shell-border)",
  borderLight: "var(--color-shell-border)",
  text: "var(--color-shell-text)",
  textSub: "var(--color-shell-muted)",
  textXSub: "var(--color-shell-muted)",
  blue: "var(--color-info-700)",
  blueBg: "var(--color-info-50)",
  amber: "var(--color-warning-700)",
  amberBg: "var(--color-warning-50)",
  red: "var(--color-danger-700)",
  redBg: "var(--color-danger-50)",
  purple: "var(--color-violet-600)",
  purpleBg: "var(--color-violet-50)",
  teal: "var(--color-growth-700)",
  tealBg: "var(--color-growth-50)",
  primary: "var(--color-brand-600)",
  onPrimary: "var(--color-on-brand)",
  primaryLight: "var(--color-brand-50)",
  primaryMid: "var(--color-brand-200)",
  primaryDark: "var(--color-brand-700)",
  ink: "var(--color-shell-text)",
  growth: "var(--color-growth-500)",
  success: "var(--color-growth-700)",
  successBg: "var(--color-growth-50)",
  warning: "var(--color-warning-500)",
  danger: "var(--color-danger-600)",
  shellBg: "var(--color-shell-bg)",
  shellSurface: "var(--color-shell-surface)",
  shellSubtle: "var(--color-shell-subtle)",
  shellBorder: "var(--color-shell-border)",
  shellBorderStrong: "var(--color-shell-border-strong)",
  shellText: "var(--color-shell-text)",
  shellText2: "var(--color-shell-text-2)",
  shellMuted: "var(--color-shell-muted)",
  shellLabel: "var(--color-shell-label)",
  shadow: "none",
  shadowMd: "var(--shadow-raised)",
  shadowLg: "var(--shadow-overlay)",
} as const;

export const FONT = "var(--font-sans)" as const;
export const DISPLAY_FONT = "var(--font-display)" as const;
export const MONO = "var(--font-mono)" as const;

export const RADIUS = {
  control: "var(--radius-control)",
  card: "var(--radius-card)",
  panel: "var(--radius-panel)",
  pill: "var(--radius-pill)",
} as const;

/** See-through version of any color, a token included. `amount` goes from 0 to 1. */
export function withAlpha(color: string, amount: number): string {
  const percent = Math.round(Math.min(1, Math.max(0, amount)) * 1000) / 10;
  return `color-mix(in srgb, ${color} ${percent}%, transparent)`;
}
