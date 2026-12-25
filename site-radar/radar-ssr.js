/**
 * Storeback.io Telemetry Radar — SSR helpers for live relay hydration.
 */

export const RELAY_TIMEOUT_MS = 2500;
export const DEMO_NODE_ID = "node_digitaura_demo_01";
export const DEMO_QUERY_URL = "https://demo.storeback.io/v1/vault/storeback/query";

const RELAY_MANIFESTS_URL = "https://relay.storeback.io/v1/storeback/directory/manifests";
const RELAY_TELEMETRY_URL = "https://relay.storeback.io/v1/storeback/telemetry";
const RELAY_HEALTH_URL = "https://relay.storeback.io/v1/storeback/health";

const RADAR_PATHS = new Set(["/", "/index.html"]);

export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function asNonNegInt(value) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.trunc(value);
  }
  if (typeof value === "string" && /^[0-9]+$/.test(value)) {
    return Number(value);
  }
  return null;
}

export function extractTelemetry(payload) {
  if (!payload || typeof payload !== "object") return null;
  const nested = payload.telemetry || (payload.data && payload.data.telemetry) || null;
  const source = nested && typeof nested === "object" ? nested : payload;
  const queries = asNonNegInt(source.total_queries_served);
  const drops = asNonNegInt(source.total_xrpl_drops_settled);
  const usdc = asNonNegInt(source.total_base_usdc_micro_settled);
  if (queries === null && drops === null && usdc === null) return null;
  return {
    queries: queries === null ? 0 : queries,
    drops: drops === null ? 0 : drops,
    usdc: usdc === null ? 0 : usdc
  };
}

export function extractManifests(dir) {
  if (!dir || typeof dir !== "object") return [];
  if (Array.isArray(dir.manifests)) return dir.manifests;
  if (dir.data && Array.isArray(dir.data.manifests)) return dir.data.manifests;
  return [];
}

export function pinDemoNode(manifests) {
  const list = Array.isArray(manifests) ? manifests.slice() : [];
  const demo = [];
  const rest = [];
  for (const item of list) {
    if (item && item.node_id === DEMO_NODE_ID) demo.push(item);
    else rest.push(item);
  }
  return demo.concat(rest);
}

export function formatCount(value) {
  return Number(value || 0).toLocaleString("en-US");
}

function priceParts(manifest) {
  const drops = typeof manifest.pricing_drops === "number" ? manifest.pricing_drops : 500000;
  const usdcMicro = typeof manifest.pricing_usdc_micro === "number" ? manifest.pricing_usdc_micro : drops;
  return {
    drops,
    usdcMicro,
    priceText: `${(drops / 1000000).toFixed(2)} XRP / ${(usdcMicro / 1000000).toFixed(2)} USDC`,
    subText: `${Math.round(drops / 1000)}k drops · ${Math.round(usdcMicro / 1000)}k μUSDC`
  };
}

