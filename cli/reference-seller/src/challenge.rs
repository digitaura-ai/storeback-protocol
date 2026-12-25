//! RFC-0402 HTTP 402 challenge issuance, CSPRNG nonces, TTL, and HMAC digest.

use crate::money::{format_usdc_from_micro, format_xrp_from_drops};
use hmac::{Hmac, Mac};
use rand::RngCore;
use sha2::Sha256;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

type HmacSha256 = Hmac<Sha256>;

pub const PROTOCOL_VERSION: &str = "1.2";
pub const DEFAULT_TTL_SECS: u64 = 300;
pub const MAX_TTL_SECS: u64 = 900;
pub const REALM: &str = "Storeback Sovereign Data Vending";

#[derive(Debug, Clone)]
pub struct IssuedChallenge {
    pub slug: String,
    pub nonce: String,
    pub expires_at: u64,
    pub price_drops: u64,
    pub price_usdc_micro: u64,
    pub recipient_xrpl: String,
    pub recipient_base: String,
    pub digest: String,
}

#[derive(Debug, Clone, Copy)]
pub struct ChallengeTerms<'a> {
    pub slug: &'a str,
    pub price_drops: u64,
    pub price_usdc_micro: u64,
    pub recipient_xrpl: &'a str,
    pub recipient_base: &'a str,
    pub digest_key: &'a [u8],
    pub now: u64,
}

#[derive(Debug)]
pub struct ChallengeStore {
    ttl_secs: u64,
    inner: Mutex<HashMap<String, IssuedChallenge>>,
}

impl ChallengeStore {
    pub fn new(ttl_secs: u64) -> Self {
        Self {
            ttl_secs: clamp_ttl(ttl_secs),
            inner: Mutex::new(HashMap::new()),
        }
    }

    pub fn ttl_secs(&self) -> u64 {
        self.ttl_secs
    }

    pub fn issue(&self, terms: ChallengeTerms<'_>) -> IssuedChallenge {
        let nonce = generate_nonce();
        let expires_at = terms.now.saturating_add(self.ttl_secs);
        let digest = compute_digest(&terms, &nonce, expires_at);
        let challenge = IssuedChallenge {
            slug: terms.slug.to_string(),
            nonce: nonce.clone(),
            expires_at,
            price_drops: terms.price_drops,
            price_usdc_micro: terms.price_usdc_micro,
            recipient_xrpl: terms.recipient_xrpl.to_string(),
            recipient_base: terms.recipient_base.to_string(),
            digest,
        };
        self.inner
            .lock()
            .expect("challenge store")
            .insert(nonce, challenge.clone());
        challenge
    }

    pub fn get(&self, nonce: &str) -> Option<IssuedChallenge> {
        self.inner
            .lock()
            .expect("challenge store")
            .get(nonce)
            .cloned()
    }

    pub fn take(&self, nonce: &str) -> Option<IssuedChallenge> {
        self.inner.lock().expect("challenge store").remove(nonce)
    }
}

pub fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 16-byte CSPRNG nonce, hex-encoded. Regenerates in the vanishingly unlikely
/// all-zero case so challenges never advertise a zero nonce.
pub fn generate_nonce() -> String {
    loop {
        let mut bytes = [0u8; 16];
        rand::rngs::OsRng.fill_bytes(&mut bytes);
        if bytes.iter().any(|b| *b != 0) {
            return hex::encode(bytes);
        }
    }
}

pub fn nonce_is_all_zeros(nonce: &str) -> bool {
    !nonce.is_empty() && nonce.bytes().all(|b| b == b'0')
}

pub fn challenge_expired(expires_at: u64, now: u64) -> bool {
    now >= expires_at
}

pub fn clamp_ttl(ttl_secs: u64) -> u64 {
    if ttl_secs == 0 {
        DEFAULT_TTL_SECS
    } else {
        ttl_secs.min(MAX_TTL_SECS)
    }
}

/// RFC-0402 v1.2 §3.4 canonical HMAC payload.
pub fn canonical_digest_payload(
    slug: &str,
    price_drops: u64,
    price_usdc_micro: u64,
    recipient_xrpl: &str,
    recipient_base: &str,
    nonce: &str,
    expires_at: u64,
) -> String {
    format!(
        "storeback-v1.2-digest\n{PROTOCOL_VERSION}\n{slug}\n{price_drops}\n{price_usdc_micro}\n{recipient_xrpl}\n{recipient_base}\n{nonce}\n{expires_at}"
    )
}

