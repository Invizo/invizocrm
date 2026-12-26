import { WIDGET_LANGUAGES, WIDGET_STRINGS, type WidgetLanguage } from "@/lib/support/widget-strings";

type Wording = { privacyText: string | null; privacyUrl: string | null };

/** The text above the button that sends a visitor's details: the workspace's own, or the built-in line in their language. */
export const privacyWording = (widget: Wording, lang: WidgetLanguage) => ({
  text: widget.privacyText ?? WIDGET_STRINGS[lang].privacy,
  url: widget.privacyUrl,
});

/** Only wording this website really shows can be saved as what the visitor saw. */
export const privacyShown = (widget: Wording, shown: string) =>
  widget.privacyText ? shown === widget.privacyText : WIDGET_LANGUAGES.some((lang) => WIDGET_STRINGS[lang].privacy === shown);
