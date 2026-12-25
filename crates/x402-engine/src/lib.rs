//! Storeback Protocol RFC-0402 Cleanroom Engine
//!
//! Provides strongly-typed zero-float financial arithmetic (Drops, UsdcMicro),
//! RFC-0402 HTTP 402 challenge/proof serialization and deserialization,
//! HMAC-SHA256 challenge digests, and settlement types for autonomous
//! machine-to-machine knowledge vending.
//!
//! Canonical wire headers use the `X-Storeback-*` prefix.

use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::collections::HashMap;
use std::fmt;
use std::time::{SystemTime, UNIX_EPOCH};
use thiserror::Error;

type HmacSha256 = Hmac<Sha256>;

/// Canonical RFC-0402 v1.2 protocol version string.
pub const PROTOCOL_VERSION: &str = "1.2";
/// Default challenge lifetime in seconds.
pub const DEFAULT_CHALLENGE_TTL_SECS: u64 = 300;
/// Maximum challenge lifetime in seconds.
pub const MAX_CHALLENGE_TTL_SECS: u64 = 900;
/// Minimum digest HMAC key length in bytes.
pub const MIN_DIGEST_KEY_LEN: usize = 32;
/// XRPL memo type bound to Storeback settlement.
pub const XRPL_MEMO_TYPE: &str = "storeback/x402";

/// Error types for RFC-0402 protocol processing
#[derive(Debug, Error, PartialEq, Eq)]
pub enum X402Error {
    #[error("Invalid or missing RFC-0402 header: {0}")]
    InvalidHeader(String),

    #[error("Malformed payment proof: {0}")]
    MalformedProof(String),

    #[error("Financial arithmetic overflow")]
    ArithmeticOverflow,

    #[error("Invalid base64 payload: {0}")]
    Base64Error(String),

    #[error("JSON serialization error: {0}")]
    JsonError(String),

    #[error("Challenge digest error: {0}")]
    DigestError(String),

    #[error("Challenge expired")]
    ChallengeExpired,

    #[error("Nonce generation failed: {0}")]
    NonceError(String),

    #[error("Invalid amount: {0}")]
    InvalidAmount(String),

    #[error("Invalid challenge: {0}")]
    InvalidChallenge(String),
}

/// Parses a plain decimal string into integer units using `decimals` fractional digits.
/// Rejects signs, exponents, whitespace, excess precision, and overflow. No floats.
pub fn parse_decimal_units(raw: &str, decimals: u32) -> Result<u64, X402Error> {
    if raw.is_empty() {
        return Err(X402Error::InvalidAmount("amount is empty".into()));
    }
    if raw.bytes().any(|b| b.is_ascii_whitespace()) {
        return Err(X402Error::InvalidAmount(format!(
            "amount {raw:?} contains whitespace"
        )));
    }
    if raw.starts_with('-') {
        return Err(X402Error::InvalidAmount(format!(
            "amount {raw:?} is negative"
        )));
    }
    if raw.starts_with('+') {
        return Err(X402Error::InvalidAmount(format!(
            "amount {raw:?} has a sign prefix"
        )));
    }
    if raw.bytes().any(|b| b == b'e' || b == b'E') {
        return Err(X402Error::InvalidAmount(format!(
            "amount {raw:?} uses exponent notation"
        )));
    }
    if !raw.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        return Err(X402Error::InvalidAmount(format!(
            "amount {raw:?} is not a plain decimal"
        )));
    }

    let mut parts = raw.split('.');
    let whole = parts.next().unwrap_or("");
    let frac = parts.next();
    if parts.next().is_some() {
        return Err(X402Error::InvalidAmount(format!(
            "amount {raw:?} has multiple decimal points"
        )));
    }
    if whole.is_empty() && frac.is_none() {
        return Err(X402Error::InvalidAmount(format!(
            "amount {raw:?} is not a plain decimal"
        )));
    }
    if let Some(frac_str) = frac {
        if frac_str.is_empty() {
            return Err(X402Error::InvalidAmount(format!(
                "amount {raw:?} has a trailing decimal point"
            )));
        }
        if frac_str.len() as u32 > decimals {
            return Err(X402Error::InvalidAmount(format!(
                "amount {raw:?} has more than {decimals} decimal places"
            )));
        }
    }

    let whole_digits = if whole.is_empty() { "0" } else { whole };
    let whole_val = whole_digits.parse::<u64>().map_err(|_| {
        X402Error::InvalidAmount(format!("amount {raw:?} overflows u64 units"))
    })?;
    let scale = 10u64
        .checked_pow(decimals)
        .ok_or_else(|| X402Error::InvalidAmount("decimal scale overflow".into()))?;
    let mut frac_padded = frac.unwrap_or("").to_string();
    while (frac_padded.len() as u32) < decimals {
        frac_padded.push('0');
    }
    let frac_val = if frac_padded.is_empty() {
        0
    } else {
        frac_padded.parse::<u64>().map_err(|_| {
            X402Error::InvalidAmount(format!("amount {raw:?} overflows u64 units"))
        })?
    };

    whole_val
        .checked_mul(scale)
        .and_then(|scaled| scaled.checked_add(frac_val))
        .ok_or_else(|| X402Error::InvalidAmount(format!("amount {raw:?} overflows u64 units")))
}

