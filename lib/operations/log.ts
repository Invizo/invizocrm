/** A reason fit for the log of the server: what went wrong, without an address or a number of anybody. */
export function reasonOf(error: unknown): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return text
    .slice(0, 500)
    .replace(/[^\s<>"',;:()]+@[^\s<>"',;:()]+/g, "[email]")
    .replace(/\+?\d[\d\s().-]{7,}\d/g, "[number]");
}
