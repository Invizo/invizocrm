/** "Chrome on macOS" from what a browser says about itself. Null when it is not one we know. */
export function browserWords(userAgent: string | null): string | null {
  if (!userAgent) return null;
  // Order matters: Edge and Opera also say Chrome, and Chrome also says Safari.
  const browser = [
    ["Edge", /Edg(e|A|iOS)?\//],
    ["Opera", /OPR\//],
    ["Samsung Internet", /SamsungBrowser\//],
    ["Firefox", /(Firefox|FxiOS)\//],
    ["Chrome", /(Chrome|CriOS)\//],
    ["Safari", /Safari\//],
  ].find(([, pattern]) => (pattern as RegExp).test(userAgent))?.[0];
  const system = [
    ["iPhone", /iPhone/],
    ["iPad", /iPad/],
    ["Android", /Android/],
    ["Windows", /Windows/],
    ["macOS", /Mac OS X/],
    ["ChromeOS", /CrOS/],
    ["Linux", /Linux/],
  ].find(([, pattern]) => (pattern as RegExp).test(userAgent))?.[0];
  if (browser && system) return `${browser} on ${system}`;
  return (browser ?? system ?? null) as string | null;
}