/// Formats integer units as a decimal string with exactly `decimals` fractional digits.
pub fn format_decimal_units(units: u64, decimals: u32) -> String {
    let scale = 10u64.pow(decimals);
    format!(
        "{}.{:0width$}",
        units / scale,
        units % scale,
        width = decimals as usize
    )
}

fn validate_nonce_expiry(nonce: &str, expires_at: u64) -> Result<(), X402Error> {
    if nonce.trim().is_empty() {
        return Err(X402Error::InvalidChallenge(
            "nonce must be non-empty".into(),
        ));
    }
    if nonce.chars().all(|c| c == '0') {
        return Err(X402Error::InvalidChallenge(
            "nonce must not be all zeros".into(),
        ));
    }
    if expires_at == 0 {
        return Err(X402Error::InvalidChallenge(
            "expires_at must be non-zero".into(),
        ));
    }
    Ok(())
}

fn require_recipient(value: String, field: &str) -> Result<String, X402Error> {
    if value.trim().is_empty() {
        return Err(X402Error::InvalidChallenge(format!(
            "{field} must be non-empty"
        )));
    }
    Ok(value)
}

/// Strongly typed XRP Drops (1 XRP = 1,000,000 Drops).
/// Guaranteed zero floating-point imprecision.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct Drops(pub u64);

impl Drops {
    pub const DROPS_PER_XRP: u64 = 1_000_000;
    pub const ZERO: Self = Drops(0);

    pub fn from_drops(drops: u64) -> Self {
        Drops(drops)
    }

    pub fn as_u64(self) -> u64 {
        self.0
    }

    /// Parses an exact XRP decimal string into drops. Rejects floats' textual pitfalls.
    pub fn from_xrp_str(value: &str) -> Result<Self, X402Error> {
        parse_decimal_units(value, 6).map(Drops)
    }

    /// Formats drops as an exact 6-decimal XRP string using integer arithmetic only.
    pub fn to_xrp_string(self) -> String {
        format_decimal_units(self.0, 6)
    }

    pub fn checked_add(self, other: Self) -> Result<Self, X402Error> {
        self.0
            .checked_add(other.0)
            .map(Drops)
            .ok_or(X402Error::ArithmeticOverflow)
    }

    pub fn checked_sub(self, other: Self) -> Result<Self, X402Error> {
        self.0
            .checked_sub(other.0)
            .map(Drops)
            .ok_or(X402Error::ArithmeticOverflow)
    }
}

impl fmt::Display for Drops {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} drops ({} XRP)", self.0, self.to_xrp_string())
    }
}

/// Strongly typed USDC Micros (1 USDC = 1,000,000 Micros, 6 decimals).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct UsdcMicro(pub u64);

impl UsdcMicro {
    pub const MICROS_PER_USDC: u64 = 1_000_000;
    pub const ZERO: Self = UsdcMicro(0);

    pub fn from_micros(micros: u64) -> Self {
        UsdcMicro(micros)
    }

    pub fn as_u64(self) -> u64 {
        self.0
    }

    /// Parses an exact USDC decimal string into micro-USDC.
    pub fn from_usdc_str(value: &str) -> Result<Self, X402Error> {
        parse_decimal_units(value, 6).map(UsdcMicro)
    }

    /// Formats micro-USDC as an exact decimal string using integer arithmetic only.
    pub fn to_usdc_string(self) -> String {
        let whole = self.0 / Self::MICROS_PER_USDC;
        let frac = self.0 % Self::MICROS_PER_USDC;
        if frac % 10_000 == 0 {
            format!("{}.{:02}", whole, frac / 10_000)
        } else {
            format_decimal_units(self.0, 6)
        }
    }

    pub fn checked_add(self, other: Self) -> Result<Self, X402Error> {
        self.0
            .checked_add(other.0)
            .map(UsdcMicro)
            .ok_or(X402Error::ArithmeticOverflow)
    }

    pub fn checked_sub(self, other: Self) -> Result<Self, X402Error> {
        self.0
            .checked_sub(other.0)
            .map(UsdcMicro)
            .ok_or(X402Error::ArithmeticOverflow)
    }
}

impl fmt::Display for UsdcMicro {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{} micros (${} USDC)",
            self.0,
            self.to_usdc_string()
        )
    }
}

/// Supported payment chains for RFC-0402 settlement
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PaymentChain {
    Xrpl,
    Base,
}

impl fmt::Display for PaymentChain {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            PaymentChain::Xrpl => write!(f, "xrpl"),
            PaymentChain::Base => write!(f, "base"),
        }
    }
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Generates a 128-bit lowercase-hex challenge nonce.
pub fn generate_nonce() -> Result<String, X402Error> {
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes).map_err(|e| X402Error::NonceError(e.to_string()))?;
    Ok(hex::encode(bytes))
}

