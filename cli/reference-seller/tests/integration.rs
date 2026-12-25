use serde_json::Value;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use storeback_reference_seller::announce::{
    build_announce_payload, canonical_announce_string, AnnounceInput,
};
use storeback_reference_seller::dataset::DatasetCatalog;
use storeback_reference_seller::heartbeat::build_heartbeat_payload;
use storeback_reference_seller::identity::Identity;
use storeback_reference_seller::server::{
    bind_listener, serve_listener, SellerConfig, SellerState,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

const CATALOG: &str = r#"{
  "description": "integration catalog",
  "topics": ["inventory"],
  "datasets": [
    {
      "slug": "inventory-precision-parts",
      "title": "Precision parts inventory",
      "topics": ["inventory"],
      "records": [
        { "sku": "TI-6AL-4V-BAR", "qty": 18 }
      ]
    },
    {
      "slug": "empty-catalog",
      "title": "Empty",
      "topics": ["catalog"],
      "records": []
    }
  ]
}"#;

struct TestNode {
    base: String,
    state: SellerState,
}

async fn start_node(ttl_secs: u64) -> TestNode {
    let catalog = DatasetCatalog::from_bytes(CATALOG.as_bytes()).unwrap();
    let identity = Identity::from_seed_bytes([7u8; 32]);
    let state = SellerState::new(
        SellerConfig {
            bind: "127.0.0.1".into(),
            port: 0,
            node_id: "test_node".into(),
            xrpl_address: "rTestSellerAddress1111111111111111".into(),
            base_address: "0x1111111111111111111111111111111111111111".into(),
            price_drops: 500_000,
            price_usdc_micro: 500_000,
            challenge_ttl_secs: ttl_secs,
            allow_demo_proofs: true,
            xrpl_rpc_url: "http://127.0.0.1:9".into(),
            base_rpc_url: "http://127.0.0.1:9".into(),
            digest_key: identity.digest_key(),
        },
        catalog,
    );
    let (listener, addr) = bind_listener(&state).await.unwrap();
    let serve_state = state.clone();
    tokio::spawn(async move {
        serve_listener(listener, serve_state).await.unwrap();
    });
    tokio::time::sleep(Duration::from_millis(30)).await;
    TestNode {
        base: format!("http://{addr}"),
        state,
    }
}

struct HttpResponse {
    status: u16,
    headers: Vec<(String, String)>,
    body: String,
}

impl HttpResponse {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
}

async fn http_get(url: &str, extra_headers: &[(&str, &str)]) -> HttpResponse {
    let client = reqwest::Client::new();
    let mut req = client.get(url);
    for (k, v) in extra_headers {
        req = req.header(*k, *v);
    }
    let response = req.send().await.unwrap();
    let status = response.status().as_u16();
    let headers = response
        .headers()
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_str().unwrap_or("").to_string()))
        .collect();
    let body = response.text().await.unwrap();
    HttpResponse {
        status,
        headers,
        body,
    }
}

#[tokio::test]
async fn unpaid_query_issues_402_challenge_with_csprng_nonce() {
    let node = start_node(120).await;
    let res = http_get(
        &format!(
            "{}/v1/vault/storeback/query?slug=inventory-precision-parts",
            node.base
        ),
        &[],
    )
    .await;
    assert_eq!(res.status, 402);
    assert_eq!(res.header("x-storeback-version"), Some("1.2"));
    assert_eq!(
        res.header("x-storeback-slug"),
        Some("inventory-precision-parts")
    );
    assert_eq!(res.header("x-storeback-price-drops"), Some("500000"));
    assert_eq!(res.header("x-storeback-price-usdc-micros"), Some("500000"));
    assert_eq!(
        res.header("x-storeback-recipient-xrpl"),
        Some("rTestSellerAddress1111111111111111")
    );
    let nonce = res.header("x-storeback-nonce").expect("nonce");
    assert_eq!(nonce.len(), 32);
    assert!(nonce.bytes().all(|b| b.is_ascii_hexdigit()));
    assert_ne!(nonce, "00000000000000000000000000000000");
    assert!(
        res.header("x-storeback-expires")
            .unwrap()
            .parse::<u64>()
            .unwrap()
            > 0
    );
    assert_eq!(res.header("x-storeback-digest").unwrap().len(), 64);
    assert!(res.header("x-402-version").is_none());
    assert!(res
        .header("www-authenticate")
        .unwrap()
        .contains("x402 realm="));
}

