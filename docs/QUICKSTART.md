# Storeback Quickstart (&lt;10 minutes)

This guide takes you from install to a first end-to-end HTTP 402 `X-Storeback-*` handshake in Python and TypeScript.

You will:

1. Install the client SDKs from this repository.
2. Complete **Path A** against a local reference seller, or **Path B** by discovering a live node from `https://relay.storeback.io`.
3. Catch `StorebackError` and read `error_code` plus `user_message`.

Package registries are prepared but not required. Install from GitHub until a tagged release is published.

---

## 0. Prerequisites (1 minute)

- Python 3.9+
- Node.js 20+
- Rust stable (only for Path A)

Clone the repository:

```bash
git clone https://github.com/digitaura-ai/storeback-protocol.git
cd storeback-protocol
```

Install the SDKs:

```bash
pip install ./sdks/python
cd sdks/typescript && npm install && npm run build && cd ../..
```

---

## Path A — Local reference seller (about 5 minutes)

Start the Apache-2.0 reference seller with no relay traffic:

```bash
cd cli/reference-seller
cargo run -- --no-announce --dataset-file fixtures/sample-dataset.json --port 8090
```

Leave that process running. In a second terminal, probe the unpaid challenge:

```bash
curl -i "http://127.0.0.1:8090/v1/storeback/query?slug=inventory-precision-parts"
```

You should see `HTTP/1.1 402 Payment Required` and canonical `X-Storeback-*` headers, including `X-Storeback-Nonce`, `X-Storeback-Expires`, and `X-Storeback-Digest`.

The local seller accepts `0xDEMO_` proofs from loopback clients, so the SDKs can finish the handshake without broadcasting a live payment.

### Python

```bash
python3 examples/quickstart.py
```

Or run the handshake inline:

```python
from storeback import StorebackClient, StorebackError

client = StorebackClient(
    base_url="http://127.0.0.1:8090",
    query_path="/v1/storeback/query",
    payment_signer=lambda challenge: StorebackClient.create_localhost_simulated_proof(challenge),
)

try:
    result = client.query("inventory-precision-parts")
    print(result["status"], result["item_count"], result["data"][0])
except StorebackError as err:
    print(err.error_code, err.user_message)
```

### TypeScript

```bash
node --experimental-strip-types examples/quickstart.ts
```

```typescript
import { StorebackClient, StorebackError } from "../sdks/typescript/dist/index.js";

const client = new StorebackClient({
  baseUrl: "http://127.0.0.1:8090",
  queryPath: "/v1/storeback/query",
  paymentSigner: async (challenge) =>
    StorebackClient.createLocalhostSimulatedProof(challenge),
});

try {
  const result = await client.query("inventory-precision-parts");
  console.log(result.status, result.data[0]);
} catch (err) {
  if (err instanceof StorebackError) {
    console.error(err.errorCode, err.userMessage);
  } else {
    throw err;
  }
}
```

A successful Path A run prints the paid inventory records. Querying `empty-catalog` returns HTTP 422 with `error_code=empty_vault`.

---

## Path B — Public network discovery (about 3 minutes)

Discover live nodes from the public relay directory:

```bash
curl -sS "https://relay.storeback.io/v1/storeback/directory/manifests"
curl -sS "https://relay.storeback.io/v1/storeback/health"
```

Look for `node_digitaura_demo_01` and its `x402_endpoint`:

```text
https://demo.storeback.io/v1/vault/storeback/query
```

Then run a challenge handshake against that endpoint. The live demo node returns canonical RFC-0402 v1.2 `X-Storeback-*` headers on `HTTP/2 402`. Live nodes reject `0xDEMO_` proofs with `error_code=simulated_proof_rejected`, so this path demonstrates discovery, the unpaid `402` challenge, and `StorebackError` handling unless you supply a real XRPL or Base signer.

### Python