fn lookup_header(map: &HashMap<String, String>, suffix: &str) -> Option<String> {
    let canonical = format!("x-storeback-{suffix}");
    let legacy = format!("x-402-{suffix}");
    map.get(&canonical)
        .cloned()
        .or_else(|| map.get(&legacy).cloned())
}

/// RFC-0402 HTTP 402 Challenge Descriptor
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct X402Challenge {
    pub version: String,
    pub realm: String,
    pub slug: String,
    pub price_drops: Drops,
    pub price_usdc_micros: UsdcMicro,
    pub recipient_xrpl: String,
    pub recipient_base_usdc: String,
    pub nonce: String,
    pub expires_at: u64,
    pub digest: Option<String>,
}

impl X402Challenge {
    /// Creates a standard XRPL-priced RFC-0402 v1.2 challenge descriptor.
    pub fn new_xrpl(
        slug: impl Into<String>,
        price_drops: Drops,
        recipient_xrpl: impl Into<String>,
        nonce: impl Into<String>,
        expires_at: u64,
    ) -> Result<Self, X402Error> {
        let nonce = nonce.into();
        validate_nonce_expiry(&nonce, expires_at)?;
        Ok(Self {
            version: PROTOCOL_VERSION.into(),
            realm: "Storeback Sovereign Data Vending".into(),
            slug: slug.into(),
            price_drops,
            price_usdc_micros: UsdcMicro::ZERO,
            recipient_xrpl: require_recipient(recipient_xrpl.into(), "recipient_xrpl")?,
            recipient_base_usdc: String::new(),
            nonce,
            expires_at,
            digest: None,
        })
    }

    /// Creates a Base USDC-priced RFC-0402 v1.2 challenge descriptor.
    pub fn new_base(
        slug: impl Into<String>,
        price_usdc_micros: UsdcMicro,
        recipient_base_usdc: impl Into<String>,
        nonce: impl Into<String>,
        expires_at: u64,
    ) -> Result<Self, X402Error> {
        let nonce = nonce.into();
        validate_nonce_expiry(&nonce, expires_at)?;
        Ok(Self {
            version: PROTOCOL_VERSION.into(),
            realm: "Storeback Sovereign Data Vending".into(),
            slug: slug.into(),
            price_drops: Drops::ZERO,
            price_usdc_micros,
            recipient_xrpl: String::new(),
            recipient_base_usdc: require_recipient(
                recipient_base_usdc.into(),
                "recipient_base_usdc",
            )?,
            nonce,
            expires_at,
            digest: None,
        })
    }

    /// Creates an XRPL challenge with a CSPRNG nonce and explicit TTL.
    pub fn new_xrpl_with_ttl(
        slug: impl Into<String>,
        price_drops: Drops,
        recipient_xrpl: impl Into<String>,
        ttl_secs: u64,
    ) -> Result<Self, X402Error> {
        let ttl = ttl_secs.clamp(1, MAX_CHALLENGE_TTL_SECS);
        Self::new_xrpl(
            slug,
            price_drops,
            recipient_xrpl,
            generate_nonce()?,
            unix_now().saturating_add(ttl),
        )
    }

    /// Creates a dual-rail (XRPL Drops + Base USDC Micros) RFC-0402 v1.2 challenge descriptor.
    pub fn try_new_dual_rail(
        slug: impl Into<String>,
        price_drops: Drops,
        recipient_xrpl: impl Into<String>,
        price_usdc_micros: UsdcMicro,
        recipient_base_usdc: impl Into<String>,
        nonce: impl Into<String>,
        expires_at: u64,
    ) -> Result<Self, X402Error> {
        let nonce = nonce.into();
        validate_nonce_expiry(&nonce, expires_at)?;
        Ok(Self {
            version: PROTOCOL_VERSION.into(),
            realm: "Storeback Sovereign Data Vending".into(),
            slug: slug.into(),
            price_drops,
            price_usdc_micros,
            recipient_xrpl: require_recipient(recipient_xrpl.into(), "recipient_xrpl")?,
            recipient_base_usdc: require_recipient(
                recipient_base_usdc.into(),
                "recipient_base_usdc",
            )?,
            nonce,
            expires_at,
            digest: None,
        })
    }

    /// Creates a dual-rail challenge, panicking if nonce, expiry, or recipients are invalid.
    pub fn new_dual_rail(
        slug: impl Into<String>,
        price_drops: Drops,
        recipient_xrpl: impl Into<String>,
        price_usdc_micros: UsdcMicro,
        recipient_base_usdc: impl Into<String>,
        nonce: impl Into<String>,
        expires_at: u64,
    ) -> Self {
        Self::try_new_dual_rail(
            slug,
            price_drops,
            recipient_xrpl,
            price_usdc_micros,
            recipient_base_usdc,
            nonce,
            expires_at,
        )
        .expect("invalid dual-rail challenge")
    }

