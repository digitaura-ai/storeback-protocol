# Storeback

> **Get paid when AI uses your business data — without ever uploading your private files to the cloud.**

[![Protocol Version](https://img.shields.io/badge/protocol-RFC--0402%20v1.2-0284c7.svg)](https://storeback.org)
[![License](https://img.shields.io/badge/license-Apache%202.0-10b981.svg)](LICENSE)
[![Live Relay](https://img.shields.io/badge/relay-storeback.io-0f766e.svg)](https://storeback.io)

**How it works in plain English:** Storeback is an automatic vending machine at your office door. A business runs Storeback on its own computer and charges visiting AI software **$0.50 (or €0.25)** per question to check live stock, song rights, or research. Payment settles in 3 seconds, private files never leave the building, and only safe, approved answers are sent back.

**Start here:** [`docs/QUICKSTART.md`](docs/QUICKSTART.md) — install the Python and TypeScript SDKs and complete a first HTTP 402 `X-Storeback-*` handshake in under 10 minutes.

---

## Two-Domain Architecture

| Domain | Purpose |
| :--- | :--- |
| **[storeback.org](https://storeback.org)** | Open `RFC-0402 v1.2` wire specification, client SDK quickstarts, and interactive in-browser `HTTP 402` header walkthrough (`site/`). |
| **[storeback.io](https://storeback.io)** | Live Cloudflare Anycast edge relay (`relay.storeback.io`) and public directory of active seller manifests (`site-radar/`). |

Live relay endpoints:
- Health & rail status: [`https://relay.storeback.io/v1/storeback/health`](https://relay.storeback.io/v1/storeback/health)
- Active manifest directory: [`https://relay.storeback.io/v1/storeback/directory/manifests`](https://relay.storeback.io/v1/storeback/directory/manifests)
- Public demo query (`node_digitaura_demo_01`): [`https://demo.storeback.io/v1/vault/storeback/query`](https://demo.storeback.io/v1/vault/storeback/query)

Public specification artifacts (also served from `site/`):
- Spec: [`https://storeback.org/RFC-0402.md`](https://storeback.org/RFC-0402.md)
- License: [`https://storeback.org/LICENSE`](https://storeback.org/LICENSE)
- JSON-LD context: [`https://storeback.org/schemas/v1`](https://storeback.org/schemas/v1)
- DataCatalog schema: [`https://storeback.org/schemas/datacatalog.json`](https://storeback.org/schemas/datacatalog.json)
- Agent discovery (`storeback.org`): [`https://storeback.org/llms.txt`](https://storeback.org/llms.txt) and [`https://storeback.org/.well-known/storeback.json`](https://storeback.org/.well-known/storeback.json)
- Agent discovery (`storeback.io`): [`https://storeback.io/llms.txt`](https://storeback.io/llms.txt) and [`https://storeback.io/.well-known/storeback.json`](https://storeback.io/.well-known/storeback.json)

---

## Specifications & Schemas

- [`docs/QUICKSTART.md`](docs/QUICKSTART.md) — Python and TypeScript handshake in under 10 minutes
- [`docs/RELEASE_CHECKLIST.md`](docs/RELEASE_CHECKLIST.md) — npm, PyPI, and crates.io dry-run and publish checklist
- [`RFC-0402.md`](RFC-0402.md) — `RFC-0402 v1.2` HTTP 402 Micropayment & Dispute Receipt Wire Specification (`X-Storeback-*` headers)
- [`schemas/openapi-3.1.yaml`](schemas/openapi-3.1.yaml) — OpenAPI 3.1 contract for query, proof retry, and refund endpoints
- [`spec/golden-vectors.json`](spec/golden-vectors.json) — Machine-readable challenge, proof, digest, and error vectors
- [`schemas/datacatalog.json`](schemas/datacatalog.json) — Signed JSON-LD `DataCatalog` manifest with integer-only pricing
- [`schemas/well-known-storeback.schema.json`](schemas/well-known-storeback.schema.json) — JSON Schema for `/.well-known/storeback.json`
- [`site/schemas/v1`](site/schemas/v1) — JSON-LD `@context` document for `https://storeback.org/schemas/v1`
- [`site/llms.txt`](site/llms.txt) / [`site-radar/llms.txt`](site-radar/llms.txt) — Agent-readable protocol overview served at `/llms.txt`

Canonical challenge headers use the `X-Storeback-*` prefix, including `X-Storeback-Nonce`, `X-Storeback-Expires`, and HMAC-SHA256 `X-Storeback-Digest`.

---

## Client SDKs & Wire Crates (Install from GitHub)

> **Note on Package Registries:** Until `v1.2` multi-vendor interop testing concludes, install directly from this GitHub repository using the commands below rather than PyPI, npm, or crates.io.

### Python (`sdks/python` — `storeback` v1.2.0)
```bash
pip install "git+https://github.com/digitaura-ai/storeback-protocol.git#subdirectory=sdks/python"
# Optional for direct on-chain XRPL signing:
pip install xrpl-py
```
```python
from storeback import StorebackClient

client = StorebackClient(
    base_url="http://localhost:8090",
    query_path="/v1/storeback/query",
    xrpl_seed="sEd...",  # or pass payment_signer=lambda challenge: ...
)
data = client.query("inventory-precision-parts")
print(data)
```

### TypeScript / Node.js (`sdks/typescript` — `@storeback/sdk` v1.2.0)
```bash
npm install github:digitaura-ai/storeback-protocol
```
```typescript
import { StorebackClient } from "@storeback/sdk";

const client = new StorebackClient({
  baseUrl: "http://localhost:8090",
  queryPath: "/v1/storeback/query",
  paymentSigner: async (challenge) => myWalletSign(challenge),
});
const response = await client.query("inventory-precision-parts");
console.log(response);
```

### Rust (`crates/x402-engine`)
```bash
cargo add --git https://github.com/digitaura-ai/storeback-protocol x402-engine
```
```rust
use x402_engine::{generate_nonce, Drops, X402Challenge};

let nonce = generate_nonce().expect("csprng nonce");
let expires_at = 1_760_000_300;
let challenge = X402Challenge::new_xrpl(
    "inventory-precision-parts",
    Drops(500_000),
    "rSellerWalletAddress...",
    nonce,
    expires_at,
).expect("valid challenge");
let header_val = challenge.to_header_value();
```

Default query and manifest paths are `/v1/storeback/query` and `/v1/storeback/manifest`. Both SDKs accept configured paths or a full endpoint URL.

---

## Tests

```bash
cargo test --workspace
python3 -m unittest discover -s sdks/python/tests -v
cd sdks/typescript && npm install && npm test
node scripts/check-site-js.mjs
```

---

## Attribution & License

Authored and stewarded by **Digitaura, Inc.** ([getdigitaura.com](https://getdigitaura.com)) · Contact: `protocol@digitaura.ai`.  
All specifications, schemas, web templates, and SDKs in this repository are released under the [Apache 2.0 License](LICENSE).
