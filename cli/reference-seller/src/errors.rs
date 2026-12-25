//! Public RFC-0402 additive error catalog for the reference seller.
//!
//! Responses keep legacy keys (`error`, `message`, `verification_error`) and
//! add stable `error_code` plus plain-language `user_message`.

use crate::payment::PaymentError;
use serde_json::{json, Value};

pub const STOREBACK_ERROR_CATALOG: &[(&str, &str)] = &[
    (
        "payment_required",
        "Payment is required before this dataset can be returned.",
    ),
    (
        "challenge_expired",
        "This payment challenge has expired. Request a new challenge and try again.",
    ),
    (
        "nonce_unknown",
        "The payment nonce is not recognized by this seller.",
    ),
    ("nonce_missing", "The payment proof is missing a nonce."),
    (
        "nonce_consumed",
        "This payment nonce has already been used.",
    ),
    (
        "nonce_resource_mismatch",
        "This payment nonce was issued for a different dataset.",
    ),
    (
        "proof_replayed",
        "This payment proof has already been redeemed.",
    ),
    (
        "underpaid",
        "The payment amount is below the challenged price.",
    ),
    (
        "memo_missing",
        "The XRPL payment is missing the required Storeback memo.",
    ),
    (
        "memo_mismatch",
        "The XRPL memo does not match the challenge nonce.",
    ),
    (
        "recipient_mismatch",
        "The payment was sent to the wrong recipient address.",
    ),
    (
        "invalid_token_contract",
        "The token contract is not the expected USDC contract.",
    ),
    (
        "insufficient_confirmations",
        "The payment does not yet have enough confirmations.",
    ),
    (
        "tx_not_validated",
        "The transaction has not been validated on-chain.",
    ),
    (
        "rpc_unavailable",
        "The settlement network is temporarily unavailable. Try again shortly.",
    ),
    (
        "simulated_proof_rejected",
        "Simulated demo proofs are not accepted by this seller.",
    ),
    (
        "seller_not_configured",
        "This seller is not fully configured to accept payments.",
    ),
    ("empty_vault", "This dataset has no records to return."),
    (
        "resource_not_found",
        "The requested dataset was not found.",
    ),
    (
        "storeback_disabled",
        "Storeback queries are disabled on this node.",
    ),
    (
        "invalid_proof_format",
        "The payment proof is malformed.",
    ),
    (
        "invalid_request",
        "The request is missing required fields or is malformed.",
    ),
    (
        "settlement_rejected",
        "The payment could not be verified.",
    ),
];

pub fn user_message_for(error_code: &str) -> &'static str {
    STOREBACK_ERROR_CATALOG
        .iter()
        .find(|(code, _)| *code == error_code)
        .map(|(_, message)| *message)
        .unwrap_or("The payment could not be verified.")
}

pub fn catalog_error_body(
    status_code: u16,
    legacy_error: &str,
    error_code: &str,
    slug: &str,
    detail: &str,
) -> Value {
    json!({
        "status": "error",
        "error": legacy_error,
        "error_code": error_code,
        "user_message": user_message_for(error_code),
        "detail": detail,
        "message": detail,
        "resource_slug": slug,
        "status_code": status_code,
        "protocol": "storeback/1.2"
    })
}

pub fn payment_required_body(slug: &str) -> Value {
    json!({
        "status": "payment_required",
        "resource_slug": slug,
        "error": "payment_required",
        "error_code": "payment_required",
        "user_message": user_message_for("payment_required"),
        "status_code": 402,
        "protocol": "storeback/1.2"
    })
}

pub fn payment_failure_body(slug: &str, err: &PaymentError) -> Value {
    let (error_code, legacy_error) = map_payment_error(err);
    let detail = err.to_string();
    json!({
        "status": "payment_required",
        "resource_slug": slug,
        "error": legacy_error,
        "error_code": error_code,
        "user_message": user_message_for(error_code),
        "detail": detail,
        "verification_error": detail,
        "status_code": 402,
        "protocol": "storeback/1.2"
    })
}

pub fn map_payment_error(err: &PaymentError) -> (&'static str, &'static str) {
    match err {
        PaymentError::MissingProof => ("nonce_missing", "invalid_proof"),
        PaymentError::Malformed(_) => ("invalid_proof_format", "invalid_proof"),
        PaymentError::InvalidNonce => ("nonce_unknown", "nonce_mismatch"),
        PaymentError::Expired => ("challenge_expired", "challenge_expired"),
        PaymentError::Replay => ("proof_replayed", "nonce_replayed"),
        PaymentError::SlugMismatch => ("nonce_resource_mismatch", "nonce_mismatch"),
        PaymentError::Settlement(detail) => (map_settlement_detail(detail), "settlement_rejected"),
    }
}

fn map_settlement_detail(detail: &str) -> &'static str {
    let lowered = detail.to_ascii_lowercase();
    if lowered.contains("demo proof") {
        "simulated_proof_rejected"
    } else if lowered.contains("rpc") {
        "rpc_unavailable"
    } else if lowered.contains("not validated") || lowered.contains("receipt not found") {
        "tx_not_validated"
    } else if lowered.contains("destination does not match") {
        "recipient_mismatch"
    } else if lowered.contains("below the challenged") {
        "underpaid"
    } else if lowered.contains("memo") {
        if lowered.contains("missing") || lowered.contains("no memo") {
            "memo_missing"
        } else {
            "memo_mismatch"
        }
    } else if lowered.contains("usdc") && lowered.contains("contract") {
        "invalid_token_contract"
    } else {
        "settlement_rejected"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_has_23_stable_codes() {
        assert_eq!(STOREBACK_ERROR_CATALOG.len(), 23);
        let mut codes: Vec<_> = STOREBACK_ERROR_CATALOG.iter().map(|(c, _)| *c).collect();
        codes.sort_unstable();
        codes.dedup();
        assert_eq!(codes.len(), 23);
    }

    #[test]
    fn replay_maps_to_proof_replayed() {
        let (code, legacy) = map_payment_error(&PaymentError::Replay);
        assert_eq!(code, "proof_replayed");
        assert_eq!(legacy, "nonce_replayed");
    }
}