    /// Canonical HMAC payload defined by RFC-0402 v1.2 §3.4
    pub fn canonical_digest_payload(&self) -> String {
        format!(
            "storeback-v1.2-digest\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}",
            self.version,
            self.slug,
            self.price_drops.as_u64(),
            self.price_usdc_micros.as_u64(),
            self.recipient_xrpl,
            self.recipient_base_usdc,
            self.nonce,
            self.expires_at
        )
    }

    /// Signs `X-Storeback-Digest` with HMAC-SHA256.
    pub fn sign_digest(&mut self, key: &[u8]) -> Result<String, X402Error> {
        let digest = compute_digest_hex(key, &self.canonical_digest_payload())?;
        self.digest = Some(digest.clone());
        Ok(digest)
    }

    /// Verifies `X-Storeback-Digest` against the canonical payload.
    pub fn verify_digest(&self, key: &[u8]) -> Result<(), X402Error> {
        let expected = self
            .digest
            .as_deref()
            .ok_or_else(|| X402Error::DigestError("Missing X-Storeback-Digest".into()))?;
        let computed = compute_digest_hex(key, &self.canonical_digest_payload())?;
        if constant_time_eq(expected.as_bytes(), computed.as_bytes()) {
            Ok(())
        } else {
            Err(X402Error::DigestError("digest_mismatch".into()))
        }
    }

    /// Returns true when the challenge TTL has elapsed.
    pub fn is_expired_at(&self, now: u64) -> bool {
        self.expires_at == 0 || now >= self.expires_at
    }

    /// Formats compact WWW-Authenticate challenge header value
    pub fn to_header_value(&self) -> String {
        format!(
            "x402 realm=\"{}\", version=\"{}\", slug=\"{}\", drops=\"{}\", recipient_xrpl=\"{}\", nonce=\"{}\"",
            self.realm,
            self.version,
            self.slug,
            self.price_drops.as_u64(),
            self.recipient_xrpl,
            self.nonce
        )
    }

    /// Serializes challenge into standard HTTP response headers
    pub fn to_headers(&self) -> Vec<(String, String)> {
        let mut headers = vec![
            (
                "WWW-Authenticate".into(),
                format!("x402 realm=\"{}\"", self.realm),
            ),
            ("X-Storeback-Version".into(), self.version.clone()),
            ("X-Storeback-Slug".into(), self.slug.clone()),
            (
                "X-Storeback-Price-Drops".into(),
                self.price_drops.as_u64().to_string(),
            ),
            (
                "X-Storeback-Price-XRP".into(),
                self.price_drops.to_xrp_string(),
            ),
            (
                "X-Storeback-Price-USDC-Micros".into(),
                self.price_usdc_micros.as_u64().to_string(),
            ),
            (
                "X-Storeback-Price-USDC".into(),
                self.price_usdc_micros.to_usdc_string(),
            ),
            (
                "X-Storeback-Recipient-XRPL".into(),
                self.recipient_xrpl.clone(),
            ),
            (
                "X-Storeback-Recipient-Base-USDC".into(),
                self.recipient_base_usdc.clone(),
            ),
            ("X-Storeback-Nonce".into(), self.nonce.clone()),
            ("X-Storeback-Expires".into(), self.expires_at.to_string()),
        ];
        if let Some(ref d) = self.digest {
            headers.push(("X-Storeback-Digest".into(), d.clone()));
        }
        headers
    }

    /// Parses challenge headers from a raw HTTP response header map.
    /// Canonical `X-Storeback-*` names win; `X-402-*` aliases are accepted.
    pub fn from_headers(headers: &[(String, String)]) -> Result<Self, X402Error> {
        let mut map: HashMap<String, String> = HashMap::new();
        for (k, v) in headers {
            map.insert(k.to_lowercase(), v.clone());
        }

        let version = lookup_header(&map, "version").unwrap_or_else(|| PROTOCOL_VERSION.into());
        let slug = lookup_header(&map, "slug")
            .ok_or_else(|| X402Error::InvalidHeader("Missing X-Storeback-Slug".into()))?;

        let drops_val = lookup_header(&map, "price-drops")
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(0);

        let micros_val = lookup_header(&map, "price-usdc-micros")
            .or_else(|| lookup_header(&map, "price-usdc-micro"))
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(0);

        let recipient_xrpl = lookup_header(&map, "recipient-xrpl").unwrap_or_default();

        let recipient_base_usdc = lookup_header(&map, "recipient-base-usdc")
            .or_else(|| lookup_header(&map, "recipient-base"))
            .unwrap_or_default();

        let nonce = lookup_header(&map, "nonce")
            .ok_or_else(|| X402Error::InvalidHeader("Missing X-Storeback-Nonce".into()))?;

        let expires_at = lookup_header(&map, "expires")
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(0);

        let digest = lookup_header(&map, "digest");

        Ok(X402Challenge {
            version,
            realm: "Storeback Sovereign Data Vending".into(),
            slug,
            price_drops: Drops(drops_val),
            price_usdc_micros: UsdcMicro(micros_val),
            recipient_xrpl,
            recipient_base_usdc,
            nonce,
            expires_at,
            digest,
        })
    }
}

