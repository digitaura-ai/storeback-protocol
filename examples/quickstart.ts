/**
 * Storeback <10-minute quickstart: local Path A and optional public Path B.
 *
 * Run after `cd sdks/typescript && npm install && npm run build`:
 *   node --experimental-strip-types examples/quickstart.ts
 */

import { StorebackClient, StorebackError } from "../sdks/typescript/dist/index.js";

const localBase = process.env.STOREBACK_BASE_URL || "http://127.0.0.1:8090";
const queryPath = process.env.STOREBACK_QUERY_PATH || "/v1/storeback/query";
const shouldRunPathB = ["b", "both", "all"].includes(
  (process.env.STOREBACK_QUICKSTART_PATH || "a").toLowerCase()
);
const relayDirectory = "https://relay.storeback.io/v1/storeback/directory/manifests";

async function runPathA(): Promise<void> {
  console.log("Path A: local reference seller", localBase);
  const client = new StorebackClient({
    baseUrl: localBase,
    queryPath,
    paymentSigner: async (challenge) =>
      StorebackClient.createLocalhostSimulatedProof(challenge),
  });

  const challenge = await client.getChallenge("inventory-precision-parts");
  console.log("challenge", challenge.slug, "drops=", challenge.priceDrops, "nonce=", challenge.nonce);

  const result = await client.query("inventory-precision-parts");
  console.log("paid query status=", result.status, "items=", result.item_count);
  if (Array.isArray(result.data) && result.data[0]) {
    console.log("first record=", result.data[0]);
  }

  try {
    await client.query("empty-catalog");
  } catch (err) {
    if (!(err instanceof StorebackError)) {
      throw err;
    }
    console.log("caught StorebackError:", err.message);
    console.log(" error_code=", err.errorCode);
    console.log(" user_message=", err.userMessage);
    if (err.errorCode !== "empty_vault") {
      throw err;
    }
  }
}

async function runPathB(): Promise<void> {
  console.log("Path B: public discovery via", relayDirectory);
  const directory = (await fetch(relayDirectory).then((res) => res.json())) as {
    manifests?: Array<{ node_id: string; x402_endpoint: string }>;
  };
  const node = (directory.manifests || []).find(
    (item) => item.node_id === "node_digitaura_demo_01"
  );
  if (!node) {
    throw new Error("node_digitaura_demo_01 was not listed in the public directory");
  }
  console.log("discovered", node.node_id, node.x402_endpoint);

  const client = new StorebackClient({ baseUrl: node.x402_endpoint, autoPay: false });
  try {
    const challenge = await client.getChallenge(
      `${node.x402_endpoint}?slug=storeback.demo.benchmark.v1`
    );
    console.log(
      "live challenge",
      challenge.slug || "(headers parsed)",
      "drops=",
      challenge.priceDrops,
      "nonce=",
      challenge.nonce
    );
  } catch (err) {
    if (err instanceof StorebackError) {
      console.log("live handshake StorebackError:", err.message);
    } else {
      console.log("live handshake unavailable:", err);
      console.log("directory discovery succeeded; complete the paid handshake on Path A");
    }
  }
}

async function main(): Promise<void> {
  await runPathA();
  if (shouldRunPathB) {
    await runPathB();
  }
  console.log("quickstart complete");
}

main().catch((err) => {
  console.error("quickstart failed:", err);
  process.exitCode = 1;
});
