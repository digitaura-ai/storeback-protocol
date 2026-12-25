//! Public RFC-0402 additive error catalog for the reference seller.
//!
//! Responses keep legacy keys (`error`, `message`, `verification_error`) and
//! add stable `error_code` plus plain-language `user_message`.

use crate::payment::PaymentError;
use serde_json::{json, Value};

pub const STOREBACK_ERROR_CATALOG: &[(&str, &str)] = &[
    (
        "payment_required",
        "Payment is required to access this dataset. Complete the payment request and submit your payment proof.",
    ),
    (
        "challenge_expired",
        "This payment request has expired. Start a new request and pay with the new reference.",
    ),
    (
        "nonce_unknown",
        "This payment reference was not issued by this seller. Start a new request and pay with the reference it provides.",
    ),
    ("nonce_missing", "The payment proof is missing its payment reference. Include the reference from your payment request and try again."),
    (
        "nonce_consumed",
        "This payment reference has already been used. Start a new request to pay for another query.",
    ),
    (
        "nonce_resource_mismatch",
        "This payment request was issued for a different dataset or payment method. Start a new request for the dataset you want.",
    ),
    (
        "proof_replayed",
        "This payment has already been used. Send a new payment for a fresh request.",
    ),
    (
        "underpaid",
        "The payment amount is below the required price. Send a new payment for the full amount shown in the request.",
    ),
    (
        "memo_missing",
        "The XRP payment is missing its payment memo. Resend the payment with the payment reference in the memo.",
    ),
    (
        "memo_mismatch",
        "The payment memo does not match the payment reference. Resend the payment using the exact reference from your request.",
    ),
    (
        "recipient_mismatch",
        "The payment was sent to the wrong receiving address or tag. Send payment to the address listed in your request.",
    ),
    (
        "invalid_token_contract",
        "The Base payment did not use official USDC. Send official USDC on Base to the address listed in your request.",
    ),
    (
        "insufficient_confirmations",
        "The Base payment is still waiting for network confirmations. Wait a few seconds and submit the same proof again.",
    ),
    (
        "tx_not_validated",
        "The payment could not be confirmed on the network yet. Wait for it to settle and try again, or send a new payment if it failed.",
    ),
    (
        "rpc_unavailable",
        "Unable to reach the payment network to verify this payment. Check your internet connection or try again shortly.",
    ),
    (
        "simulated_proof_rejected",
        "Test or demo payments are not accepted. Send a real XRP or Base USDC payment.",
    ),
    (
        "seller_not_configured",
        "No receiving address is set for this payment method, so payments cannot be accepted yet.",
    ),
    ("empty_vault", "This dataset has no live records available right now, so no payment was requested."),
    (
        "resource_not_found",
        "The requested dataset is not published on this device. Check the dataset name and try again.",
    ),
    (
        "storeback_disabled",
        "Storeback sharing is currently turned off on this device.",
    ),
    (
        "invalid_proof_format",
        "The payment proof could not be read. Check that the transaction ID and payment reference are formatted properly and try again.",
    ),
    (
        "invalid_request",
        "The request could not be processed. Check the details and try again.",
    ),
    (
        "settlement_rejected",
        "The payment could not be verified. Start a new payment request and try again.",
    ),
];

pub fn user_message_for(error_code: &str) -> &'static str {
    STOREBACK_ERROR_CATALOG
        .iter()
        .find(|(code, _)| *code == error_code)
        .map(|(_, message)| *message)
        .unwrap_or("The payment could not be verified. Start a new payment request and try again.")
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
        assert_eq!(
            user_message_for("payment_required"),
            "Payment is required to access this dataset. Complete the payment request and submit your payment proof."
        );
        assert_eq!(
            user_message_for("empty_vault"),
            "This dataset has no live records available right now, so no payment was requested."
        );
        assert_eq!(
            user_message_for("settlement_rejected"),
            "The payment could not be verified. Start a new payment request and try again."
        );
    }

    #[test]
    fn replay_maps_to_proof_replayed() {
        let (code, legacy) = map_payment_error(&PaymentError::Replay);
        assert_eq!(code, "proof_replayed");
        assert_eq!(legacy, "nonce_replayed");
    }
}