/// Computes lowercase hex HMAC-SHA256 for a canonical digest payload.
pub fn compute_digest_hex(key: &[u8], payload: &str) -> Result<String, X402Error> {
    if key.len() < MIN_DIGEST_KEY_LEN {
        return Err(X402Error::DigestError(format!(
            "Digest key must be at least {MIN_DIGEST_KEY_LEN} bytes"
        )));
    }
    let mut mac = HmacSha256::new_from_slice(key)
        .map_err(|e| X402Error::DigestError(e.to_string()))?;
    mac.update(payload.as_bytes());
    Ok(hex::encode(mac.finalize().into_bytes()))
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b.iter()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// UTF-8 hex encoding used for XRPL MemoType / MemoData.
pub fn utf8_hex(value: &str) -> String {
    hex::encode(value.as_bytes())
}

/// Standard Payment Proof delivered by autonomous buyers
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct X402Proof {
    pub chain: PaymentChain,
    pub tx_hash: String,
    pub nonce: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub amount_drops: Option<Drops>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub amount_usdc_micros: Option<UsdcMicro>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payer_address: Option<String>,
}

impl X402Proof {
    /// Formats proof as standard Authorization header:
    /// `Authorization: x402 tx_hash=<hex> nonce=<nonce> chain=<chain>`
    pub fn to_authorization_header(&self) -> String {
        format!(
            "x402 tx_hash={} nonce={} chain={}",
            self.tx_hash, self.nonce, self.chain
        )
    }

    /// Parses key-value pairs from `Authorization: x402 ...`
    pub fn from_authorization_header(header: &str) -> Result<Self, X402Error> {
        let trimmed = header.trim();
        if !trimmed.to_lowercase().starts_with("x402") {
            return Err(X402Error::MalformedProof(
                "Header does not start with x402".into(),
            ));
        }

        let params = trimmed[4..].trim();
        let mut map: HashMap<String, String> = HashMap::new();

        // Support key=value separated by spaces or commas
        for token in params.split([' ', ',']) {
            let part = token.trim();
            if part.is_empty() {
                continue;
            }
            if let Some((k, v)) = part.split_once('=') {
                let clean_val = v.trim_matches(|c| c == '"' || c == '\'');
                map.insert(k.trim().to_lowercase(), clean_val.to_string());
            }
        }

        let tx_hash = map
            .get("tx_hash")
            .or_else(|| map.get("txid"))
            .or_else(|| map.get("hash"))
            .cloned()
            .ok_or_else(|| X402Error::MalformedProof("Missing tx_hash in authorization".into()))?;

        let nonce = map
            .get("nonce")
            .cloned()
            .ok_or_else(|| X402Error::MalformedProof("Missing nonce in authorization".into()))?;

        let chain_str = map
            .get("chain")
            .map(|s| s.as_str())
            .unwrap_or_else(|| {
                if tx_hash.starts_with("0x") {
                    "base"
                } else {
                    "xrpl"
                }
            });

        let chain = match chain_str.to_lowercase().as_str() {
            "base" | "ethereum" | "evm" => PaymentChain::Base,
            "xrpl" => PaymentChain::Xrpl,
            other => {
                return Err(X402Error::MalformedProof(format!(
                    "unsupported_chain: {other}"
                )))
            }
        };

        Ok(X402Proof {
            chain,
            tx_hash,
            nonce,
            amount_drops: None,
            amount_usdc_micros: None,
            payer_address: map.get("payer").cloned(),
        })
    }

    /// Formats proof as base64-encoded JSON for `X-Payment` header
    pub fn to_x_payment_header(&self) -> Result<String, X402Error> {
        let json_str = serde_json::to_string(self)
            .map_err(|e| X402Error::JsonError(e.to_string()))?;
        Ok(BASE64_STANDARD.encode(json_str.as_bytes()))
    }

    /// Parses proof from base64 JSON `X-Payment` header
    pub fn from_x_payment_header(header: &str) -> Result<Self, X402Error> {
        let trimmed = header.trim();
        let bytes = BASE64_STANDARD
            .decode(trimmed)
            .map_err(|e| X402Error::Base64Error(e.to_string()))?;
        let proof: X402Proof = serde_json::from_slice(&bytes)
            .map_err(|e| X402Error::JsonError(e.to_string()))?;
        Ok(proof)
    }
}

/// Standardized Dispute Reason codes for Hardware-Attested Micro-Refunds
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DisputeReason {
    SchemaMismatch,
    PayloadCorrupted,
    TqiBelowThreshold,
    TimeoutBreach,
}

impl fmt::Display for DisputeReason {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            DisputeReason::SchemaMismatch => write!(f, "schema_mismatch"),
            DisputeReason::PayloadCorrupted => write!(f, "payload_corrupted"),
            DisputeReason::TqiBelowThreshold => write!(f, "tqi_below_threshold"),
            DisputeReason::TimeoutBreach => write!(f, "timeout_breach"),
        }
    }
}

