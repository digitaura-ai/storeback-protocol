/**
 * Storeback.io Telemetry Radar — Edge SSR Worker.
 * Hydrates GET / and GET /index.html with live relay counts so crawlers
 * and agents see active nodes before client JavaScript runs.
 *
 * Named exports live in radar-ssr.js because Wrangler treats every named
 * export on the Worker entry as a handler.
 */

import {
  RELAY_TIMEOUT_MS,
  fetchRelaySnapshot,
  isRadarDocumentPath,
  rewriteRadarHtml
} from "./radar-ssr.js";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && isRadarDocumentPath(url.pathname)) {
      // Fetch "/" from ASSETS. Requesting "/index.html" hits html_handling and
      // 307-redirects back to "/", which would loop because this Worker runs first.
      const assetRequest = new Request(new URL("/", url.origin), request);
      const [assetResponse, snapshot] = await Promise.all([
        env.ASSETS.fetch(assetRequest),
        fetchRelaySnapshot(RELAY_TIMEOUT_MS)
      ]);
      if (!assetResponse.ok) return assetResponse;
      return rewriteRadarHtml(assetResponse, snapshot);
    }
    return env.ASSETS.fetch(request);
  }
};