export function renderLiveListing(manifest) {
  const nodeId = manifest.node_id || manifest.subdomain || "live-node";
  const slug = manifest.subdomain || nodeId;
  const topics = Array.isArray(manifest.topics) ? manifest.topics : [];
  const verified = manifest.signature_verified === true;
  const isDemo = manifest.node_id === DEMO_NODE_ID;
  const price = priceParts(manifest);
  const desc = manifest.description
    || `Live announced endpoint (${manifest.dataset_count || 1} dataset${(manifest.dataset_count || 1) === 1 ? "" : "s"}): ${topics.join(", ") || "structured manifest"}.`;
  const endpoint = typeof manifest.x402_endpoint === "string" && manifest.x402_endpoint
    ? manifest.x402_endpoint
    : (isDemo ? DEMO_QUERY_URL : "");

  const badges = [];
  badges.push(`<span class="badge badge-live">LIVE RELAY</span>`);
  for (const topic of topics.slice(0, 2)) {
    badges.push(`<span class="badge">${escapeHtml(topic)}</span>`);
  }
  if (verified) {
    badges.push(`<span class="badge badge-verified" title="${escapeHtml(manifest.did || "Relay verified this manifest signature")}">verified did:key</span>`);
  }

  const heartbeat = verified
    ? `<p class="listing-heartbeat">Verified · Live heartbeat · <a class="probe-link" href="${escapeHtml(endpoint || DEMO_QUERY_URL)}" target="_blank" rel="noopener">Test 402 →</a></p>`
    : `<p class="listing-meta">Live heartbeat pending signature verification · <a class="probe-link" href="${escapeHtml(endpoint || DEMO_QUERY_URL)}" target="_blank" rel="noopener">Test 402 →</a></p>`;

  const probe = isDemo
    ? `<div class="probe-panel" data-probe-endpoint="${escapeHtml(endpoint || DEMO_QUERY_URL)}">
        <button type="button" class="btn btn-outline btn-probe" data-probe-402="${escapeHtml(endpoint || DEMO_QUERY_URL)}">Probe HTTP 402</button>
        <pre class="probe-result" hidden></pre>
      </div>`
    : "";

  return `<article class="listing-item${isDemo ? " listing-pinned" : ""}" data-node-id="${escapeHtml(nodeId)}">
    <div class="listing-main">
      <div class="listing-slug">${escapeHtml(nodeId)}</div>
      <div class="listing-sub">${escapeHtml(slug)}</div>
      ${manifest.did ? `<div class="listing-did">${escapeHtml(manifest.did)}</div>` : ""}
      <div class="listing-desc">${escapeHtml(desc)}</div>
      ${heartbeat}
      <div class="listing-badges">${badges.join("")}</div>
      ${probe}
    </div>
    <div class="listing-price">
      <div class="price-badge">${escapeHtml(price.priceText)}</div>
      <div class="price-sub">${escapeHtml(price.subText)}</div>
    </div>
  </article>`;
}

export function renderLiveDirectory(manifests) {
  const pinned = pinDemoNode(manifests);
  if (pinned.length === 0) {
    return `<div class="empty-live-state">
      <h3>0 Live Nodes Announcing Right Now</h3>
      <p>The Cloudflare edge relay (<code>relay.storeback.io</code>) is online, and no public seller nodes have an active heartbeat at this moment. Counts stay exact rather than using placeholder numbers.</p>
      <div class="cta-group">
        <a href="#list-data" class="btn btn-primary">Become an Early Node Operator</a>
      </div>
    </div>`;
  }
  return pinned.map(renderLiveListing).join("");
}

export function buildRadarSnapshot({ directory, telemetry, health, relayReachable }) {
  const live = Boolean(directory && directory.status === "live");
  const manifests = live ? pinDemoNode(extractManifests(directory)) : [];
  const nodeCount = live
    ? (asNonNegInt(directory.total_active_nodes) ?? manifests.length)
    : 0;
  const verifiedCount = manifests.filter((item) => item && item.signature_verified === true).length;
  const tel = extractTelemetry(directory) || extractTelemetry(telemetry) || extractTelemetry(health) || {
    queries: 0,
    drops: 0,
    usdc: 0
  };
  const healthy = Boolean(health && health.status === "healthy");
  const payloadCachingOff = Boolean(
    health && health.zero_knowledge && health.zero_knowledge.payload_caching === false
  );

  let statusText;
  if (!relayReachable) {
    statusText = "Live relay status check offline · showing verified 0 baseline";
  } else if (live) {
    statusText = `Relay healthy · ${nodeCount} active node${nodeCount === 1 ? "" : "s"} reporting`;
  } else {
    statusText = "Relay reachable · 0 active nodes reporting";
  }

  return {
    live,
    relayReachable: Boolean(relayReachable),
    healthy,
    nodeCount,
    manifestCount: manifests.length,
    verifiedCount,
    queries: tel.queries,
    drops: tel.drops,
    usdc: tel.usdc,
    residency: payloadCachingOff || !health ? "0 Bytes" : "0 Bytes",
    statusText,
    healthTitle: healthy
      ? `Edge Relay Healthy (${health.edge_protocol || "RFC-0402"}) · ${health.timestamp || ""}`.trim()
      : "Checking relay.storeback.io...",
    manifests,
    directoryHtml: renderLiveDirectory(manifests)
  };
}