/// Hardware-Attested Micro-Refund Receipt (sub-500ms automated dispute resolution)
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct X402RefundReceipt {
    pub refund_id: String,
    pub original_tx_hash: String,
    pub chain: PaymentChain,
    pub reason: DisputeReason,
    pub refunded_drops: Drops,
    pub refunded_usdc_micros: UsdcMicro,
    pub enclave_key_id: String,
    pub hardware_signature_hex: String,
    pub issued_at: u64,
}

impl X402RefundReceipt {
    pub fn to_headers(&self) -> Vec<(String, String)> {
        vec![
            ("X-Storeback-Refund-Id".into(), self.refund_id.clone()),
            (
                "X-Storeback-Refund-Orig-Tx".into(),
                self.original_tx_hash.clone(),
            ),
            ("X-Storeback-Refund-Chain".into(), self.chain.to_string()),
            ("X-Storeback-Refund-Reason".into(), self.reason.to_string()),
            (
                "X-Storeback-Refund-Drops".into(),
                self.refunded_drops.as_u64().to_string(),
            ),
            (
                "X-Storeback-Refund-USDC-Micros".into(),
                self.refunded_usdc_micros.as_u64().to_string(),
            ),
            (
                "X-Storeback-Enclave-Key".into(),
                self.enclave_key_id.clone(),
            ),
            (
                "X-Storeback-Hardware-Sig".into(),
                self.hardware_signature_hex.clone(),
            ),
            (
                "X-Storeback-Refund-Issued".into(),
                self.issued_at.to_string(),
            ),
        ]
    }
}

/// Machine-readable protocol error body.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProtocolError {
    pub error: String,
    pub message: String,
    pub status_code: u16,
    pub protocol: String,
}

