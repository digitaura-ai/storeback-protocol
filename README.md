# Storeback Protocol (`RFC-0402 v1.1`)

> **Let AI agents pay per query for structured local business data over HTTP 402, XRP Ledger drops, and Base USDC — without uploading your database to a cloud marketplace.**

[![Protocol Version](https://img.shields.io/badge/protocol-RFC--0402%20v1.1-0284c7.svg)](https://storeback.org)
[![License](https://img.shields.io/badge/license-Apache%202.0-10b981.svg)](LICENSE)
[![Live Relay](https://img.shields.io/badge/relay-storeback.io-0f766e.svg)](https://storeback.io)

**Plain-English Example:** A precision machine shop runs a Storeback gatekeeper on its own workstation and charges visiting AI procurement agents **$0.50** (`500,000` XRPL drops or `500,000` micro-USDC on Base) per query to check real-time alloy stock and lead times. Raw records stay on the seller's machine; only allowlisted, privacy-scrubbed JSON is returned after settlement.

---

## 🌐 Two-Domain Architecture

| Domain | Purpose |
| :--- | :--- |
| **[storeback.org](https://storeback.org)** | Open `RFC-0402 v1.1` wire specification, client SDK quickstarts, and interactive in-browser `HTTP 402` header walkthrough (`site/`). |
| **[storeback.io](https://storeback.io)** | Live Cloudflare Anycast edge relay (`relay.storeback.io`) and public directory of active seller manifests (`site-radar/`). |

Live relay endpoints:
- Health & rail status: [`https://relay.storeback.io/v1/storeback/health`](https://relay.storeback.io/v1/storeback/health)
- Active manifest directory: [`https://relay.storeback.io/v1/storeback/directory/manifests`](https://relay.storeback.io/v1/storeback/directory/manifests)

---

## 📖 Specifications & Schemas

- [`RFC-0402.md`](RFC-0402.md) — `RFC-0402 v1.1` HTTP 402 Micropayment & Dispute Receipt Wire Specification
- [`schemas/datacatalog.json`](schemas/datacatalog.json) — Signed JSON-LD `DataCatalog` manifest & 5-Pillar TQI schema

---

## 📦 Client SDKs & Wire Crates (Install from GitHub)

> **Note on Package Registries:** Until `v1.1` multi-vendor interop testing concludes, install directly from this GitHub repository using the commands below rather than PyPI, npm, or crates.io.

### Python (`sdks/python` — `storeback` v1.1.0)
```bash
pip install "git+https://github.com/digitaura-ai/storeback-protocol.git#subdirectory=sdks/python"
# Optional for direct on-chain XRPL signing:
pip install xrpl-py
```
```python
from storeback import StorebackClient

client = StorebackClient(
    base_url="http://localhost:8090",
    xrpl_seed="sEd...",  # or pass payment_signer=lambda challenge: ...
)
data = client.query("inventory-precision-parts")
print(data)
```

### TypeScript / Node.js (`sdks/typescript` — `@storeback/sdk` v1.1.0)
```bash
npm install github:digitaura-ai/storeback-protocol
```
```typescript
import { StorebackClient } from "@storeback/sdk";

const client = new StorebackClient({
  baseUrl: "http://localhost:8090",
  paymentSigner: async (challenge) => myWalletSign(challenge),
});
const response = await client.query("inventory-precision-parts");
console.log(response);
```

### Rust (`crates/x402-engine` & `crates/safety-guards`)
```bash
cargo add --git https://github.com/digitaura-ai/storeback-protocol x402-engine
```
```rust
use x402_engine::{Drops, X402Challenge};

let challenge = X402Challenge::new_xrpl(
    "inventory-precision-parts",
    Drops(500_000),
    "rSellerWalletAddress...".into(),
);
let header_val = challenge.to_header_value();
```

---

## 📜 Attribution & License

Authored and stewarded by **Digitaura AI, Inc.** ([getdigitaura.com](https://getdigitaura.com)) · Contact: `protocol@digitaura.ai`.  
All specifications, schemas, web templates, and SDKs in this repository are released under the [Apache 2.0 License](LICENSE).