export function fallbackSnapshot() {
  return buildRadarSnapshot({
    directory: null,
    telemetry: null,
    health: null,
    relayReachable: false
  });
}

async function fetchJson(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchRelaySnapshot(timeoutMs = RELAY_TIMEOUT_MS) {
  const [directory, telemetry, health] = await Promise.all([
    fetchJson(RELAY_MANIFESTS_URL, timeoutMs),
    fetchJson(RELAY_TELEMETRY_URL, timeoutMs),
    fetchJson(RELAY_HEALTH_URL, timeoutMs)
  ]);
  const relayReachable = Boolean(directory || telemetry || health);
  if (!relayReachable) return fallbackSnapshot();
  return buildRadarSnapshot({ directory, telemetry, health, relayReachable });
}

function setText(rewriter, selector, value) {
  rewriter.on(selector, {
    element(element) {
      element.setInnerContent(String(value));
    }
  });
}

export function rewriteRadarHtml(response, snapshot) {
  const bootstrap = JSON.stringify({
    live: snapshot.live,
    relayReachable: snapshot.relayReachable,
    healthy: snapshot.healthy,
    nodeCount: snapshot.nodeCount,
    manifestCount: snapshot.manifestCount,
    verifiedCount: snapshot.verifiedCount,
    queries: snapshot.queries,
    drops: snapshot.drops,
    usdc: snapshot.usdc,
    residency: snapshot.residency,
    statusText: snapshot.statusText,
    healthTitle: snapshot.healthTitle,
    manifests: snapshot.manifests
  }).replaceAll("<", "\\u003c");

  const rewriter = new HTMLRewriter();
  setText(rewriter, "#val-nodes", snapshot.nodeCount);
  setText(rewriter, "#val-manifests", snapshot.manifestCount);
  setText(rewriter, "#val-queries", formatCount(snapshot.queries));
  setText(rewriter, "#val-drops", formatCount(snapshot.drops));
  setText(rewriter, "#val-residency", snapshot.residency);
  setText(rewriter, "#relay-status-text", snapshot.statusText);
  rewriter.on("#note-manifests", {
    element(element) {
      element.setInnerContent(
        `${snapshot.verifiedCount} verified signature${snapshot.verifiedCount === 1 ? "" : "s"} · signed JSON-LD DataCatalog`
      );
    }
  });
  rewriter.on("#note-drops", {
    element(element) {
      if (snapshot.usdc > 0) {
        element.setInnerContent(`Base micro-USDC settled: ${formatCount(snapshot.usdc)}`);
      }
    }
  });
  rewriter.on("#relay-dot", {
    element(element) {
      element.setAttribute("title", snapshot.healthTitle);
      if (snapshot.healthy) element.setAttribute("data-healthy", "true");
    }
  });
  rewriter.on("#listings-container", {
    element(element) {
      element.setInnerContent(snapshot.directoryHtml, { html: true });
    }
  });
  rewriter.on("#ssr-radar-bootstrap", {
    element(element) {
      element.setInnerContent(bootstrap);
    }
  });

  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("etag");
  headers.delete("content-md5");
  headers.set("cache-control", "public, max-age=15, must-revalidate");
  headers.set("x-storeback-radar-ssr", snapshot.live ? "live" : "fallback");

  return rewriter.transform(new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  }));
}

export function isRadarDocumentPath(pathname) {
  return RADAR_PATHS.has(pathname);
}