impl ProtocolError {
    pub fn new(error: impl Into<String>, message: impl Into<String>, status_code: u16) -> Self {
        Self {
            error: error.into(),
            message: message.into(),
            status_code,
            protocol: "storeback/1.2".into(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DIGEST_KEY: &[u8] = b"0123456789abcdef0123456789abcdef";

    #[test]
    fn test_drops_arithmetic() {
        let d1 = Drops::from_drops(500_000);
        assert_eq!(d1.as_u64(), 500_000);
        assert_eq!(d1.to_xrp_string(), "0.500000");

        let d2 = Drops::from_drops(250_000);
        let sum = d1.checked_add(d2).unwrap();
        assert_eq!(sum.as_u64(), 750_000);
        assert_eq!(sum.to_xrp_string(), "0.750000");

        let diff = sum.checked_sub(d1).unwrap();
        assert_eq!(diff.as_u64(), 250_000);

        assert_eq!(d2.checked_sub(d1), Err(X402Error::ArithmeticOverflow));
    }

    #[test]
    fn test_usdc_micro_arithmetic() {
        let u1 = UsdcMicro::from_micros(100_000);
        assert_eq!(u1.as_u64(), 100_000);
        assert_eq!(u1.to_usdc_string(), "0.10");

        let u2 = UsdcMicro::from_micros(50_000);
        let sum = u1.checked_add(u2).unwrap();
        assert_eq!(sum.as_u64(), 150_000);
        assert_eq!(sum.to_usdc_string(), "0.15");
    }

    #[test]
    fn test_challenge_header_roundtrip() {
        let mut challenge = X402Challenge {
            version: "1.2".into(),
            realm: "Storeback Sovereign Data Vending".into(),
            slug: "defense-metals-2026".into(),
            price_drops: Drops(500_000),
            price_usdc_micros: UsdcMicro(100_000),
            recipient_xrpl: "rTestOperator123456789".into(),
            recipient_base_usdc: "0x1234567890abcdef1234567890abcdef12345678".into(),
            nonce: "test_nonce_abc123".into(),
            expires_at: 1760000000,
            digest: None,
        };
        challenge.sign_digest(DIGEST_KEY).unwrap();

        let headers = challenge.to_headers();
        assert!(headers.iter().any(|(k, _)| k == "X-Storeback-Slug"));
        assert!(headers
            .iter()
            .any(|(k, v)| k == "X-Storeback-Price-XRP" && v == "0.500000"));
        assert!(headers
            .iter()
            .any(|(k, v)| k == "X-Storeback-Price-USDC" && v == "0.10"));
        assert!(!headers.iter().any(|(k, _)| k.starts_with("X-402-")));
        let parsed = X402Challenge::from_headers(&headers).unwrap();

        assert_eq!(parsed.slug, challenge.slug);
        assert_eq!(parsed.price_drops, challenge.price_drops);
        assert_eq!(parsed.price_usdc_micros, challenge.price_usdc_micros);
        assert_eq!(parsed.recipient_xrpl, challenge.recipient_xrpl);
        assert_eq!(parsed.nonce, challenge.nonce);
        assert_eq!(parsed.expires_at, challenge.expires_at);
        assert_eq!(parsed.digest, challenge.digest);
        parsed.verify_digest(DIGEST_KEY).unwrap();
    }

    #[test]
    fn test_legacy_x402_header_alias_parsing() {
        let headers = vec![
            ("X-402-Version".into(), "1.1".into()),
            ("X-402-Slug".into(), "legacy-slug".into()),
            ("X-402-Price-Drops".into(), "500000".into()),
            ("X-402-Price-USDC-Micro".into(), "100000".into()),
            ("X-402-Recipient-XRPL".into(), "rLegacy".into()),
            ("X-402-Recipient-Base".into(), "0xabc".into()),
            ("X-402-Nonce".into(), "00112233445566778899aabbccddeeff".into()),
            ("X-402-Expires".into(), "1760000300".into()),
        ];
        let parsed = X402Challenge::from_headers(&headers).unwrap();
        assert_eq!(parsed.slug, "legacy-slug");
        assert_eq!(parsed.price_usdc_micros.as_u64(), 100_000);
        assert_eq!(parsed.recipient_base_usdc, "0xabc");
    }

    #[test]
    fn test_canonical_header_wins_over_legacy_alias() {
        let headers = vec![
            ("X-Storeback-Slug".into(), "canonical".into()),
            ("X-402-Slug".into(), "legacy".into()),
            (
                "X-Storeback-Nonce".into(),
                "00112233445566778899aabbccddeeff".into(),
            ),
        ];
        let parsed = X402Challenge::from_headers(&headers).unwrap();
        assert_eq!(parsed.slug, "canonical");
    }

    #[test]
    fn test_authorization_header_parsing() {
        let proof = X402Proof {
            chain: PaymentChain::Xrpl,
            tx_hash: "ABCDEF0123456789".into(),
            nonce: "nonce_4920".into(),
            amount_drops: Some(Drops(500_000)),
            amount_usdc_micros: None,
            payer_address: None,
        };

        let auth_hdr = proof.to_authorization_header();
        assert_eq!(
            auth_hdr,
            "x402 tx_hash=ABCDEF0123456789 nonce=nonce_4920 chain=xrpl"
        );

        let parsed = X402Proof::from_authorization_header(&auth_hdr).unwrap();
        assert_eq!(parsed.tx_hash, "ABCDEF0123456789");
        assert_eq!(parsed.nonce, "nonce_4920");
        assert_eq!(parsed.chain, PaymentChain::Xrpl);
    }

    #[test]
    fn test_x_payment_base64_roundtrip() {
        let proof = X402Proof {
            chain: PaymentChain::Base,
            tx_hash: "0xabcdef123456".into(),
            nonce: "nonce_base_99".into(),
            amount_drops: None,
            amount_usdc_micros: Some(UsdcMicro(100_000)),
            payer_address: Some("0xpayer123".into()),
        };

        let header = proof.to_x_payment_header().unwrap();
        let parsed = X402Proof::from_x_payment_header(&header).unwrap();
        assert_eq!(parsed, proof);
    }

    #[test]
    fn test_malformed_proof_rejection() {
        let res = X402Proof::from_authorization_header("Bearer some_jwt_token");
        assert!(res.is_err());

        let res2 = X402Proof::from_authorization_header("x402 missing_fields");
        assert!(res2.is_err());
    }

    #[test]
    fn test_hardware_attested_refund_receipt() {
        let receipt = X402RefundReceipt {
            refund_id: "rfd_001".into(),
            original_tx_hash: "0xdeadbeef1234".into(),
            chain: PaymentChain::Xrpl,
            reason: DisputeReason::SchemaMismatch,
            refunded_drops: Drops(500_000),
            refunded_usdc_micros: UsdcMicro::ZERO,
            enclave_key_id: "secp256r1_enclave_root".into(),
            hardware_signature_hex: "aabbccddeeff00112233".into(),
            issued_at: 1760000100,
        };
        let hdrs = receipt.to_headers();
        assert!(hdrs
            .iter()
            .any(|(k, v)| k == "X-Storeback-Refund-Drops" && v == "500000"));
        assert!(hdrs
            .iter()
            .any(|(k, v)| k == "X-Storeback-Refund-Reason" && v == "schema_mismatch"));
    }

    #[test]
    fn test_new_xrpl_generates_nonce_and_expiry() {
        let before = unix_now();
        let challenge = X402Challenge::new_xrpl_with_ttl(
            "inventory-precision-parts",
            Drops(500_000),
            "rStorebackNode123",
            DEFAULT_CHALLENGE_TTL_SECS,
        )
        .unwrap();
        let after = unix_now();
        assert_eq!(challenge.version, "1.2");
        assert_eq!(challenge.nonce.len(), 32);
        assert_ne!(challenge.nonce, "0000000000000000");
        assert!(challenge.expires_at >= before + DEFAULT_CHALLENGE_TTL_SECS);
        assert!(challenge.expires_at <= after + DEFAULT_CHALLENGE_TTL_SECS);
        let header_val = challenge.to_header_value();
        assert!(header_val.contains("version=\"1.2\""));
        assert!(header_val.contains("slug=\"inventory-precision-parts\""));
        assert!(header_val.contains("drops=\"500000\""));
    }

    #[test]
    fn test_from_xrp_str_and_from_usdc_str_edge_cases() {
        assert_eq!(Drops::from_xrp_str("0.5").unwrap().as_u64(), 500_000);
        assert_eq!(Drops::from_xrp_str("0.500000").unwrap().as_u64(), 500_000);
        assert_eq!(UsdcMicro::from_usdc_str("0.10").unwrap().as_u64(), 100_000);
        assert_eq!(Drops::from_xrp_str("1").unwrap().to_xrp_string(), "1.000000");

        for bad in ["-0.5", "1e-6", " 0.5", "0.5 ", "0.0000001", ""] {
            assert!(
                matches!(Drops::from_xrp_str(bad), Err(X402Error::InvalidAmount(_))),
                "expected InvalidAmount for {bad:?}"
            );
            assert!(
                matches!(
                    UsdcMicro::from_usdc_str(bad),
                    Err(X402Error::InvalidAmount(_))
                ),
                "expected InvalidAmount for {bad:?}"
            );
        }

        assert!(matches!(
            Drops::from_xrp_str("18446744073709.551616"),
            Err(X402Error::InvalidAmount(_))
        ));
        assert!(matches!(
            UsdcMicro::from_usdc_str("18446744073709.551616"),
            Err(X402Error::InvalidAmount(_))
        ));
    }

    #[test]
    fn test_invalid_challenge_validation() {
        let expires = 1_760_000_300;
        assert!(matches!(
            X402Challenge::new_xrpl("slug", Drops(1), "rRecipient", "", expires),
            Err(X402Error::InvalidChallenge(_))
        ));
        assert!(matches!(
            X402Challenge::new_xrpl("slug", Drops(1), "rRecipient", "   ", expires),
            Err(X402Error::InvalidChallenge(_))
        ));
        assert!(matches!(
            X402Challenge::new_xrpl(
                "slug",
                Drops(1),
                "rRecipient",
                "00000000000000000000000000000000",
                expires
            ),
            Err(X402Error::InvalidChallenge(_))
        ));
        assert!(matches!(
            X402Challenge::new_xrpl(
                "slug",
                Drops(1),
                "rRecipient",
                "00112233445566778899aabbccddeeff",
                0
            ),
            Err(X402Error::InvalidChallenge(_))
        ));
        assert!(matches!(
            X402Challenge::new_xrpl(
                "slug",
                Drops(1),
                "",
                "00112233445566778899aabbccddeeff",
                expires
            ),
            Err(X402Error::InvalidChallenge(_))
        ));
        assert!(matches!(
            X402Challenge::new_base(
                "slug",
                UsdcMicro(1),
                "  ",
                "00112233445566778899aabbccddeeff",
                expires
            ),
            Err(X402Error::InvalidChallenge(_))
        ));
        let challenge = X402Challenge::new_xrpl(
            "inventory-precision-parts",
            Drops(500_000),
            "rStorebackNode123",
            "00112233445566778899aabbccddeeff",
            expires,
        )
        .unwrap();
        assert_eq!(challenge.version, "1.2");
        let headers = challenge.to_headers();
        assert!(headers
            .iter()
            .any(|(k, v)| k == "X-Storeback-Price-XRP" && v == "0.500000"));
        assert!(headers
            .iter()
            .any(|(k, v)| k == "X-Storeback-Price-USDC" && v == "0.00"));
    }

    #[test]
    fn test_golden_digest_vector() {
        let challenge = X402Challenge {
            version: "1.2".into(),
            realm: "Storeback Sovereign Data Vending".into(),
            slug: "inventory-precision-parts".into(),
            price_drops: Drops(500_000),
            price_usdc_micros: UsdcMicro(500_000),
            recipient_xrpl: "rExampleSellerWalletAddress".into(),
            recipient_base_usdc: "0x000000000000000000000000000000000000dEaD".into(),
            nonce: "00112233445566778899aabbccddeeff".into(),
            expires_at: 1_760_000_300,
            digest: Some(
                "faee970db196abc3bf3db12f46ab1e967555384b6a1b020251def21ba5a11ff1".into(),
            ),
        };
        challenge.verify_digest(DIGEST_KEY).unwrap();
        assert_eq!(utf8_hex(XRPL_MEMO_TYPE), "73746f72656261636b2f78343032");
        assert_eq!(
            utf8_hex(&challenge.nonce),
            "3030313132323333343435353636373738383939616162626363646465656666"
        );
    }

    #[test]
    fn test_expired_challenge() {
        let challenge = X402Challenge::new_dual_rail(
            "inventory-precision-parts",
            Drops(500_000),
            "rExample",
            UsdcMicro(500_000),
            "0xdead",
            "00112233445566778899aabbccddeeff",
            1_760_000_300,
        );
        assert!(challenge.is_expired_at(1_760_000_300));
        assert!(!challenge.is_expired_at(1_760_000_299));
    }
}
