/**
 * A map style and an address lookup on this computer, so maps can be tried without an outside service:
 *   pnpm tsx tests/support/map-service.ts
 *   MAP_STYLE_URL=http://localhost:47901/style.json GEOCODER_URL=http://localhost:47901/search pnpm dev
 */
import { createServer } from "node:http";

const square = (west: number, south: number, east: number, north: number) => [
  [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south],
  ],
];
const shape = (coordinates: number[][][]) => ({
  type: "Feature",
  properties: {},
  geometry: { type: "Polygon", coordinates },
});
const style = {
  version: 8,
  name: "Test map",
  sources: {
    water: { type: "geojson", data: shape(square(-2.62, 51.446, -2.58, 51.449)), attribution: "Test map, not a real place" },
    park: { type: "geojson", data: shape(square(-2.606, 51.452, -2.6, 51.457)) },
  },
  layers: [
    { id: "land", type: "background", paint: { "background-color": "#eceae4" } },
    { id: "water", type: "fill", source: "water", paint: { "fill-color": "#b9d3e2" } },
    { id: "park", type: "fill", source: "park", paint: { "fill-color": "#c9dcbc" } },
  ],
};

const PORT = 47901;
createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const send = (body: unknown) =>
    response.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }).end(JSON.stringify(body));
  if (url.pathname === "/style.json") return send(style);
  if (url.pathname === "/search")
    return send(/bristol/i.test(url.searchParams.get("q") ?? "") ? [{ lat: "51.4545", lon: "-2.5940" }] : []);
  response.writeHead(404).end();
}).listen(PORT, "127.0.0.1", () => console.log(`Test map on http://localhost:${PORT}/style.json`));