#[tokio::test]
async fn empty_dataset_returns_422_and_missing_dataset_returns_404() {
    let node = start_node(120).await;
    let empty = http_get(
        &format!("{}/v1/vault/storeback/query?slug=empty-catalog", node.base),
        &[],
    )
    .await;
    assert_eq!(empty.status, 422);
    let empty_json: Value = serde_json::from_str(&empty.body).unwrap();
    assert_eq!(empty_json["error"], "dataset_empty");
    assert_eq!(empty_json["error_code"], "empty_vault");
    assert_eq!(
        empty_json["user_message"].as_str().unwrap(),
        "This dataset has no live records available right now, so no payment was requested."
    );
    assert!(empty_json.get("data").is_none());

    let missing = http_get(
        &format!("{}/v1/vault/storeback/query?slug=does-not-exist", node.base),
        &[],
    )
    .await;
    assert_eq!(missing.status, 404);
    let missing_json: Value = serde_json::from_str(&missing.body).unwrap();
    assert_eq!(missing_json["error"], "dataset_not_found");
    assert_eq!(missing_json["error_code"], "resource_not_found");
    assert_eq!(
        missing_json["user_message"].as_str().unwrap(),
        "The requested dataset is not published on this device. Check the dataset name and try again."
    );
}

#[tokio::test]
async fn paid_query_serves_records_then_rejects_replay_and_expiry() {
    let node = start_node(2).await;
    let challenge = http_get(
        &format!(
            "{}/v1/vault/storeback/query?slug=inventory-precision-parts",
            node.base
        ),
        &[],
    )
    .await;
    assert_eq!(challenge.status, 402);
    let nonce = challenge.header("x-storeback-nonce").unwrap().to_string();
    let auth = format!("x402 tx_hash=0xDEMO_TESTTX1 nonce={nonce} chain=xrpl");

    let paid = http_get(
        &format!(
            "{}/v1/vault/storeback/query?slug=inventory-precision-parts",
            node.base
        ),
        &[("Authorization", &auth)],
    )
    .await;
    assert_eq!(paid.status, 200, "{}", paid.body);
    let paid_json: Value = serde_json::from_str(&paid.body).unwrap();
    assert_eq!(paid_json["status"], "success");
    assert_eq!(paid_json["item_count"], 1);
    assert_eq!(paid_json["data"][0]["sku"], "TI-6AL-4V-BAR");
    assert_eq!(paid_json["settlement"]["amount_drops"], 500_000);
    assert_eq!(
        node.state
            .telemetry
            .queries_served
            .load(std::sync::atomic::Ordering::SeqCst),
        1
    );

    let replay = http_get(
        &format!(
            "{}/v1/vault/storeback/query?slug=inventory-precision-parts",
            node.base
        ),
        &[("Authorization", &auth)],
    )
    .await;
    assert_eq!(replay.status, 402);
    let replay_json: Value = serde_json::from_str(&replay.body).unwrap();
    assert!(replay_json["verification_error"]
        .as_str()
        .unwrap()
        .contains("already redeemed"));
    assert_eq!(replay_json["error_code"], "proof_replayed");
    assert_eq!(
        replay_json["user_message"].as_str().unwrap(),
        "This payment has already been used. Send a new payment for a fresh request."
    );

    let fresh = http_get(
        &format!(
            "{}/v1/vault/storeback/query?slug=inventory-precision-parts",
            node.base
        ),
        &[],
    )
    .await;
    let fresh_nonce = fresh.header("x-storeback-nonce").unwrap().to_string();
    tokio::time::sleep(Duration::from_secs(3)).await;
    let expired_auth = format!("x402 tx_hash=0xDEMO_TESTTX2 nonce={fresh_nonce} chain=xrpl");
    let expired = http_get(
        &format!(
            "{}/v1/vault/storeback/query?slug=inventory-precision-parts",
            node.base
        ),
        &[("Authorization", &expired_auth)],
    )
    .await;
    assert_eq!(expired.status, 402);
    let expired_json: Value = serde_json::from_str(&expired.body).unwrap();
    assert!(expired_json["verification_error"]
        .as_str()
        .unwrap()
        .to_ascii_lowercase()
        .contains("ttl"));
    assert_eq!(expired_json["error_code"], "challenge_expired");
    assert_eq!(
        expired_json["user_message"].as_str().unwrap(),
        "This payment request has expired. Start a new request and pay with the new reference."
    );
}

