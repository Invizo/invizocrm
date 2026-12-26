/** Opens an address in the map app of the device that asks, or on OpenStreetMap where there is none. */
export function mapLink(address: string, userAgent: string): string {
  const place = encodeURIComponent(address);
  if (/iPhone|iPad|Macintosh/.test(userAgent)) return `https://maps.apple.com/?q=${place}`;
  if (/Android/.test(userAgent)) return `geo:0,0?q=${place}`;
  return `https://www.openstreetmap.org/search?query=${place}`;
}