pub fn compute_digest(terms: &ChallengeTerms<'_>, nonce: &str, expires_at: u64) -> String {
    let canonical = canonical_digest_payload(
        terms.slug,
        terms.price_drops,
        terms.price_usdc_micro,
        terms.recipient_xrpl,
        terms.recipient_base,
        nonce,
        expires_at,
    );
    let mut mac = HmacSha256::new_from_slice(terms.digest_key).expect("HMAC key");
    mac.update(canonical.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

pub fn challenge_headers(challenge: &IssuedChallenge) -> Vec<(String, String)> {
    vec![
        ("WWW-Authenticate".into(), format!("x402 realm=\"{REALM}\"")),
        ("X-Storeback-Version".into(), PROTOCOL_VERSION.into()),
        ("X-Storeback-Slug".into(), challenge.slug.clone()),
        (
            "X-Storeback-Price-Drops".into(),
            challenge.price_drops.to_string(),
        ),
        (
            "X-Storeback-Price-XRP".into(),
            format_xrp_from_drops(challenge.price_drops),
        ),
        (
            "X-Storeback-Price-USDC-Micros".into(),
            challenge.price_usdc_micro.to_string(),
        ),
        (
            "X-Storeback-Price-USDC".into(),
            format_usdc_from_micro(challenge.price_usdc_micro),
        ),
        (
            "X-Storeback-Recipient-XRPL".into(),
            challenge.recipient_xrpl.clone(),
        ),
        (
            "X-Storeback-Recipient-Base-USDC".into(),
            challenge.recipient_base.clone(),
        ),
        ("X-Storeback-Nonce".into(), challenge.nonce.clone()),
        (
            "X-Storeback-Expires".into(),
            challenge.expires_at.to_string(),
        ),
        ("X-Storeback-Digest".into(), challenge.digest.clone()),
    ]
}

/// Canonical `X-Storeback-*` wins; legacy `X-402-*` aliases are accepted.
pub fn lookup_request_header<'a>(
    headers: &'a [(String, String)],
    suffix: &str,
) -> Option<&'a str> {
    let canonical = format!("x-storeback-{suffix}");
    let legacy = format!("x-402-{suffix}");
    headers
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case(&canonical))
        .or_else(|| {
            headers
                .iter()
                .find(|(name, _)| name.eq_ignore_ascii_case(&legacy))
        })
        .map(|(_, value)| value.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nonce_is_csprng_hex_and_never_all_zeros() {
        let a = generate_nonce();
        let b = generate_nonce();
        assert_eq!(a.len(), 32);
        assert!(a.bytes().all(|c| c.is_ascii_hexdigit()));
        assert!(!nonce_is_all_zeros(&a));
        assert_ne!(a, "00000000000000000000000000000000");
        assert_ne!(a, b);
        assert!(nonce_is_all_zeros("0000000000000000"));
        assert!(nonce_is_all_zeros("0000"));
        assert!(!nonce_is_all_zeros("0001"));
    }

    #[test]
    fn ttl_is_strict() {
        assert!(!challenge_expired(100, 99));
        assert!(challenge_expired(100, 100));
        assert!(challenge_expired(100, 101));
    }

    #[test]
    fn issued_challenge_headers_include_canonical_storeback_fields() {
        let store = ChallengeStore::new(30);
        let challenge = store.issue(ChallengeTerms {
            slug: "inventory-precision-parts",
            price_drops: 500_000,
            price_usdc_micro: 500_000,
            recipient_xrpl: "rSellerExampleAddress111111111111111",
            recipient_base: "0x1111111111111111111111111111111111111111",
            digest_key: b"digest-key-not-a-wallet-secret-00",
            now: 1_700_000_000,
        });
        assert_eq!(challenge.expires_at, 1_700_000_030);
        assert!(!nonce_is_all_zeros(&challenge.nonce));
        let headers = challenge_headers(&challenge);
        let map: HashMap<_, _> = headers.into_iter().collect();
        assert_eq!(map["X-Storeback-Version"], "1.2");
        assert_eq!(map["X-Storeback-Slug"], "inventory-precision-parts");
        assert_eq!(map["X-Storeback-Price-Drops"], "500000");
        assert_eq!(map["X-Storeback-Price-XRP"], "0.500000");
        assert_eq!(map["X-Storeback-Price-USDC-Micros"], "500000");
        assert_eq!(map["X-Storeback-Nonce"], challenge.nonce);
        assert_eq!(map["X-Storeback-Expires"], "1700000030");
        assert_eq!(map["X-Storeback-Digest"].len(), 64);
        assert!(map["WWW-Authenticate"].starts_with("x402 realm="));
        assert!(!map.keys().any(|name| name.starts_with("X-402-")));
    }

    #[test]
    fn digest_matches_rfc0402_v12_golden_vector() {
        let terms = ChallengeTerms {
            slug: "inventory-precision-parts",
            price_drops: 500_000,
            price_usdc_micro: 500_000,
            recipient_xrpl: "rExampleSellerWalletAddress",
            recipient_base: "0x000000000000000000000000000000000000dEaD",
            digest_key: b"0123456789abcdef0123456789abcdef",
            now: 1_760_000_000,
        };
        let digest = compute_digest(&terms, "00112233445566778899aabbccddeeff", 1_760_000_300);
        assert_eq!(
            digest,
            "faee970db196abc3bf3db12f46ab1e967555384b6a1b020251def21ba5a11ff1"
        );
    }

    #[test]
    fn canonical_request_header_wins_over_legacy_alias() {
        let headers = vec![
            ("X-Storeback-Nonce".into(), "canonical-nonce".into()),
            ("X-402-Nonce".into(), "legacy-nonce".into()),
        ];
        assert_eq!(
            lookup_request_header(&headers, "nonce"),
            Some("canonical-nonce")
        );
        let legacy_only = vec![("X-402-Nonce".into(), "legacy-nonce".into())];
        assert_eq!(
            lookup_request_header(&legacy_only, "nonce"),
            Some("legacy-nonce")
        );
    }
}
