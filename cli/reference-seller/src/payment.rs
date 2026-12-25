//! Payment proof parsing, in-memory replay protection, and settlement checks.

use crate::challenge::{challenge_expired, nonce_is_all_zeros, ChallengeStore, IssuedChallenge};
use crate::money::parse_u64_strict;
use base64::Engine;
use serde::Deserialize;
use std::collections::HashSet;
use std::net::IpAddr;
use std::sync::Mutex;
use thiserror::Error;

pub const BASE_MAINNET_USDC: &str = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const TRANSFER_TOPIC: &str = "ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PaymentChain {
    Xrpl,
    Base,
}

impl PaymentChain {
    pub fn as_str(self) -> &'static str {
        match self {
            PaymentChain::Xrpl => "xrpl",
            PaymentChain::Base => "base",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PaymentProof {
    pub chain: PaymentChain,
    pub tx_hash: String,
    pub nonce: String,
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum PaymentError {
    #[error("missing payment proof")]
    MissingProof,
    #[error("malformed payment proof: {0}")]
    Malformed(String),
    #[error("nonce is missing, unknown, or all zeros")]
    InvalidNonce,
    #[error("payment challenge TTL expired")]
    Expired,
    #[error("nonce or transaction hash was already redeemed")]
    Replay,
    #[error("challenge slug does not match requested dataset")]
    SlugMismatch,
    #[error("settlement verification failed: {0}")]
    Settlement(String),
}

#[derive(Debug, Default)]
pub struct ReplayGuard {
    nonces: Mutex<HashSet<String>>,
    tx_hashes: Mutex<HashSet<String>>,
}

impl ReplayGuard {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn seen(&self, nonce: &str, tx_hash: &str) -> bool {
        let nonce_key = nonce.to_ascii_lowercase();
        let tx_key = tx_hash.to_ascii_lowercase();
        self.nonces
            .lock()
            .expect("replay nonces")
            .contains(&nonce_key)
            || self.tx_hashes.lock().expect("replay tx").contains(&tx_key)
    }

    pub fn redeem(&self, nonce: &str, tx_hash: &str) -> Result<(), PaymentError> {
        let nonce_key = nonce.to_ascii_lowercase();
        let tx_key = tx_hash.to_ascii_lowercase();
        let mut nonces = self.nonces.lock().expect("replay nonces");
        let mut txs = self.tx_hashes.lock().expect("replay tx");
        if nonces.contains(&nonce_key) || txs.contains(&tx_key) {
            return Err(PaymentError::Replay);
        }
        nonces.insert(nonce_key);
        txs.insert(tx_key);
        Ok(())
    }
}

pub fn parse_authorization_header(header: &str) -> Result<PaymentProof, PaymentError> {
    let trimmed = header.trim();
    if !trimmed.to_ascii_lowercase().starts_with("x402") {
        return Err(PaymentError::Malformed(
            "Authorization header must start with x402".into(),
        ));
    }
    let params = trimmed[4..].trim();
    let mut tx_hash = None;
    let mut nonce = None;
    let mut chain = None;
    for token in params.split([' ', ',']) {
        let part = token.trim();
        if part.is_empty() {
            continue;
        }
        if let Some((k, v)) = part.split_once('=') {
            let value = v.trim_matches(|c| c == '"' || c == '\'');
            match k.trim().to_ascii_lowercase().as_str() {
                "tx_hash" | "txid" | "hash" => tx_hash = Some(value.to_string()),
                "nonce" => nonce = Some(value.to_string()),
                "chain" => chain = Some(value.to_string()),
                _ => {}
            }
        }
    }
    let tx_hash = tx_hash.ok_or_else(|| PaymentError::Malformed("missing tx_hash".into()))?;
    let nonce = nonce.ok_or_else(|| PaymentError::Malformed("missing nonce".into()))?;
    let chain = parse_chain(chain.as_deref(), &tx_hash);
    Ok(PaymentProof {
        chain,
        tx_hash,
        nonce,
    })
}

#[derive(Debug, Deserialize)]
struct XPaymentJson {
    chain: Option<String>,
    network: Option<String>,
    tx_hash: Option<String>,
    nonce: Option<String>,
}

pub fn parse_x_payment_header(header: &str) -> Result<PaymentProof, PaymentError> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(header.trim())
        .map_err(|e| PaymentError::Malformed(format!("invalid X-PAYMENT base64: {e}")))?;
    parse_x_payment_json(&bytes)
}

fn parse_chain(raw: Option<&str>, tx_hash: &str) -> PaymentChain {
    match raw.map(|s| s.to_ascii_lowercase()).as_deref() {
        Some("base" | "ethereum" | "evm") => PaymentChain::Base,
        Some(_) => PaymentChain::Xrpl,
        None if tx_hash.starts_with("0x") && !tx_hash.starts_with("0xDEMO_") => PaymentChain::Base,
        None => PaymentChain::Xrpl,
    }
}

pub fn parse_proof_header(header: &str) -> Result<PaymentProof, PaymentError> {
    let trimmed = header.trim();
    if trimmed.to_ascii_lowercase().starts_with("x402") {
        return parse_authorization_header(trimmed);
    }
    if trimmed.starts_with('{') {
        return parse_x_payment_json(trimmed.as_bytes());
    }
    parse_x_payment_header(trimmed)
}

fn parse_x_payment_json(bytes: &[u8]) -> Result<PaymentProof, PaymentError> {
    let parsed: XPaymentJson = serde_json::from_slice(bytes)
        .map_err(|e| PaymentError::Malformed(format!("invalid payment proof JSON: {e}")))?;
    let tx_hash = parsed
        .tx_hash
        .ok_or_else(|| PaymentError::Malformed("missing tx_hash".into()))?;
    let nonce = parsed
        .nonce
        .ok_or_else(|| PaymentError::Malformed("missing nonce".into()))?;
    let chain_raw = parsed.chain.or(parsed.network);
    Ok(PaymentProof {
        chain: parse_chain(chain_raw.as_deref(), &tx_hash),
        tx_hash,
        nonce,
    })
}

pub fn extract_proof(
    authorization: Option<&str>,
    x_payment: Option<&str>,
) -> Result<PaymentProof, PaymentError> {
    extract_proof_from_headers(authorization, x_payment, None, None, None, None)
}

/// Accepts canonical `X-Storeback-Proof` and legacy `X-402-Proof`, then
/// `X-PAYMENT` and `Authorization`. Canonical proof headers win.
pub fn extract_proof_from_headers(
    authorization: Option<&str>,
    x_payment: Option<&str>,
    storeback_proof: Option<&str>,
    legacy_proof: Option<&str>,
    storeback_nonce: Option<&str>,
    legacy_nonce: Option<&str>,
) -> Result<PaymentProof, PaymentError> {
    let mut proof = if let Some(header) = storeback_proof {
        parse_proof_header(header)?
    } else if let Some(header) = legacy_proof {
        parse_proof_header(header)?
    } else if let Some(header) = x_payment {
        parse_x_payment_header(header)?
    } else if let Some(header) = authorization {
        parse_authorization_header(header)?
    } else {
        return Err(PaymentError::MissingProof);
    };

    if proof.nonce.is_empty() {
        if let Some(nonce) = storeback_nonce.or(legacy_nonce) {
            proof.nonce = nonce.to_string();
        }
    }
    Ok(proof)
}

pub fn is_demo_proof(tx_hash: &str) -> bool {
    tx_hash.starts_with("0xDEMO_")
}

pub fn client_is_loopback(ip: Option<IpAddr>) -> bool {
    match ip {
        Some(IpAddr::V4(v4)) => v4.is_loopback(),
        Some(IpAddr::V6(v6)) => v6.is_loopback(),
        None => false,
    }
}

pub struct SettlementConfig {
    pub allow_demo_proofs: bool,
    pub xrpl_rpc_url: String,
    pub base_rpc_url: String,
}

pub async fn verify_settlement(
    proof: &PaymentProof,
    challenge: &IssuedChallenge,
    cfg: &SettlementConfig,
    client_ip: Option<IpAddr>,
) -> Result<SettledAmount, PaymentError> {
    if is_demo_proof(&proof.tx_hash) {
        if cfg.allow_demo_proofs && client_is_loopback(client_ip) {
            return Ok(match proof.chain {
                PaymentChain::Xrpl => SettledAmount::Xrpl(challenge.price_drops),
                PaymentChain::Base => SettledAmount::Base(challenge.price_usdc_micro),
            });
        }
        return Err(PaymentError::Settlement(
            "demo proofs are accepted only from loopback clients".into(),
        ));
    }

    match proof.chain {
        PaymentChain::Xrpl => {
            let drops = verify_xrpl_payment(proof, challenge, &cfg.xrpl_rpc_url).await?;
            Ok(SettledAmount::Xrpl(drops))
        }
        PaymentChain::Base => {
            let micros = verify_base_usdc_payment(proof, challenge, &cfg.base_rpc_url).await?;
            Ok(SettledAmount::Base(micros))
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SettledAmount {
    Xrpl(u64),
    Base(u64),
}

pub fn authorize_proof(
    store: &ChallengeStore,
    replay: &ReplayGuard,
    proof: &PaymentProof,
    slug: &str,
    now: u64,
) -> Result<IssuedChallenge, PaymentError> {
    if proof.nonce.is_empty() || nonce_is_all_zeros(&proof.nonce) {
        return Err(PaymentError::InvalidNonce);
    }
    if replay.seen(&proof.nonce, &proof.tx_hash) {
        return Err(PaymentError::Replay);
    }
    let challenge = store.get(&proof.nonce).ok_or(PaymentError::InvalidNonce)?;
    if challenge.slug != slug {
        return Err(PaymentError::SlugMismatch);
    }
    if challenge_expired(challenge.expires_at, now) {
        store.take(&proof.nonce);
        return Err(PaymentError::Expired);
    }
    Ok(challenge)
}

async fn verify_xrpl_payment(
    proof: &PaymentProof,
    challenge: &IssuedChallenge,
    rpc_url: &str,
) -> Result<u64, PaymentError> {
    let client = reqwest::Client::new();
    let body = serde_json::json!({
        "method": "tx",
        "params": [{ "transaction": proof.tx_hash, "binary": false }]
    });
    let response = client
        .post(rpc_url)
        .json(&body)
        .send()
        .await
        .map_err(|e| PaymentError::Settlement(format!("XRPL RPC error: {e}")))?;
    let json: serde_json::Value = response
        .json()
        .await
        .map_err(|e| PaymentError::Settlement(format!("XRPL RPC JSON error: {e}")))?;
    let result = json
        .get("result")
        .ok_or_else(|| PaymentError::Settlement("XRPL tx result missing".into()))?;
    if result.get("validated") != Some(&serde_json::Value::Bool(true)) {
        return Err(PaymentError::Settlement(
            "XRPL transaction is not validated".into(),
        ));
    }
    let tx_type = result
        .get("TransactionType")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if tx_type != "Payment" {
        return Err(PaymentError::Settlement(
            "XRPL transaction is not a Payment".into(),
        ));
    }
    let destination = result
        .get("Destination")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if destination != challenge.recipient_xrpl {
        return Err(PaymentError::Settlement(
            "XRPL destination does not match seller address".into(),
        ));
    }
    let amount = result.get("Amount").or_else(|| result.get("DeliverMax"));
    let drops = match amount {
        Some(serde_json::Value::String(s)) => parse_u64_strict(s).ok_or_else(|| {
            PaymentError::Settlement("XRPL Amount is not an integer drop quantity".into())
        })?,
        Some(serde_json::Value::Number(n)) => n.as_u64().ok_or_else(|| {
            PaymentError::Settlement("XRPL Amount is not an unsigned integer".into())
        })?,
        _ => {
            return Err(PaymentError::Settlement(
                "XRPL Amount must be integer drops".into(),
            ))
        }
    };
    if drops < challenge.price_drops {
        return Err(PaymentError::Settlement(
            "XRPL delivered drops are below the challenged price".into(),
        ));
    }
    if !xrpl_memo_contains_nonce(result, &proof.nonce) {
        return Err(PaymentError::Settlement(
            "XRPL payment memo does not reference the challenge nonce".into(),
        ));
    }
    Ok(drops)
}

fn xrpl_memo_contains_nonce(result: &serde_json::Value, nonce: &str) -> bool {
    let expected_type = hex::encode("storeback/x402".as_bytes());
    let expected_data = hex::encode(nonce.as_bytes());
    let Some(memos) = result.get("Memos").and_then(|v| v.as_array()) else {
        return false;
    };
    for memo in memos {
        let memo_type = memo
            .pointer("/Memo/MemoType")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let data = memo
            .pointer("/Memo/MemoData")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if memo_type.eq_ignore_ascii_case(&expected_type)
            && data.eq_ignore_ascii_case(&expected_data)
        {
            return true;
        }
    }
    false
}

async fn verify_base_usdc_payment(
    proof: &PaymentProof,
    challenge: &IssuedChallenge,
    rpc_url: &str,
) -> Result<u64, PaymentError> {
    let client = reqwest::Client::new();
    let body = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "eth_getTransactionReceipt",
        "params": [proof.tx_hash]
    });
    let response = client
        .post(rpc_url)
        .json(&body)
        .send()
        .await
        .map_err(|e| PaymentError::Settlement(format!("Base RPC error: {e}")))?;
    let json: serde_json::Value = response
        .json()
        .await
        .map_err(|e| PaymentError::Settlement(format!("Base RPC JSON error: {e}")))?;
    let receipt = json
        .get("result")
        .ok_or_else(|| PaymentError::Settlement("Base receipt missing".into()))?;
    if receipt.is_null() {
        return Err(PaymentError::Settlement(
            "Base transaction receipt not found".into(),
        ));
    }
    let status = receipt.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if status != "0x1" {
        return Err(PaymentError::Settlement("Base transaction failed".into()));
    }
    let logs = receipt
        .get("logs")
        .and_then(|v| v.as_array())
        .ok_or_else(|| PaymentError::Settlement("Base receipt has no logs".into()))?;

    let expected_to = normalize_eth_address(&challenge.recipient_base);
    let usdc = normalize_eth_address(BASE_MAINNET_USDC);
    let mut delivered: u64 = 0;
    for log in logs {
        let address = log
            .get("address")
            .and_then(|v| v.as_str())
            .map(normalize_eth_address)
            .unwrap_or_default();
        if address != usdc {
            continue;
        }
        let topics = log.get("topics").and_then(|v| v.as_array());
        let Some(topics) = topics else { continue };
        if topics.len() < 3 {
            continue;
        }
        let topic0 = topics[0].as_str().unwrap_or("").trim_start_matches("0x");
        if topic0.to_ascii_lowercase() != TRANSFER_TOPIC {
            continue;
        }
        let to = topic_address(topics[2].as_str().unwrap_or(""));
        if to != expected_to {
            continue;
        }
        let data = log.get("data").and_then(|v| v.as_str()).unwrap_or("0x0");
        let value = parse_hex_u64(data).ok_or_else(|| {
            PaymentError::Settlement("USDC transfer amount is not a u64 micro quantity".into())
        })?;
        delivered = delivered.saturating_add(value);
    }
    if delivered < challenge.price_usdc_micro {
        return Err(PaymentError::Settlement(
            "Base USDC delivered micro-units are below the challenged price".into(),
        ));
    }
    Ok(delivered)
}

fn normalize_eth_address(addr: &str) -> String {
    addr.trim().trim_start_matches("0x").to_ascii_lowercase()
}

fn topic_address(topic: &str) -> String {
    let hex = topic.trim_start_matches("0x");
    if hex.len() >= 40 {
        hex[hex.len() - 40..].to_ascii_lowercase()
    } else {
        hex.to_ascii_lowercase()
    }
}

fn parse_hex_u64(data: &str) -> Option<u64> {
    let hex = data.trim_start_matches("0x");
    if hex.is_empty() {
        return Some(0);
    }
    u64::from_str_radix(hex, 16).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::challenge::ChallengeStore;

    #[test]
    fn parses_authorization_and_x_payment_proofs() {
        let proof =
            parse_authorization_header("x402 tx_hash=ABCDEF0123456789 nonce=aabbccdd chain=xrpl")
                .unwrap();
        assert_eq!(proof.tx_hash, "ABCDEF0123456789");
        assert_eq!(proof.nonce, "aabbccdd");
        assert_eq!(proof.chain, PaymentChain::Xrpl);

        let payload = serde_json::json!({
            "chain": "base",
            "tx_hash": "0xabc",
            "nonce": "ffee"
        });
        let header =
            base64::engine::general_purpose::STANDARD.encode(serde_json::to_vec(&payload).unwrap());
        let parsed = parse_x_payment_header(&header).unwrap();
        assert_eq!(parsed.chain, PaymentChain::Base);
        assert_eq!(parsed.nonce, "ffee");

        let canonical = extract_proof_from_headers(
            None,
            None,
            Some("x402 tx_hash=CANON nonce=canonnonce chain=xrpl"),
            Some("x402 tx_hash=LEGACY nonce=legacynonce chain=xrpl"),
            None,
            None,
        )
        .unwrap();
        assert_eq!(canonical.tx_hash, "CANON");
        assert_eq!(canonical.nonce, "canonnonce");

        let legacy = extract_proof_from_headers(
            None,
            None,
            None,
            Some("x402 tx_hash=LEGACY nonce=legacynonce chain=xrpl"),
            None,
            None,
        )
        .unwrap();
        assert_eq!(legacy.tx_hash, "LEGACY");
    }

    #[test]
    fn rejects_unknown_expired_and_replayed_nonces() {
        let store = ChallengeStore::new(10);
        let replay = ReplayGuard::new();
        let challenge = store.issue(crate::challenge::ChallengeTerms {
            slug: "slug-a",
            price_drops: 10,
            price_usdc_micro: 10,
            recipient_xrpl: "rDest",
            recipient_base: "0xabc",
            digest_key: b"k",
            now: 100,
        });
        let proof = PaymentProof {
            chain: PaymentChain::Xrpl,
            tx_hash: "TX1".into(),
            nonce: challenge.nonce.clone(),
        };
        authorize_proof(&store, &replay, &proof, "slug-a", 105).unwrap();
        replay.redeem(&proof.nonce, &proof.tx_hash).unwrap();
        assert_eq!(
            authorize_proof(&store, &replay, &proof, "slug-a", 105).unwrap_err(),
            PaymentError::Replay
        );

        let expired = store.issue(crate::challenge::ChallengeTerms {
            slug: "slug-a",
            price_drops: 10,
            price_usdc_micro: 10,
            recipient_xrpl: "rDest",
            recipient_base: "0xabc",
            digest_key: b"k",
            now: 100,
        });
        let expired_proof = PaymentProof {
            chain: PaymentChain::Xrpl,
            tx_hash: "TX2".into(),
            nonce: expired.nonce.clone(),
        };
        assert_eq!(
            authorize_proof(&store, &ReplayGuard::new(), &expired_proof, "slug-a", 110)
                .unwrap_err(),
            PaymentError::Expired
        );

        let zeros = PaymentProof {
            chain: PaymentChain::Xrpl,
            tx_hash: "TX3".into(),
            nonce: "00000000000000000000000000000000".into(),
        };
        assert_eq!(
            authorize_proof(&store, &ReplayGuard::new(), &zeros, "slug-a", 100).unwrap_err(),
            PaymentError::InvalidNonce
        );
    }
}
