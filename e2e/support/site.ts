import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export type Site = { url: string; close: () => Promise<void> };

/** An agency's own website on another address, with the chat script in its pages. */
export async function startSite(scriptTag: string, hostname = "localhost"): Promise<Site> {
  const server: Server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://site").pathname;
    const home = path === "/" ? "Homes by the harbour" : "14 Harbour Street";
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(`<!doctype html><html lang="en"><head><title>${home}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<script>window.shifts = 0; new PerformanceObserver((list) => { for (const e of list.getEntries()) window.shifts += e.value; }).observe({ type: "layout-shift", buffered: true });</script>
${scriptTag}
</head><body style="font:16px/1.6 Georgia,serif;margin:0 auto;max-width:720px;padding:32px 20px">
<h1>${home}</h1><p id="text">${"Built in 1924 and renovated in 2019. ".repeat(30)}</p>
<button id="viewing" type="button" onclick="this.textContent='Asked'">Ask for a viewing</button></body></html>`);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${hostname}:${port}`,
    close: () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}