```python
import json
import urllib.request
from storeback import StorebackClient, StorebackError

request = urllib.request.Request(
    "https://relay.storeback.io/v1/storeback/directory/manifests",
    headers={"User-Agent": "StorebackPythonSDK/1.2.0", "Accept": "application/json"},
)
directory = json.load(urllib.request.urlopen(request))
node = next(item for item in directory["manifests"] if item["node_id"] == "node_digitaura_demo_01")
endpoint = node["x402_endpoint"]
print("discovered", node["node_id"], endpoint)

client = StorebackClient(base_url=endpoint, auto_pay=False)
query_url = endpoint + "?slug=storeback.demo.benchmark.v1"
try:
    challenge = client.get_challenge(query_url)
    print(challenge.slug, challenge.price_drops, challenge.nonce)
    client.query(query_url)  # auto_pay disabled -> payment_required
except StorebackError as err:
    print(err.error_code, err.user_message)
    proof = StorebackClient.create_localhost_simulated_proof(challenge)
    try:
        client.query(query_url, proof=proof)
    except StorebackError as rejected:
        print(rejected.error_code, rejected.user_message)  # simulated_proof_rejected
```

### TypeScript

```typescript
import { StorebackClient, StorebackError } from "../sdks/typescript/dist/index.js";

const directory = await fetch("https://relay.storeback.io/v1/storeback/directory/manifests").then((r) => r.json());
const node = directory.manifests.find((item) => item.node_id === "node_digitaura_demo_01");
console.log("discovered", node.node_id, node.x402_endpoint);

const client = new StorebackClient({ baseUrl: node.x402_endpoint, autoPay: false });
const queryUrl = `${node.x402_endpoint}?slug=storeback.demo.benchmark.v1`;
try {
  const challenge = await client.getChallenge(queryUrl);
  console.log(challenge.slug, challenge.priceDrops, challenge.nonce);
  await client.query(queryUrl); // autoPay disabled -> payment_required
} catch (err) {
  if (err instanceof StorebackError) {
    console.error(err.errorCode, err.userMessage);
  } else {
    throw err;
  }
}
try {
  const challenge = await client.getChallenge(queryUrl);
  const proof = StorebackClient.createLocalhostSimulatedProof(challenge);
  await client.query(queryUrl, { proof });
} catch (err) {
  if (err instanceof StorebackError) {
    console.error(err.errorCode, err.userMessage); // simulated_proof_rejected
  } else {
    throw err;
  }
}
```

Set `STOREBACK_QUICKSTART_PATH=b` before running the example scripts to execute Path B after Path A.

---

## Error handling

Seller nodes now return additive `error_code` and `user_message` fields on HTTP 402, 403, 404, and 422 responses. Older nodes still work: the SDKs fall back to `detail`, `verification_error`, `error`, and HTTP status text.

```python
from storeback import StorebackClient, StorebackError

client = StorebackClient(base_url="http://127.0.0.1:8090", auto_pay=False)
try:
    client.query("empty-catalog")
except StorebackError as err:
    print(err.error_code)     # empty_vault
    print(err.user_message)   # This dataset has no live records available right now, so no payment was requested.
    print(err.status_code)    # 422
    print(err.payload)
```

```typescript
import { StorebackClient, StorebackError } from "@storeback/sdk";

const client = new StorebackClient({
  baseUrl: "http://127.0.0.1:8090",
  autoPay: false,
});
try {
  await client.query("empty-catalog");
} catch (err) {
  if (err instanceof StorebackError) {
    console.error(err.errorCode, err.userMessage, err.statusCode, err.payload);
  }
}
```

Canonical codes include `payment_required`, `underpaid`, `memo_missing`, `challenge_expired`, `proof_replayed`, `storeback_disabled`, `empty_vault`, and `resource_not_found`. The full catalog is listed in [`RFC-0402.md`](../RFC-0402.md) §6.

---

## What you just completed

- Installed the Python and TypeScript SDKs.
- Issued an unpaid `GET` and received an `HTTP 402` `X-Storeback-*` challenge.
- On Path A, retried with a localhost proof and received paid JSON.
- Learned how to catch `StorebackError` and branch on `error_code`.
