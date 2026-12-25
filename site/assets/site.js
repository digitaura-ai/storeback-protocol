/* storeback.org — Design System v1 client (from Wave 2A). No inline handlers; all events are bound here. */
(function () {
  "use strict";

  var PROBE_URL = "https://demo.storeback.io/v1/vault/storeback/query";

  /* Canonical order of the v1.2 challenge headers, then demo aliases. */
  var HEADER_ORDER = [
    "www-authenticate",
    "x-storeback-version",
    "x-storeback-slug",
    "x-storeback-price-drops",
    "x-storeback-price-xrp",
    "x-storeback-price-usdc-micros",
    "x-storeback-price-usdc",
    "x-storeback-recipient-xrpl",
    "x-storeback-recipient-base-usdc",
    "x-storeback-nonce",
    "x-storeback-expires",
    "x-storeback-digest",
    "x-storeback-payment-required",
    "x-storeback-challenge-id",
    "x-storeback-network",
    "x-storeback-destination",
    "x-storeback-amount-drops",
    "x-storeback-memo-type",
    "x-storeback-expires-at"
  ];

  var DISPLAY_NAMES = {
    "www-authenticate": "WWW-Authenticate"
  };

  var MEANINGS = {
    "www-authenticate": "Names the payment scheme (x402) and the seller realm for this challenge.",
    "x-storeback-version": "Wire protocol version of this challenge.",
    "x-storeback-slug": "Dataset slug the unpaid request asked for.",
    "x-storeback-price-drops": "Integer XRPL price in drops (1 XRP = 1,000,000 drops). This is the settlement amount.",
    "x-storeback-price-xrp": "Display-only XRP amount derived from the integer drops; not used for settlement.",
    "x-storeback-price-usdc-micros": "Integer Base USDC price in micro-USDC (1 USDC = 1,000,000 micro-USDC).",
    "x-storeback-price-usdc": "Display-only USDC amount derived from the integer micro-USDC.",
    "x-storeback-recipient-xrpl": "XRPL address that should receive the drop payment.",
    "x-storeback-recipient-base-usdc": "Base address that should receive the USDC payment.",
    "x-storeback-nonce": "One-time nonce the payment must bind to; it prevents replay.",
    "x-storeback-expires": "Unix time (seconds) after which this challenge is no longer valid.",
    "x-storeback-digest": "HMAC-SHA256 digest binding the challenge fields, checked when the buyer retries.",
    "x-storeback-payment-required": "Demo alias confirming that payment is required before data is returned.",
    "x-storeback-challenge-id": "Demo alias of the challenge nonce.",
    "x-storeback-network": "Demo alias naming the settlement network.",
    "x-storeback-destination": "Demo alias of the XRPL recipient address.",
    "x-storeback-amount-drops": "Demo alias of the integer price in drops.",
    "x-storeback-memo-type": "XRPL memo type the payment must carry: storeback/x402.",
    "x-storeback-expires-at": "ISO 8601 expiry time of this challenge."
  };

  var BODY_FALLBACK = {
    "x-storeback-version": ["challenge", "version"],
    "x-storeback-slug": ["challenge", "slug"],
    "x-storeback-price-drops": ["challenge", "price_drops"],
    "x-storeback-price-usdc-micros": ["challenge", "price_usdc_micros"],
    "x-storeback-recipient-xrpl": ["challenge", "recipient_xrpl"],
    "x-storeback-recipient-base-usdc": ["challenge", "recipient_base_usdc"],
    "x-storeback-nonce": ["challenge", "nonce"],
    "x-storeback-expires": ["challenge", "expires"],
    "x-storeback-digest": ["challenge", "digest"],
    "x-storeback-challenge-id": ["challenge", "challenge_id"],
    "x-storeback-network": ["challenge", "network"],
    "x-storeback-memo-type": ["challenge", "memo_type"],
    "x-storeback-expires-at": ["challenge", "expires_at"]
  };

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  var ACRONYMS = { xrp: "XRP", xrpl: "XRPL", usdc: "USDC", id: "Id" };

  function displayName(lower) {
    if (DISPLAY_NAMES[lower]) return DISPLAY_NAMES[lower];
    return lower.split("-").map(function (part) {
      if (ACRONYMS[part]) return ACRONYMS[part];
      return part.charAt(0).toUpperCase() + part.slice(1);
    }).join("-");
  }

  function systemDark() {
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  }

  function effectiveTheme() {
    var attr = document.documentElement.getAttribute("data-theme");
    if (attr === "light" || attr === "dark") return attr;
    return systemDark() ? "dark" : "light";
  }

  function syncThemeButton() {
    var btn = $("[data-theme-toggle]");
    if (!btn) return;
    var dark = effectiveTheme() === "dark";
    btn.setAttribute("aria-pressed", dark ? "true" : "false");
    btn.setAttribute("aria-label", "Dark theme");
  }

  function initTheme() {
    var btn = $("[data-theme-toggle]");
    if (btn) {
      btn.addEventListener("click", function () {
        var next = effectiveTheme() === "dark" ? "light" : "dark";
        document.documentElement.setAttribute("data-theme", next);
        try { localStorage.setItem("sb-theme", next); } catch (e) { /* ignore */ }
        syncThemeButton();
      });
    }
    if (window.matchMedia) {
      var mq = window.matchMedia("(prefers-color-scheme: dark)");
      var onChange = function () { syncThemeButton(); };
      if (mq.addEventListener) mq.addEventListener("change", onChange);
      else if (mq.addListener) mq.addListener(onChange);
    }
    syncThemeButton();
  }

  function setMenu(open) {
    var btn = $("[data-menu-toggle]");
    var menu = $("#mobile-menu");
    if (!btn || !menu) return;
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    btn.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    menu.hidden = !open;
    document.body.classList.toggle("menu-open", open);
  }

  function initMenu() {
    var btn = $("[data-menu-toggle]");
    var menu = $("#mobile-menu");
    if (!btn || !menu) return;
    btn.addEventListener("click", function () {
      setMenu(btn.getAttribute("aria-expanded") !== "true");
    });
    $all("a", menu).forEach(function (a) {
      a.addEventListener("click", function () { setMenu(false); });
    });
    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape" && btn.getAttribute("aria-expanded") === "true") {
        setMenu(false);
        btn.focus();
      }
    });
    if (window.matchMedia) {
      var mq = window.matchMedia("(min-width: 861px)");
      var onChange = function (e) { if (e.matches) setMenu(false); };
      if (mq.addEventListener) mq.addEventListener("change", onChange);
    }
  }

  function bindTabs(list) {
    var tabs = $all('[role="tab"]', list);
    function select(tab, focus) {
      tabs.forEach(function (t) {
        var on = t === tab;
        t.setAttribute("aria-selected", on ? "true" : "false");
        t.tabIndex = on ? 0 : -1;
        var panel = document.getElementById(t.getAttribute("aria-controls"));
        if (panel) panel.hidden = !on;
      });
      if (focus) tab.focus();
      if (tab.scrollIntoView) {
        var box = list.getBoundingClientRect();
        var r = tab.getBoundingClientRect();
        if (r.left < box.left || r.right > box.right) tab.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    }
    tabs.forEach(function (tab, i) {
      tab.addEventListener("click", function () { select(tab, false); });
      tab.addEventListener("keydown", function (ev) {
        var next = null;
        if (ev.key === "ArrowRight") next = tabs[(i + 1) % tabs.length];
        else if (ev.key === "ArrowLeft") next = tabs[(i - 1 + tabs.length) % tabs.length];
        else if (ev.key === "Home") next = tabs[0];
        else if (ev.key === "End") next = tabs[tabs.length - 1];
        if (next) { ev.preventDefault(); select(next, true); }
      });
    });
  }

  function initTabs() {
    $all('[role="tablist"]').forEach(bindTabs);
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.className = "visually-hidden";
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      ok ? resolve() : reject(new Error("copy failed"));
    });
  }

  function initCopy() {
    $all("[data-copy]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var text = "";
        var targetId = btn.getAttribute("data-copy-target");
        if (targetId) {
          var target = document.getElementById(targetId);
          text = target ? target.textContent : "";
        } else {
          var block = btn.closest(".code");
          var pre = block ? block.querySelector("pre") : null;
          text = pre ? pre.textContent : "";
        }
        var baseLabel = btn.getAttribute("data-copy-label") || btn.getAttribute("aria-label") || "Copy";
        btn.setAttribute("data-copy-label", baseLabel);
        copyText(text).then(function () {
          btn.textContent = "Copied";
          btn.setAttribute("aria-label", "Copied");
        }, function () {
          btn.textContent = "Copy failed";
          btn.setAttribute("aria-label", "Copy failed");
        }).then(function () {
          window.setTimeout(function () {
            btn.textContent = "Copy";
            btn.setAttribute("aria-label", baseLabel);
          }, 1800);
        });
      });
    });
  }

  function bodyValue(body, path) {
    var cur = body;
    for (var i = 0; i < path.length; i++) {
      if (!cur || typeof cur !== "object") return undefined;
      cur = cur[path[i]];
    }
    return cur;
  }

  function renderRows(rows) {
    var wrap = el("div", "table-scroll");
    var table = el("table", "hdr-table");
    var thead = document.createElement("thead");
    var hr = document.createElement("tr");
    ["Header", "Live value", "What it means"].forEach(function (label) {
      var th = el("th", "", label);
      th.scope = "col";
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);
    var tbody = document.createElement("tbody");
    rows.forEach(function (row) {
      var tr = document.createElement("tr");
      var tdName = document.createElement("td");
      tdName.appendChild(el("span", "hdr-name", displayName(row.name)));
      var tdVal = document.createElement("td");
      tdVal.appendChild(el("span", "hdr-value", row.value));
      if (row.source === "body") {
        tdVal.appendChild(el("span", "hdr-source", "From JSON body (header not readable by the browser)"));
      }
      var tdMean = el("td", "hdr-meaning", MEANINGS[row.name] || "Response header returned by the demo seller.");
      tr.appendChild(tdName);
      tr.appendChild(tdVal);
      tr.appendChild(tdMean);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
    return wrap;
  }

  function renderProbe(out, status, statusText, headers, body, rawText, elapsedMs) {
    out.textContent = "";
    var live = document.getElementById("probe-live");
    if (live) {
      live.textContent = status === 402
        ? "HTTP 402 Payment Required. The live challenge headers are shown below."
        : "The demo seller returned HTTP " + status + ".";
      out.appendChild(live);
    }

    var statusRow = el("div", "probe-status");
    var is402 = status === 402;
    var badge = el("span", "badge " + (is402 ? "badge-challenge" : "badge-neutral"),
      "HTTP " + status + (statusText ? " " + statusText : (is402 ? " Payment Required" : "")));
    statusRow.appendChild(badge);
    var note = el("span", "status-note");
    if (is402) {
      note.appendChild(el("strong", "", "Payment Required. "));
      var version = headers.get("x-storeback-version") || (body && body.challenge && body.challenge.version) || "";
      note.appendChild(document.createTextNode("The demo seller answered the unpaid request with " +
        (version ? "a v" + version + " " : "a ") + "payment challenge. No payment was made."));
    } else {
      note.textContent = "The demo seller returned HTTP " + status + " instead of the expected 402 challenge.";
    }
    if (typeof elapsedMs === "number") {
      note.appendChild(document.createTextNode(" Round trip " + Math.round(elapsedMs) + " ms."));
    }
    statusRow.appendChild(note);
    out.appendChild(statusRow);

    var rows = [];
    var seen = {};
    var readable = [];
    headers.forEach(function (value, name) {
      var lower = name.toLowerCase();
      if (lower === "www-authenticate" || lower.indexOf("x-storeback-") === 0) {
        readable.push({ name: lower, value: value, source: "header" });
      }
    });
    readable.forEach(function (r) { seen[r.name] = true; });

    // Per-field fallback: any challenge field the browser could not read from
    // the response headers is filled from the JSON body and labeled as such.
    var fromBody = [];
    if (is402 && body && typeof body === "object") {
      Object.keys(BODY_FALLBACK).forEach(function (name) {
        if (seen[name]) return;
        var v = bodyValue(body, BODY_FALLBACK[name]);
        if (v !== undefined && v !== null) fromBody.push({ name: name, value: String(v), source: "body" });
      });
    }

    var all = readable.concat(fromBody);
    HEADER_ORDER.forEach(function (name) {
      all.forEach(function (r) { if (r.name === name) rows.push(r); });
    });
    all.forEach(function (r) { if (HEADER_ORDER.indexOf(r.name) === -1) rows.push(r); });

    updateReadout(status, rows, body);

    if (rows.length) {
      out.appendChild(renderRows(rows));
    } else {
      out.appendChild(el("p", "note", "No X-Storeback-* headers were readable from this response."));
    }

    if (fromBody.length) {
      out.appendChild(el("p", "note",
        fromBody.length + " value" + (fromBody.length === 1 ? " was" : "s were") +
        " not readable from the response headers in this browser, so " + (fromBody.length === 1 ? "it is" : "they are") +
        " shown from the JSON response body instead (marked under the value)."));
    } else if (readable.length > 0) {
      out.appendChild(el("p", "note",
        "Values were read from the live HTTP response headers. demo.storeback.io lists the X-Storeback-* headers in Access-Control-Expose-Headers, so browser JavaScript can read them."));
    }

    var foot = el("div", "probe-foot");
    var bodyPanel = el("div", "sub-panel");
    bodyPanel.appendChild(el("p", "sub-title", "JSON response body"));
    var pre = document.createElement("pre");
    pre.textContent = body ? JSON.stringify(body, null, 2) : (rawText || "(empty body)");
    bodyPanel.appendChild(pre);
    foot.appendChild(bodyPanel);

    var metaPanel = el("div", "sub-panel");
    metaPanel.appendChild(el("p", "sub-title", "Response details"));
    var lines = [];
    lines.push("status: " + status);
    if (body && body.node_id) lines.push("node_id: " + body.node_id);
    if (body && body.protocol) lines.push("protocol: " + body.protocol);
    if (body && body.error_code) lines.push("error_code: " + body.error_code);
    if (body && body.user_message) lines.push("user_message: " + body.user_message);
    if (body && typeof body.demo !== "undefined") lines.push("demo: " + body.demo);
    if (body && typeof body.settlement_verified_onchain !== "undefined") {
      lines.push("settlement_verified_onchain: " + body.settlement_verified_onchain);
    }
    var expose = headers.get("access-control-expose-headers");
    lines.push("access-control-allow-origin: " + (headers.get("access-control-allow-origin") || "(not readable)"));
    lines.push("x-storeback headers readable: " + readable.filter(function (r) { return r.name.indexOf("x-storeback-") === 0; }).length);
    if (expose) lines.push("access-control-expose-headers: " + expose);
    var mp = document.createElement("pre");
    mp.textContent = lines.join("\n");
    metaPanel.appendChild(mp);
    foot.appendChild(metaPanel);
    out.appendChild(foot);

    if (body && body.settlement_verified_onchain === false) {
      out.appendChild(el("p", "note",
        "Demo node: settlement_verified_onchain is false. This response is a payment challenge, not a verified payment or a node heartbeat."));
    }
  }


  /* [ SETTLEMENT READOUT ] — filled only from the live probe response. */
  function setText(id, text) {
    var node = document.getElementById(id);
    if (node) node.textContent = text;
  }

  function setBadge(id, cls, text) {
    var node = document.getElementById(id);
    if (!node) return;
    node.className = "badge " + cls;
    node.textContent = text;
  }

  function setDemoStatus(text) {
    var demo = document.querySelector("[data-demo-status]");
    if (demo) demo.textContent = text;
  }

  function resetReadout(statusText) {
    setText("ro-drops", "— drops");
    setText("ro-xrp", "— XRP");
    setText("ro-micros", "— USDC micros");
    setText("ro-version", "RFC-0402 / v1.2");
    ["ro-slug", "ro-nonce", "ro-expires", "ro-xrpl", "ro-base"].forEach(function (id) { setText(id, "—"); });
    setBadge("ro-status", "badge-neutral", statusText);
    setDemoStatus("probe to check");
    var cb = document.getElementById("probe-challenge-badge");
    if (cb) cb.hidden = true;
  }

  function updateReadout(status, rows, body) {
    var values = {};
    rows.forEach(function (r) { if (!(r.name in values)) values[r.name] = r.value; });
    function v(name) { return values[name] !== undefined && values[name] !== "" ? values[name] : null; }

    if (status !== 402) {
      resetReadout("HTTP " + status + " · no challenge");
      setDemoStatus("HTTP " + status);
      return;
    }
    // Only present a live challenge when the response actually carries the
    // v1.2 challenge markers (version plus nonce or challenge id).
    var hasMarkers = !!v("x-storeback-version") && !!(v("x-storeback-nonce") || v("x-storeback-challenge-id"));
    if (!hasMarkers) {
      resetReadout("HTTP 402 · challenge headers not readable");
      setDemoStatus("HTTP 402 · unrecognized");
      return;
    }
    var drops = v("x-storeback-price-drops");
    var xrp = v("x-storeback-price-xrp");
    var micros = v("x-storeback-price-usdc-micros");
    setText("ro-drops", drops !== null ? drops + " drops" : "— drops");
    setText("ro-xrp", xrp !== null ? xrp + " XRP" : "— XRP");
    setText("ro-micros", micros !== null ? micros + " USDC micros" : "— USDC micros");
    setText("ro-version", "RFC-0402 / v" + v("x-storeback-version"));
    setText("ro-slug", v("x-storeback-slug") || "—");
    setText("ro-nonce", v("x-storeback-nonce") || v("x-storeback-challenge-id") || "—");
    var expires = v("x-storeback-expires-at") || v("x-storeback-expires");
    setText("ro-expires", expires || "—");
    setText("ro-xrpl", v("x-storeback-recipient-xrpl") || v("x-storeback-destination") || "—");
    setText("ro-base", v("x-storeback-recipient-base-usdc") || "—");

    var verified = body && body.settlement_verified_onchain === true;
    if (verified) {
      setBadge("ro-status", "badge-live", "Live verified · settlement_verified_onchain: true");
    } else {
      setBadge("ro-status", "badge-challenge", "HTTP 402 challenge · unpaid");
    }
    var cb = document.getElementById("probe-challenge-badge");
    if (cb) cb.hidden = false;
    setDemoStatus("HTTP 402 live");
  }

  function initProbeLinks() {
    $all("[data-run-probe]").forEach(function (link) {
      link.addEventListener("click", function (ev) {
        if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
        var btn = $("#probe-btn");
        var target = document.getElementById("probe");
        if (!btn || !target) return;
        ev.preventDefault();
        var menu = document.getElementById("mobile-menu");
        if (menu && !menu.hidden) {
          var toggle = $("[data-menu-toggle]");
          if (toggle) toggle.click();
        }
        target.scrollIntoView({ block: "start" });
        if (!btn.disabled) btn.click();
      });
    });
  }

  function initProbe() {
    var btn = $("#probe-btn");
    var out = $("#probe-result");
    if (!btn || !out) return;
    btn.addEventListener("click", function () {
      btn.disabled = true;
      var label = btn.textContent;
      btn.textContent = "Sending…";
      resetReadout("Sending unpaid request…");
      out.textContent = "";
      out.appendChild(el("p", "probe-idle", "Sending unpaid GET to demo.storeback.io…"));
      var started = performance.now();
      fetch(PROBE_URL, { method: "GET", cache: "no-store", credentials: "omit" })
        .then(function (res) {
          return res.text().then(function (text) {
            var body = null;
            try { body = JSON.parse(text); } catch (e) { body = null; }
            renderProbe(out, res.status, res.statusText, res.headers, body, text, performance.now() - started);
          });
        })
        .catch(function (err) {
          out.textContent = "";
          var liveErr = document.getElementById("probe-live");
          if (liveErr) { liveErr.textContent = "The live probe did not complete."; out.appendChild(liveErr); }
          var row = el("div", "probe-status");
          var network = err instanceof TypeError;
          row.appendChild(el("span", "badge badge-neutral", network ? "Request failed" : "Could not display response"));
          row.appendChild(el("span", "status-note",
            (network
              ? "The browser could not complete the request to demo.storeback.io (network or CORS error: "
              : "The response arrived but could not be displayed (") +
            (err && err.message ? err.message : "unknown error") + "). Try the curl command below."));
          out.appendChild(row);
          resetReadout("Probe did not complete");
          setDemoStatus("probe failed");
        })
        .then(function () {
          btn.disabled = false;
          btn.textContent = label;
        });
    });
  }

  function init() {
    initTheme();
    initMenu();
    initTabs();
    initCopy();
    initProbe();
    initProbeLinks();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
