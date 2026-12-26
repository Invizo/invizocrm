/** First letters of the first and last word. Notes in brackets are not part of the name. */
export function initialsOf(name: string): string {
  const letters = (text: string) => text.split(/\s+/).flatMap((word) => word.match(/[\p{L}\p{N}]/u)?.[0] ?? []);
  const found = letters(name.replace(/\([^)]*\)/g, " "));
  const parts = found.length ? found : letters(name);
  if (parts.length === 0) return "?";
  return (parts[0] + (parts.length > 1 ? parts[parts.length - 1] : "")).toUpperCase();
}