#[tokio::test]
async fn paid_query_accepts_canonical_and_legacy_proof_headers() {
    let node = start_node(120).await;
    let url = format!(
        "{}/v1/vault/storeback/query?slug=inventory-precision-parts",
        node.base
    );

    let canonical_challenge = http_get(&url, &[]).await;
    let canonical_nonce = canonical_challenge
        .header("x-storeback-nonce")
        .unwrap()
        .to_string();
    let canonical_proof = format!("x402 tx_hash=0xDEMO_CANON nonce={canonical_nonce} chain=xrpl");
    let canonical_paid = http_get(&url, &[("X-Storeback-Proof", &canonical_proof)]).await;
    assert_eq!(canonical_paid.status, 200, "{}", canonical_paid.body);

    let legacy_challenge = http_get(&url, &[]).await;
    let legacy_nonce = legacy_challenge
        .header("x-storeback-nonce")
        .unwrap()
        .to_string();
    let legacy_proof = format!("x402 tx_hash=0xDEMO_LEGACY nonce={legacy_nonce} chain=xrpl");
    let legacy_paid = http_get(&url, &[("X-402-Proof", &legacy_proof)]).await;
    assert_eq!(legacy_paid.status, 200, "{}", legacy_paid.body);
}

#[tokio::test]
async fn announce_and_heartbeat_payloads_are_posted_to_relay() {
    let received: Arc<Mutex<Vec<(String, Value)>>> = Arc::new(Mutex::new(Vec::new()));
    let captured = received.clone();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let relay_addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        loop {
            let (mut socket, _) = listener.accept().await.unwrap();
            let captured = captured.clone();
            tokio::spawn(async move {
                let mut buf = vec![0u8; 16_384];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                let raw = String::from_utf8_lossy(&buf[..n]).to_string();
                let path = raw
                    .lines()
                    .next()
                    .and_then(|line| line.split_whitespace().nth(1))
                    .unwrap_or("")
                    .to_string();
                let body = raw.split("\r\n\r\n").nth(1).unwrap_or("").to_string();
                if let Ok(json) = serde_json::from_str::<Value>(&body) {
                    captured.lock().unwrap().push((path, json));
                }
                let response = "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 15\r\n\r\n{\"status\":\"ok\"}";
                let _ = socket.write_all(response.as_bytes()).await;
            });
        }
    });

    let identity = Identity::from_seed_bytes([1u8; 32]);
    let announce = build_announce_payload(
        &identity,
        AnnounceInput {
            node_id: "shop_01",
            subdomain: "shop01.node.storeback.io",
            timestamp: "1700000000",
            x402_endpoint: "http://127.0.0.1:8090/v1/vault/storeback/query",
            catalog_digest: "sha256:abcd",
            dataset_count: 1,
            topics: vec!["inventory".into()],
            pricing_drops: 500_000,
            pricing_usdc_micro: 500_000,
            description: "integration announce",
        },
    );
    let canonical = canonical_announce_string(
        &announce.node_id,
        &announce.subdomain,
        &announce.catalog_digest,
        &announce.timestamp,
    );
    assert!(Identity::verify(&announce.did, canonical.as_bytes(), &announce.signature).unwrap());

    let relay = format!("http://{relay_addr}");
    storeback_reference_seller::relay::post_announce(&relay, &announce)
        .await
        .unwrap();
    let heartbeat = build_heartbeat_payload("shop_01", 4, 2_000_000, 0);
    storeback_reference_seller::relay::post_heartbeat(&relay, &heartbeat)
        .await
        .unwrap();

    tokio::time::sleep(Duration::from_millis(50)).await;
    let got = received.lock().unwrap().clone();
    assert_eq!(got.len(), 2);
    assert_eq!(got[0].0, "/v1/storeback/directory/announce");
    assert_eq!(got[0].1["node_id"], "shop_01");
    assert_eq!(got[0].1["did"], identity.did());
    assert_eq!(got[0].1["refund_attestation"], false);
    assert_eq!(got[0].1["pricing_drops"], 500_000);
    assert_eq!(got[0].1["timestamp"], "1700000000");
    assert_eq!(got[1].0, "/v1/storeback/directory/heartbeat");
    assert_eq!(got[1].1["queries_served_delta"], 4);
    assert_eq!(got[1].1["xrpl_drops_settled_delta"], 2_000_000);
    assert_eq!(got[1].1["base_usdc_micro_settled_delta"], 0);
    assert!(got[1].1["queries_served_delta"].is_u64());
}
