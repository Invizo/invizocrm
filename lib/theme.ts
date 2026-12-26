export const THEME_COOKIE = "invizo_theme";
export const THEMES = ["light", "dark", "device"] as const;
export type ThemeChoice = (typeof THEMES)[number];

/** Light until the person chooses something else. */
export const readTheme = (value: string | undefined): ThemeChoice => THEMES.find((theme) => theme === value) ?? "light";
