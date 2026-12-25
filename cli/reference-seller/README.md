# Storeback Reference Seller CLI

Minimal Apache-2.0 seller node for the public Storeback directory and RFC-0402 v1.2 HTTP 402 paid queries.

This crate generates its own Ed25519 `did:key` identity, announces a signed manifest to a configurable relay, heartbeats integer telemetry, and serves `GET /v1/vault/storeback/query?slug=...`. Empty or missing datasets return HTTP 404/422. Paying buyers never receive synthetic fallback records.

## Quickstart

```bash
cd cli/reference-seller
cargo run --release -- \
  --port 8090 \
  --relay-url https://relay.storeback.io \
  --node-id shop_01 \
  --subdomain shop01.node.storeback.io \
  --xrpl-address rYourClassicAddressHereXXXXXXXXXXX \
  --base-address 0xYourBaseUsdcAddressHere0000000000000001 \
  --price-drops 500000 \
  --dataset-file fixtures/sample-dataset.json \
  --keyfile ./seller-identity.json \
  --announce-once
```

The process prints the node `did:key`, announces once, then serves paid queries. Persist `--keyfile`; if it is omitted the identity is ephemeral and exists only for that process.

### Useful flags

| Flag | Default | Purpose |
| :--- | :--- | :--- |
| `--port` | `8090` | Paid-query listen port |
| `--relay-url` | `https://relay.storeback.io` | Directory relay base URL |
| `--node-id` | `reference_seller_01` | Directory node id |
| `--subdomain` | `reference.node.storeback.io` | Directory subdomain |
| `--xrpl-address` | placeholder | XRPL settlement address |
| `--base-address` | placeholder | Base USDC settlement address |
| `--price-drops` | `500000` | Integer XRPL drops per query |
| `--dataset-file` | `fixtures/sample-dataset.json` | Local JSON catalog |
| `--announce-once` | off | Announce at startup, then serve |
| `--no-announce` | off | Serve locally with no relay traffic |
| `--keyfile` | none | Load or create the Ed25519 identity |
| `--price-usdc-micro` | same as `--price-drops` | Integer Base micro-USDC price |
| `--allow-demo-proofs` | auto on loopback | Accept `0xDEMO_` proofs from localhost benches |

`--no-announce` is the right mode for offline tests:

```bash
cargo run -- --no-announce --dataset-file fixtures/sample-dataset.json --keyfile ./seller-identity.json
```

## Protocol behavior

1. **Identity.** Public keys are encoded as `did:key:z...` with multicodec prefix `0xed 0x01` and base58btc.
2. **Announce.** `POST /v1/storeback/directory/announce` signs  
   `${node_id}|${subdomain}|${catalog_digest}|${timestamp}`  
   with Ed25519 and sends the signed directory payload (`refund_attestation` is `false`).
3. **Heartbeat.** `POST /v1/storeback/directory/heartbeat` reports unsigned integer deltas: `queries_served_delta`, `xrpl_drops_settled_delta`, `base_usdc_micro_settled_delta`.
4. **Paid query.** Unpaid requests receive HTTP 402 with canonical `X-Storeback-*` headers (`X-Storeback-Version: 1.2`, nonce, expiry, HMAC digest). Incoming proofs may use `Authorization`, `X-PAYMENT`, canonical `X-Storeback-Proof`, or legacy `X-402-Proof` / `X-402-*` aliases. Replayed nonces or transaction hashes are rejected. Amounts stay in integer drops / micro-USDC.

Probe a local node:

```bash
curl -i "http://127.0.0.1:8090/v1/vault/storeback/query?slug=inventory-precision-parts"
curl -i "http://127.0.0.1:8090/v1/vault/storeback/query?slug=empty-catalog"
```

## Tests

```bash
cargo test --manifest-path cli/reference-seller/Cargo.toml
```

## License

Apache-2.0. See the repository `LICENSE` file.
