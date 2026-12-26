/** Allowed domains of the chat widget. Used by the form and by the server, so both read an entry the same way. */

export const DOMAIN_HELP = "Use a host like example.com or *.example.com";
export const MAX_DOMAINS = 20;

const DOMAIN_PATTERN = /^(\*\.)?[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;

/** People paste addresses from the browser bar, so the scheme, port, path and trailing dot are dropped. */
export function hostFromAddress(value: string) {
  const text = value.trim().toLowerCase();
  const host = text
    .replace(/^([a-z][a-z0-9+.-]*:)?\/\//, "")
    .split(/[/?#]/)[0]
    .replace(/:\d+$/, "")
    .replace(/\.$/, "");
  // Nothing left means there was no host in it; the original is kept so the message can name it.
  return host || text;
}

export const isDomain = (host: string) => host.length >= 3 && host.length <= 120 && DOMAIN_PATTERN.test(host);

/** One entry per line, comma or semicolon, as hosts, without repeats. A space stays part of its entry, so the error can quote it. */
export const parseDomains = (text: string) => [
  ...new Set(
    text
      .split(/[\n\r,;]+/)
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map(hostFromAddress),
  ),
];

/** What is wrong with a list of hosts, worded for the field; null when it can be saved. */
export function domainsError(hosts: string[]) {
  const bad = hosts.filter((host) => !isDomain(host));
  if (bad.length) return `Not a host name: ${bad.join(", ")}. ${DOMAIN_HELP}.`;
  return hosts.length > MAX_DOMAINS ? `Allow at most ${MAX_DOMAINS} domains.` : null;
}
