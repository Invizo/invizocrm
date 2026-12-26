/**
 * The request of an AI app as the sign-in library hands it to a page. The library signs it and names the signed
 * parts, so a page passes on exactly those and nothing that was added to its address later.
 */
type Search = Record<string, string | string[] | undefined>;

/** Names the library adds for itself. They are not part of what the app asked. */
const OWN = new Set(["sig", "exp", "ba_iat", "ba_pl", "ba_param"]);

const valuesOf = (search: Search, name: string): string[] => {
  const value = search[name];
  return value === undefined ? [] : Array.isArray(value) ? value : [value];
};

/** The signed request in the address of a page, or null when the address carries none. */
export function signedQuery(search: Search): string | null {
  const names = valuesOf(search, "ba_param");
  if (names.length === 0 || valuesOf(search, "sig").length !== 1) return null;
  const query = new URLSearchParams();
  for (const name of new Set(["sig", "ba_param", ...names]))
    for (const value of valuesOf(search, name)) query.append(name, value);
  return query.toString();
}

/**
 * The address that starts the app's request again, for a person who had to sign in first. The request is checked
 * from the start there, so nothing is trusted from this copy. A wish for a new sign-in is left out, because the
 * person has just signed in.
 */
export function startAgain(query: string): string {
  const asked = new URLSearchParams();
  for (const [name, value] of new URLSearchParams(query)) {
    if (OWN.has(name)) continue;
    if (name !== "prompt") asked.append(name, value);
    else {
      const rest = value.split(" ").filter((part) => part && part !== "login" && part !== "create");
      if (rest.length > 0) asked.append(name, rest.join(" "));
    }
  }
  return `/api/auth/oauth2/authorize?${asked}`;
}
