import { BlockList, isIP } from "node:net";

/** An address without the IPv6 wrapping of IPv4, or null when it is not one. */
export function plainAddress(value: string | null | undefined): string | null {
  const text =
    value
      ?.trim()
      .replace(/^\[|\]$/g, "")
      .replace(/^::ffff:(?=\d+\.)/i, "") ?? "";
  return isIP(text) ? text : null;
}

/** "203.0.113.7" or "203.0.113.0/24", also IPv6. Null when it is neither. */
export function parseRange(value: string): { address: string; prefix: number; family: "ipv4" | "ipv6" } | null {
  const [head, tail, ...rest] = value.trim().split("/");
  const address = plainAddress(head);
  if (!address || rest.length > 0) return null;
  const family = isIP(address) === 4 ? "ipv4" : "ipv6";
  const longest = family === "ipv4" ? 32 : 128;
  if (tail !== undefined && !/^\d{1,3}$/.test(tail)) return null;
  const prefix = tail === undefined ? longest : Number(tail);
  return prefix <= longest ? { address, prefix, family } : null;
}

export function inRanges(address: string | null, ranges: readonly string[]): boolean {
  const plain = plainAddress(address);
  if (!plain) return false;
  const list = new BlockList();
  for (const range of ranges) {
    const parsed = parseRange(range);
    if (parsed) list.addSubnet(parsed.address, parsed.prefix, parsed.family);
  }
  return list.check(plain, isIP(plain) === 4 ? "ipv4" : "ipv6");
}

const NOT_PUBLIC = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/3",
  "::/96",
  "64:ff9b::/96",
  "64:ff9b:1::/48",
  "100::/64",
  "2001::/23",
  "2001:db8::/32",
  "2002::/16",
  "fc00::/7",
  "fe80::/10",
  "fec0::/10",
  "ff00::/8",
];
export const isPublicAddress = (address: string): boolean => plainAddress(address) !== null && !inRanges(address, NOT_PUBLIC);
