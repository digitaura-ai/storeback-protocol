import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { StorebackClient, StorebackError, canonicalDigestPayload, computeDigestHex } from "../dist/index.js";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const vectors = JSON.parse(readFileSync(join(repoRoot, "spec", "golden-vectors.json"), "utf8"));
const challengeVector = vectors.vectors.find((v) => v.id === "challenge_402_dual_rail");
const challengeHeaders = challengeVector.response.headers;
const digestKey = vectors.digest.test_key_utf8;

function startMockServer() {
  const redeemedNonces = new Set();
  const redeemedTxs = new Set();

  const server = createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const send = (status, body, headers = {}) => {
      const payload = JSON.stringify(body);
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload),
        ...headers,
      });
      res.end(payload);
    };

    if (url.pathname === "/v1/storeback/manifest" || url.pathname === "/custom/manifest") {
      send(200, {
        "@context": "https://storeback.org/schemas/v1",
        "@type": "DataCatalog",
        protocol_version: "1.2.0",
        datasets: [],
      });
      return;
    }

    if (url.pathname !== "/v1/storeback/query" && url.pathname !== "/custom/query") {
      send(404, {
        error: "unknown_slug",
        message: "not found",
        status_code: 404,
        protocol: "storeback/1.2",
      });
      return;
    }

    const slug = url.searchParams.get("slug") || url.searchParams.get("dataset");
    if (slug !== "inventory-precision-parts") {
      send(404, {
        error: "unknown_slug",
        message: "unknown slug",
        status_code: 404,
        protocol: "storeback/1.2",
      });
      return;
    }

    const auth = req.headers.authorization || "";
    const xPayment = req.headers["x-payment"] || "";
    if (!auth && !xPayment) {
      send(402, challengeVector.response.body, challengeHeaders);
      return;
    }

    let txHash = "";
    let nonce = "";
    let chain = "xrpl";
    if (auth) {
      if (!String(auth).toLowerCase().startsWith("x402 ")) {
        send(402, {
          error: "invalid_proof",
          message: "Malformed payment proof",
          status_code: 402,
          protocol: "storeback/1.2",
        });
        return;
      }
      for (const token of String(auth).split(/\s+/).slice(1)) {
        const [k, v] = token.split("=");
        if (k === "tx_hash") txHash = v;
        if (k === "nonce") nonce = v;
        if (k === "chain") chain = v;
      }
    } else {
      const decoded = JSON.parse(Buffer.from(String(xPayment), "base64").toString("utf8"));
      txHash = decoded.tx_hash;
      nonce = decoded.nonce;
      chain = decoded.chain;
    }

    if (nonce !== challengeHeaders["X-Storeback-Nonce"]) {
      send(402, {
        error: "nonce_mismatch",
        message: "nonce mismatch",
        status_code: 402,
        protocol: "storeback/1.2",
      });
      return;
    }
    if (redeemedNonces.has(nonce)) {
      send(402, {
        error: "nonce_replayed",
        message: "Nonce already redeemed",
        status_code: 402,
        protocol: "storeback/1.2",
      });
      return;
    }
    if (redeemedTxs.has(txHash)) {
      send(402, {
        error: "tx_replayed",
        message: "Transaction already redeemed",
        status_code: 402,
        protocol: "storeback/1.2",
      });
      return;
    }

    redeemedNonces.add(nonce);
    redeemedTxs.add(txHash);
    send(200, {
      status: "success",
      resource_slug: slug,
      title: "Inventory",
      data_source: "synthetic_seed",
      privacy_standard: {
        engine: "storeback",
        epsilon: 1,
        tqi: { tqi_score: 90, privacy_score: 0.9, linkage_f1: 0.9 },
      },
      data: [{ sku: "TI-50", qty: 420 }],
      settlement: {
        chain,
        tx_hash: txHash,
        currency: chain === "base" ? "USDC" : "XRP",
        amount_paid: 500000,
      },
    });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${address.port}`,
        reset() {
          redeemedNonces.clear();
          redeemedTxs.clear();
        },
      });
    });
  });
}

test("TypeScript SDK conformance against mock X-Storeback server", async (t) => {
  const mock = await startMockServer();
  t.after(() => mock.server.close());

  await t.test("parses canonical X-Storeback challenge headers", async () => {
    mock.reset();
    const client = new StorebackClient({ baseUrl: mock.baseUrl });
    assert.equal(
      client.resolveEndpoint("inventory-precision-parts"),
      `${mock.baseUrl}/v1/storeback/query?slug=inventory-precision-parts`
    );
    const challenge = await client.getChallenge("inventory-precision-parts");
    assert.equal(challenge.version, "1.2");
    assert.equal(challenge.slug, "inventory-precision-parts");
    assert.equal(challenge.priceDrops, 500000);
    assert.equal(challenge.priceUsdcMicros, 500000);
    assert.equal(challenge.nonce, "00112233445566778899aabbccddeeff");
    assert.equal(challenge.digest, challengeHeaders["X-Storeback-Digest"]);
    const digest = await computeDigestHex(digestKey, canonicalDigestPayload(challenge));
    assert.equal(digest, challenge.digest);
  });

  await t.test("query path and slug parameter are configurable", async () => {
    mock.reset();
    const client = new StorebackClient({
      baseUrl: mock.baseUrl,
      queryPath: "/custom/query",
      manifestPath: "/custom/manifest",
    });
    const challenge = await client.getChallenge("inventory-precision-parts");
    assert.equal(challenge.recipientXrpl, "rExampleSellerWalletAddress");
    const manifest = await client.getManifest();
    assert.equal(manifest["@context"], "https://storeback.org/schemas/v1");
  });

  await t.test("settles XRPL authorization and Base X-PAYMENT proofs", async () => {
    mock.reset();
    const client = new StorebackClient({ baseUrl: mock.baseUrl });
    const challenge = await client.getChallenge("inventory-precision-parts");
    const xrpl = await client.query("inventory-precision-parts", {
      proof: {
        chain: "xrpl",
        txHash: "XRPLTX1",
        nonce: challenge.nonce,
        amountDrops: challenge.priceDrops,
      },
    });
    assert.equal(xrpl.status, "success");

    mock.reset();
    const base = await client.query("inventory-precision-parts", {
      proof: {
        chain: "base",
        txHash: "0xbasedemotx01",
        nonce: challenge.nonce,
        amountUsdcMicros: challenge.priceUsdcMicros,
      },
      useXPayment: true,
    });
    assert.equal(base.settlement.chain, "base");
  });

  await t.test("surfaces replay and invalid proof errors", async () => {
    mock.reset();
    const client = new StorebackClient({ baseUrl: mock.baseUrl });
    const challenge = await client.getChallenge("inventory-precision-parts");
    const proof = { chain: "xrpl", txHash: "XRPLTX2", nonce: challenge.nonce };
    await client.query("inventory-precision-parts", { proof });
    await assert.rejects(
      () => client.query("inventory-precision-parts", { proof }),
      (err) => {
        assert.equal(err instanceof StorebackError, true);
        assert.equal(err.statusCode, 402);
        assert.ok(["nonce_consumed", "proof_replayed", "nonce_replayed"].includes(err.errorCode));
        return true;
      }
    );
  });
});
