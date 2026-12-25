/* storeback.io telemetry radar client. No inline handlers; all events are bound here. */
    const SAMPLE_DEMO_LISTINGS = [
      {
        slug: "inventory-precision-parts",
        desc: "Example listing: AS9100D machined alloy stock levels, part tolerances, and lead times.",
        tags: "inventory",
        badges: ["Laplacian DP (e=1.0)", "Synthetic Entity Twins"],
        priceText: "0.50 XRP / 0.50 USDC",
        subText: "500k drops · 500k μUSDC",
        isDemo: true
      },
      {
        slug: "catalog-services",
        desc: "Example listing: 5-axis CNC precision milling and wire EDM hourly shop rates and machine availability.",
        tags: "catalog",
        badges: ["Allowlisted Schema", "Live Schedule"],
        priceText: "0.25 XRP / 0.25 USDC",
        subText: "250k drops · 250k μUSDC",
        isDemo: true
      },
      {
        slug: "procurement-price-benchmarks",
        desc: "Example listing: Anonymized regional supplier price bands with raw invoice text excluded.",
        tags: "benchmarks",
        badges: ["Zero Raw Text", "Scrubbed Counterparties"],
        priceText: "0.75 XRP / 0.75 USDC",
        subText: "750k drops · 750k μUSDC",
        isDemo: true
      },
      {
        slug: "aerospace-metals-benchmark",
        desc: "Example listing: Reference alloy grade specifications and tolerance tables for agent procurement tests.",
        tags: "benchmarks inventory",
        badges: ["Spec Token Preservation", "RFC-0402 v1.2"],
        priceText: "0.50 XRP / 0.50 USDC",
        subText: "500k drops · 500k μUSDC",
        isDemo: true
      }
    ];

    const DEMO_NODE_ID = "node_digitaura_demo_01";
    const DEMO_QUERY_URL = "https://demo.storeback.io/v1/vault/storeback/query";

    let displayMode = "live";
    let activeTag = "all";
    let liveManifests = [];
    let liveNodeCount = 0;
    let liveQueriesServed = 0;
    let liveXrplDropsSettled = 0;
    let liveBaseUsdcMicroSettled = 0;
    let liveVerifiedCount = 0;
    let relayLoaded = false;
    let ssrHydrated = false;
    let telemetryLoaded = false;
    let telemetryDropsLoaded = false;

    function asNonNegInt(value) {
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
        return Math.trunc(value);
      }
      if (typeof value === "string" && /^[0-9]+$/.test(value)) {
        return Number(value);
      }
      return null;
    }

    function extractTelemetry(payload) {
      if (!payload || typeof payload !== "object") return null;
      const nested = payload.telemetry || (payload.data && payload.data.telemetry) || null;
      const source = nested && typeof nested === "object" ? nested : payload;
      const queries = asNonNegInt(source.total_queries_served);
      const drops = asNonNegInt(source.total_xrpl_drops_settled);
      const usdc = asNonNegInt(source.total_base_usdc_micro_settled);
      if (queries === null && drops === null && usdc === null) return null;
      return { queries: queries, drops: drops, usdc: usdc };
    }

    function formatCount(value) {
      return Number(value || 0).toLocaleString("en-US");
    }

    function pinDemoNode(manifests) {
      const demo = [];
      const rest = [];
      (manifests || []).forEach((item) => {
        if (item && item.node_id === DEMO_NODE_ID) demo.push(item);
        else rest.push(item);
      });
      return demo.concat(rest);
    }

    function currentTheme() {
      const explicit = document.documentElement.getAttribute("data-theme");
      if (explicit === "light" || explicit === "dark") return explicit;
      return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }

    function syncThemeToggle() {
      const btn = document.getElementById("theme-toggle");
      if (!btn) return;
      const theme = currentTheme();
      btn.setAttribute("aria-pressed", theme === "dark" ? "true" : "false");
      btn.setAttribute("aria-label", "Dark theme");
    }

    function toggleTheme() {
      const next = currentTheme() === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      try { localStorage.setItem("sb-theme", next); } catch (_) {}
      syncThemeToggle();
    }

    function applyLiveTelemetry() {
      const queriesEl = document.getElementById("val-queries");
      const dropsEl = document.getElementById("val-drops");
      const dropsNote = document.getElementById("note-drops");
      const manifestsNote = document.getElementById("note-manifests");
      if (queriesEl) queriesEl.textContent = telemetryLoaded ? formatCount(liveQueriesServed) : "—";
      if (dropsEl) dropsEl.textContent = telemetryDropsLoaded ? formatCount(liveXrplDropsSettled) : "—";
      if (dropsNote) {
        if (liveBaseUsdcMicroSettled > 0) {
          dropsNote.textContent = "Base micro-USDC settled: " + formatCount(liveBaseUsdcMicroSettled);
        } else {
          dropsNote.innerHTML = 'Live <code>total_xrpl_drops_settled</code> from relay telemetry';
        }
      }
      if (manifestsNote && displayMode === "live") {
        manifestsNote.textContent = liveVerifiedCount + " verified signature" + (liveVerifiedCount === 1 ? "" : "s") + " · signed JSON-LD DataCatalog";
      }
    }

    function setDisplayMode(mode) {
      displayMode = mode;
      const btnLive = document.getElementById("btn-mode-live");
      const btnDemo = document.getElementById("btn-mode-demo");
      const banner = document.getElementById("demo-banner");
      const heading = document.getElementById("directory-heading");
      const subtitle = document.getElementById("directory-subtitle");

      const statusText = document.getElementById("relay-status-text");
      if (mode === "demo") {
        btnLive.className = "mode-btn";
        btnDemo.className = "mode-btn active-demo";
        banner.classList.add("visible");
        heading.textContent = "Sample Manifest Preview";
        subtitle.textContent = "Illustrative example listings showing how node manifests appear once announced.";
        document.getElementById("val-nodes").textContent = "4 (Sandbox)";
        document.getElementById("note-nodes").textContent = "Simulated sandbox preview (live count: " + liveNodeCount + ")";
        document.getElementById("val-manifests").textContent = "4 (Sandbox)";
        if (statusText) statusText.textContent = "Sandbox Preview · live relay count remains " + liveNodeCount;
      } else {
        btnLive.className = "mode-btn active-live";
        btnDemo.className = "mode-btn";
        banner.classList.remove("visible");
        heading.textContent = "Live Manifest Directory";
        subtitle.innerHTML = "Showing active endpoints currently heartbeating to <code>relay.storeback.io</code>.";
        document.getElementById("val-nodes").textContent = relayLoaded ? String(liveNodeCount) : "—";
        document.getElementById("note-nodes").innerHTML = 'Live count from <a href="https://relay.storeback.io/v1/storeback/directory/manifests" target="_blank" rel="noopener">/directory/manifests</a>';
        document.getElementById("val-manifests").textContent = relayLoaded ? String(liveManifests.length) : "—";
        if (statusText) {
          statusText.textContent = relayLoaded
            ? "Relay healthy · " + liveNodeCount + " active node" + (liveNodeCount === 1 ? "" : "s") + " reporting"
            : "Live relay status not confirmed";
        }
      }
      renderDirectory();
    }

    function setTagFilter(tag, btnEl) {
      activeTag = tag;
      document.querySelectorAll(".filter-pill").forEach((b) => b.classList.remove("active"));
      if (btnEl) btnEl.classList.add("active");
      renderDirectory();
    }

    function normalizeLiveManifest(m) {
      const drops = typeof m.pricing_drops === "number" ? m.pricing_drops : 500000;
      const usdcMicro = typeof m.pricing_usdc_micro === "number" ? m.pricing_usdc_micro : drops;
      const xrp = (drops / 1000000).toFixed(2);
      const usdc = (usdcMicro / 1000000).toFixed(2);
      const topics = Array.isArray(m.topics) ? m.topics : [];
      return {
        nodeId: m.node_id || m.subdomain || "live-node",
        slug: m.subdomain || m.node_id || "live-node",
        desc: m.description || ("Live announced endpoint (" + (m.dataset_count || 1) + " dataset" + ((m.dataset_count || 1) === 1 ? "" : "s") + "): " + (topics.join(", ") || "structured manifest") + "."),
        tags: topics.join(" ").toLowerCase() + " inventory catalog benchmarks",
        badges: topics.slice(0, 2),
        did: typeof m.did === "string" ? m.did : "",
        signatureVerified: m.signature_verified === true,
        endpoint: typeof m.x402_endpoint === "string" && m.x402_endpoint
          ? m.x402_endpoint
          : ((m.node_id === DEMO_NODE_ID || m.subdomain === "demo.storeback.io") ? DEMO_QUERY_URL : ""),
        priceText: xrp + " XRP / " + usdc + " USDC",
        subText: Math.round(drops / 1000) + "k drops · " + Math.round(usdcMicro / 1000) + "k μUSDC",
        isDemo: false,
        pinned: m.node_id === DEMO_NODE_ID
      };
    }

    async function probeChallenge(button) {
      const endpoint = button.getAttribute("data-probe-402") || DEMO_QUERY_URL;
      const panel = button.parentElement;
      const result = panel ? panel.querySelector(".probe-result") : null;
      const safeEndpoint = safeHttpUrl(endpoint);
      let url = safeEndpoint;
      try {
        const parsed = new URL(safeEndpoint);
        if (!parsed.searchParams.has("slug")) parsed.searchParams.set("slug", "storeback.demo.benchmark.v1");
        url = parsed.href;
      } catch (_) {
        url = safeEndpoint + (safeEndpoint.indexOf("?") >= 0 ? "&" : "?") + "slug=storeback.demo.benchmark.v1";
      }
      button.disabled = true;
      button.textContent = "Probing...";
      try {
        const res = await fetch(url, { method: "GET" });
        const lines = ["HTTP " + res.status + " " + (res.statusText || (res.status === 402 ? "Payment Required" : "")).trim()];
        res.headers.forEach((value, key) => {
          if (key.toLowerCase().indexOf("x-storeback-") === 0) {
            lines.push(key + ": " + value);
          }
        });
        if (result) {
          result.hidden = false;
          result.textContent = lines.join("\n");
        }
      } catch (_) {
        if (result) {
          result.hidden = false;
          result.replaceChildren();
          result.appendChild(document.createTextNode("Open the live challenge: "));
          const link = document.createElement("a");
          link.href = url;
          link.target = "_blank";
          link.rel = "noopener";
          link.textContent = url;
          result.appendChild(link);
        }
      }
      button.disabled = false;
      button.textContent = "Probe HTTP 402";
    }

    function safeHttpUrl(value) {
      try {
        const parsed = new URL(String(value || ""), DEMO_QUERY_URL);
        if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.href;
      } catch (_) {}
      return DEMO_QUERY_URL;
    }

    function escapeAttr(value) {
      return String(value == null ? "" : value)
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    }

    function bindProbeButtons(root) {
      (root || document).querySelectorAll("[data-probe-402]").forEach((button) => {
        if (button.dataset.bound === "true") return;
        button.dataset.bound = "true";
        button.addEventListener("click", () => probeChallenge(button));
      });
    }

    function renderDirectory() {
      const container = document.getElementById("listings-container");
      const query = (document.getElementById("search-input").value || "").trim().toLowerCase();
      container.innerHTML = "";

      const sourceItems = displayMode === "demo"
        ? SAMPLE_DEMO_LISTINGS
        : pinDemoNode(liveManifests).map(normalizeLiveManifest);

      if (displayMode === "live" && !relayLoaded && sourceItems.length === 0) {
        const pending = document.createElement("div");
        pending.className = "empty-live-state";
        pending.innerHTML = "<h3>Live directory not confirmed</h3><p>The page has not received a live manifest list from <code>relay.storeback.io</code>. This is not a confirmed count of zero nodes.</p>";
        container.appendChild(pending);
        return;
      }

      if (displayMode === "live" && sourceItems.length === 0) {
        const empty = document.createElement("div");
        empty.className = "empty-live-state";
        empty.innerHTML = "<h3>0 Live Nodes Announcing Right Now</h3><p>The Cloudflare edge relay (<code>relay.storeback.io</code>) is online, and no public seller nodes have an active heartbeat at this moment. Counts stay exact rather than using placeholder numbers.</p><div class=\"cta-group\"><a href=\"#list-data\" class=\"btn btn-primary\">Become an Early Node Operator</a></div>";
        container.appendChild(empty);
        return;
      }

      const filtered = sourceItems.filter((item) => {
        const hay = ((item.nodeId || "") + " " + item.slug + " " + item.desc + " " + item.tags + " " + (item.badges || []).join(" ")).toLowerCase();
        const matchesQuery = !query || hay.includes(query);
        const matchesTag = activeTag === "all" || item.tags.includes(activeTag);
        return matchesQuery && matchesTag;
      });

      if (filtered.length === 0) {
        const none = document.createElement("div");
        none.className = "empty-live-state";
        none.innerHTML = "<h3>No matching manifests</h3><p>Try clearing your search filter or selecting All Manifests.</p>";
        container.appendChild(none);
        return;
      }

      filtered.forEach((item) => {
        const row = document.createElement("article");
        row.className = "listing-item" + (item.pinned ? " listing-pinned" : "");
        if (item.nodeId) row.setAttribute("data-node-id", item.nodeId);

        const left = document.createElement("div");
        left.className = "listing-main";

        const title = document.createElement("div");
        title.className = "listing-slug";
        title.textContent = item.nodeId || item.slug;
        left.appendChild(title);

        if (item.slug && item.nodeId && item.slug !== item.nodeId) {
          const sub = document.createElement("div");
          sub.className = "listing-sub";
          sub.textContent = item.slug;
          left.appendChild(sub);
        }

        if (item.did) {
          const did = document.createElement("div");
          did.className = "listing-did";
          did.textContent = item.did;
          left.appendChild(did);
        }

        const desc = document.createElement("div");
        desc.className = "listing-desc";
        desc.textContent = item.desc;
        left.appendChild(desc);

        if (!item.isDemo) {
          const heartbeat = document.createElement("p");
          heartbeat.className = item.signatureVerified ? "listing-heartbeat" : "listing-meta";
          const probeHref = item.endpoint ? escapeAttr(safeHttpUrl(item.endpoint)) : "";
          const probeLink = probeHref
            ? ' · <a class="probe-link" href="' + probeHref + '" target="_blank" rel="noopener">Test 402 →</a>'
            : "";
          if (item.signatureVerified) {
            heartbeat.innerHTML = "Verified · Live heartbeat" + probeLink;
          } else {
            heartbeat.innerHTML = "Live heartbeat pending signature verification" + probeLink;
          }
          left.appendChild(heartbeat);
        }

        const badges = document.createElement("div");
        badges.className = "listing-badges";
        if (item.isDemo) {
          const demoBadge = document.createElement("span");
          demoBadge.className = "badge badge-demo";
          demoBadge.textContent = "SAMPLE SANDBOX";
          badges.appendChild(demoBadge);
        } else {
          const liveBadge = document.createElement("span");
          liveBadge.className = "badge badge-live";
          liveBadge.textContent = "LIVE RELAY";
          badges.appendChild(liveBadge);
        }
        (item.badges || []).forEach((bText) => {
          const b = document.createElement("span");
          b.className = "badge";
          b.textContent = bText;
          badges.appendChild(b);
        });
        if (item.signatureVerified) {
          const verified = document.createElement("span");
          verified.className = "badge badge-verified";
          verified.title = item.did || "Relay verified this manifest signature";
          verified.textContent = "verified did:key";
          badges.appendChild(verified);
        }
        left.appendChild(badges);

        if (item.pinned) {
          const panel = document.createElement("div");
          panel.className = "probe-panel";
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "btn btn-outline btn-probe";
          btn.setAttribute("data-probe-402", item.endpoint || (item.pinned ? DEMO_QUERY_URL : ""));
          btn.textContent = "Probe HTTP 402";
          const pre = document.createElement("pre");
          pre.className = "probe-result";
          pre.hidden = true;
          panel.appendChild(btn);
          panel.appendChild(pre);
          left.appendChild(panel);
        }

        const right = document.createElement("div");
        right.className = "listing-price";
        const price = document.createElement("div");
        price.className = "price-badge";
        price.textContent = item.priceText;
        const subPrice = document.createElement("div");
        subPrice.className = "price-sub";
        subPrice.textContent = item.subText;
        right.appendChild(price);
        right.appendChild(subPrice);

        row.appendChild(left);
        row.appendChild(right);
        container.appendChild(row);
      });

      bindProbeButtons(container);
    }

    function applySnapshot(snapshot) {
      if (!snapshot || typeof snapshot !== "object") return false;
      liveManifests = Array.isArray(snapshot.manifests) ? pinDemoNode(snapshot.manifests) : [];
      liveNodeCount = typeof snapshot.nodeCount === "number" ? snapshot.nodeCount : liveManifests.length;
      liveVerifiedCount = typeof snapshot.verifiedCount === "number"
        ? snapshot.verifiedCount
        : liveManifests.filter((item) => item && item.signature_verified === true).length;
      if (snapshot.live === true || snapshot.relayReachable === true) {
        telemetryLoaded = typeof snapshot.queries === "number";
        telemetryDropsLoaded = typeof snapshot.drops === "number";
      }
      liveQueriesServed = typeof snapshot.queries === "number" ? snapshot.queries : 0;
      liveXrplDropsSettled = typeof snapshot.drops === "number" ? snapshot.drops : 0;
      liveBaseUsdcMicroSettled = typeof snapshot.usdc === "number" ? snapshot.usdc : 0;
      const statusText = document.getElementById("relay-status-text");
      if (statusText && snapshot.statusText) statusText.textContent = snapshot.statusText;
      const dot = document.getElementById("relay-dot");
      if (dot && snapshot.healthTitle) {
        dot.title = snapshot.healthTitle;
        if (snapshot.healthy) dot.setAttribute("data-healthy", "true");
      }
      if (snapshot.residency) {
        const residency = document.getElementById("val-residency");
        if (residency) residency.textContent = snapshot.residency;
      }
      relayLoaded = snapshot.live === true;
      return true;
    }

    function readSsrBootstrap() {
      const el = document.getElementById("ssr-radar-bootstrap");
      if (!el) return false;
      try {
        const parsed = JSON.parse(el.textContent || "null");
        if (!parsed || parsed === null) return false;
        ssrHydrated = applySnapshot(parsed);
        return ssrHydrated;
      } catch (_) {
        return false;
      }
    }

    async function syncLiveRelay() {
      const statusText = document.getElementById("relay-status-text");
      try {
        const [healthResult, dirResult] = await Promise.allSettled([
          fetch("https://relay.storeback.io/v1/storeback/health"),
          fetch("https://relay.storeback.io/v1/storeback/directory/manifests")
        ]);
        const healthRes = healthResult.status === "fulfilled" ? healthResult.value : null;
        const dirRes = dirResult.status === "fulfilled" ? dirResult.value : null;
        let healthOk = false;

        if (healthRes && healthRes.ok) {
          let health = null;
          try { health = await healthRes.json(); } catch (_) { health = null; }
          if (!health) health = {};
          const dot = document.getElementById("relay-dot");
          healthOk = health.status === "healthy";
          if (dot && healthOk) {
            dot.title = "Edge Relay Healthy (" + health.edge_protocol + ") · " + health.timestamp;
            dot.setAttribute("data-healthy", "true");
          } else if (dot) {
            dot.removeAttribute("data-healthy");
            dot.title = "Edge relay health check did not report healthy";
          }
          if (health.zero_knowledge && health.zero_knowledge.payload_caching === false) {
            document.getElementById("val-residency").textContent = "0 Bytes";
          }
        } else {
          const dot = document.getElementById("relay-dot");
          if (dot && !ssrHydrated) {
            dot.removeAttribute("data-healthy");
            dot.title = "Edge relay health check unavailable";
          }
        }

        let telemetry = null;
        if (dirRes && dirRes.ok) {
          let dir = null;
          try { dir = await dirRes.json(); } catch (_) { dir = null; }
          if (!dir || typeof dir !== "object") dir = {};
          const isRealLive = dir.status === "live";
          const manifests = Array.isArray(dir.manifests)
            ? dir.manifests
            : (dir.data && Array.isArray(dir.data.manifests) ? dir.data.manifests : []);
          if (isRealLive) {
            liveManifests = Array.isArray(manifests) ? pinDemoNode(manifests) : [];
            liveNodeCount = typeof dir.total_active_nodes === "number"
              ? dir.total_active_nodes
              : liveManifests.length;
            liveVerifiedCount = liveManifests.filter((item) => item && item.signature_verified === true).length;
            relayLoaded = true;
          }
          telemetry = extractTelemetry(dir);
          if (!isRealLive && !ssrHydrated && displayMode === "live") {
            statusText.textContent = "Live directory unavailable · counts not confirmed";
          } else if (displayMode === "live") {
            const label = healthOk ? "Relay healthy" : "Relay reachable";
            statusText.textContent = label + " · " + liveNodeCount + " active node" + (liveNodeCount === 1 ? "" : "s") + " reporting";
          } else {
            statusText.textContent = "Sandbox Preview · live relay count remains " + liveNodeCount;
          }
        } else if (!ssrHydrated && displayMode === "live") {
          statusText.textContent = "Live directory unavailable · counts not confirmed";
        }

        if (!telemetry) {
          try {
            const telRes = await fetch("https://relay.storeback.io/v1/storeback/telemetry");
            if (telRes.ok) telemetry = extractTelemetry(await telRes.json());
          } catch (_) {
            telemetry = null;
          }
        }

        if (telemetry) {
          if (typeof telemetry.queries === "number") {
            telemetryLoaded = true;
            liveQueriesServed = telemetry.queries;
          }
          if (typeof telemetry.drops === "number") liveXrplDropsSettled = telemetry.drops;
          if (typeof telemetry.usdc === "number") liveBaseUsdcMicroSettled = telemetry.usdc;
          telemetryDropsLoaded = typeof telemetry.drops === "number" || telemetryDropsLoaded;
        }
      } catch (_) {
        if (!ssrHydrated && displayMode === "live") {
          statusText.textContent = "Live relay status check offline · counts not confirmed";
        }
      }

      if (relayLoaded) {
        applyLiveTelemetry();
        if (displayMode === "live") {
          document.getElementById("val-nodes").textContent = String(liveNodeCount);
          document.getElementById("val-manifests").textContent = String(liveManifests.length);
          renderDirectory();
        }
      } else if (displayMode === "live") {
        document.getElementById("val-nodes").textContent = "—";
        document.getElementById("val-manifests").textContent = "—";
        document.getElementById("val-queries").textContent = "—";
        document.getElementById("val-drops").textContent = "—";
      }
    }

    async function submitInterest(event, role) {
      event.preventDefault();
      const form = event.target;
      const email = form.email.value.trim();
      const note = form.note.value.trim();
      const feedback = document.getElementById(role === "seller" ? "seller-feedback" : "buyer-feedback");
      feedback.className = "form-feedback is-pending";
      feedback.textContent = "Submitting...";

      try {
        const res = await fetch("https://relay.storeback.io/v1/storeback/onboarding/interest", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, role, note })
        });
        if (res.ok) {
          let message = "Registered. We will follow up shortly.";
          try {
            const data = await res.json();
            if (data && data.message) message = data.message;
          } catch (_) {}
          feedback.className = "form-feedback is-done";
          feedback.textContent = message;
          form.reset();
          return;
        }
      } catch (_) {}

      const subject = encodeURIComponent(
        role === "seller" ? "Storeback Early Node Onboarding" : "Storeback Buyer Agent Interest"
      );
      const body = encodeURIComponent("Email: " + email + "\nRole: " + role + "\nNotes: " + (note || "N/A"));
      window.location.href = "mailto:protocol@digitaura.ai?subject=" + subject + "&body=" + body;
      feedback.className = "form-feedback is-done";
      feedback.textContent = "Opened your email client to protocol@digitaura.ai.";
    }

    document.getElementById("theme-toggle").addEventListener("click", toggleTheme);

    document.querySelectorAll("[data-mode]").forEach((btn) => {
      btn.addEventListener("click", () => setDisplayMode(btn.getAttribute("data-mode")));
    });
    document.querySelectorAll("[data-tag]").forEach((btn) => {
      btn.addEventListener("click", () => setTagFilter(btn.getAttribute("data-tag"), btn));
    });
    const searchInput = document.getElementById("search-input");
    if (searchInput) searchInput.addEventListener("input", () => renderDirectory());
    document.querySelectorAll("form.onboard-form[data-role]").forEach((form) => {
      form.addEventListener("submit", (event) => submitInterest(event, form.getAttribute("data-role")));
    });

    const menuBtn = document.querySelector("[data-menu-toggle]");
    const mobileMenu = document.getElementById("mobile-menu");
    function setMenu(open) {
      if (!menuBtn || !mobileMenu) return;
      mobileMenu.hidden = !open;
      menuBtn.setAttribute("aria-expanded", open ? "true" : "false");
      menuBtn.setAttribute("aria-label", open ? "Close menu" : "Open menu");
      document.body.classList.toggle("menu-open", open);
    }
    if (menuBtn && mobileMenu) {
      menuBtn.addEventListener("click", () => setMenu(mobileMenu.hidden));
      mobileMenu.querySelectorAll("a").forEach((a) => a.addEventListener("click", () => setMenu(false)));
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && !mobileMenu.hidden) {
          setMenu(false);
          menuBtn.focus();
        }
      });
      const wide = window.matchMedia("(min-width: 981px)");
      const onWide = (event) => { if (event.matches) setMenu(false); };
      if (wide.addEventListener) wide.addEventListener("change", onWide);
    }
    syncThemeToggle();
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", syncThemeToggle);

    const hydrated = readSsrBootstrap();
    applyLiveTelemetry();
    if (hydrated) {
      document.getElementById("val-nodes").textContent = String(liveNodeCount);
      document.getElementById("val-manifests").textContent = String(liveManifests.length);
      bindProbeButtons(document.getElementById("listings-container"));
    } else {
      renderDirectory();
    }
    syncLiveRelay();
