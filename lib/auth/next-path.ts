/**
 * Where to go after sign-in: a path of this app only, so a link cannot send people elsewhere. Browsers drop tabs and
 * line breaks from addresses, so "/<tab>/example.com" would become another site and is refused too.
 */
export function nextPath(value: string | string[] | null | undefined): string {
  const path = Array.isArray(value) ? value[0] : value;
  return path && /^\/(?![/\\])[^\\\u0000-\u0020]*$/.test(path) && !path.startsWith("/sign-in") ? path : "/today";
}
