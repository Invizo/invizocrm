import { contrastRatio } from "@/lib/invizo/contrast";
import { COLOR_TOKENS } from "@/lib/invizo/design-tokens";

/** The least contrast between text and its background (WCAG 2.2 AA). */
const AA_NORMAL_TEXT = 4.5;
const WHITE = "#FFFFFF";
const BLACK = "#000000";
/** The chat window stands on the agency's own site, so it uses the light values whatever theme the CRM shows. */
const light = (name: keyof typeof COLOR_TOKENS) => COLOR_TOKENS[name][0];
const INK = light("--color-shell-text");
/** The tint behind a selected or hovered control; the darkest background accent-colored text sits on. */
const SOFT = light("--color-shell-subtle");

/** A fifth of the way to black or white. */
function mix(color: string, target: typeof WHITE | typeof BLACK) {
  const hex = color.length === 4 ? color.replace(/[0-9a-f]/gi, "$&$&") : color;
  const to = target === WHITE ? 255 : 0;
  return `#${[1, 3, 5]
    .map((at) =>
      Math.round(parseInt(hex.slice(at, at + 2), 16) * 0.8 + to * 0.2)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** The colors the chat window draws with, so a website's accent never makes text unreadable. */
export function chatAccent(accent: string | null | undefined) {
  const color = accent && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(accent) ? accent : light("--color-brand-600");
  // White, else ink. A few mid tones are too close to both, and only black still reads on them.
  const onAccent = [WHITE, INK].find((text) => contrastRatio(text, color) >= AA_NORMAL_TEXT) ?? BLACK;
  return {
    accent: color,
    onAccent,
    /** The accent moved away from its text color: behind the tabs and in the pattern, where that text still has to read. */
    accentDeep: mix(color, onAccent === WHITE ? BLACK : WHITE),
    accentText: contrastRatio(color, SOFT) >= AA_NORMAL_TEXT ? color : INK,
  };
}
