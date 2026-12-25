"""
Structured Storeback protocol errors (RFC-0402 additive error catalog).

Newer seller nodes return stable `error_code` and plain-language `user_message`
fields alongside legacy keys (`error`, `detail`, `verification_error`, `message`).
This module parses both shapes so clients can branch on `error_code`.
"""

from __future__ import annotations

import json
from typing import Any, Dict, Mapping, Optional, Tuple, Union

try:
    from typing import Literal
except ImportError:  # pragma: no cover
    from typing_extensions import Literal  # type: ignore


STOREBACK_ERROR_CODES: Tuple[str, ...] = (
    "payment_required",
    "challenge_expired",
    "nonce_unknown",
    "nonce_missing",
    "nonce_consumed",
    "nonce_resource_mismatch",
    "proof_replayed",
    "underpaid",
    "memo_missing",
    "memo_mismatch",
    "recipient_mismatch",
    "invalid_token_contract",
    "insufficient_confirmations",
    "tx_not_validated",
    "rpc_unavailable",
    "simulated_proof_rejected",
    "seller_not_configured",
    "empty_vault",
    "resource_not_found",
    "storeback_disabled",
    "invalid_proof_format",
    "invalid_request",
    "settlement_rejected",
)

StorebackErrorCode = Literal[
    "payment_required",
    "challenge_expired",
    "nonce_unknown",
    "nonce_missing",
    "nonce_consumed",
    "nonce_resource_mismatch",
    "proof_replayed",
    "underpaid",
    "memo_missing",
    "memo_mismatch",
    "recipient_mismatch",
    "invalid_token_contract",
    "insufficient_confirmations",
    "tx_not_validated",
    "rpc_unavailable",
    "simulated_proof_rejected",
    "seller_not_configured",
    "empty_vault",
    "resource_not_found",
    "storeback_disabled",
    "invalid_proof_format",
    "invalid_request",
    "settlement_rejected",
]

DEFAULT_USER_MESSAGES: Dict[str, str] = {
    "payment_required": "Payment is required to access this dataset. Complete the payment request and submit your payment proof.",
    "challenge_expired": "This payment request has expired. Start a new request and pay with the new reference.",
    "nonce_unknown": "This payment reference was not issued by this seller. Start a new request and pay with the reference it provides.",
    "nonce_missing": "The payment proof is missing its payment reference. Include the reference from your payment request and try again.",
    "nonce_consumed": "This payment reference has already been used. Start a new request to pay for another query.",
    "nonce_resource_mismatch": "This payment request was issued for a different dataset or payment method. Start a new request for the dataset you want.",
    "proof_replayed": "This payment has already been used. Send a new payment for a fresh request.",
    "underpaid": "The payment amount is below the required price. Send a new payment for the full amount shown in the request.",
    "memo_missing": "The XRP payment is missing its payment memo. Resend the payment with the payment reference in the memo.",
    "memo_mismatch": "The payment memo does not match the payment reference. Resend the payment using the exact reference from your request.",
    "recipient_mismatch": "The payment was sent to the wrong receiving address or tag. Send payment to the address listed in your request.",
    "invalid_token_contract": "The Base payment did not use official USDC. Send official USDC on Base to the address listed in your request.",
    "insufficient_confirmations": "The Base payment is still waiting for network confirmations. Wait a few seconds and submit the same proof again.",
    "tx_not_validated": "The payment could not be confirmed on the network yet. Wait for it to settle and try again, or send a new payment if it failed.",
    "rpc_unavailable": "Unable to reach the payment network to verify this payment. Check your internet connection or try again shortly.",
    "simulated_proof_rejected": "Test or demo payments are not accepted. Send a real XRP or Base USDC payment.",
    "seller_not_configured": "No receiving address is set for this payment method, so payments cannot be accepted yet.",
    "empty_vault": "This dataset has no live records available right now, so no payment was requested.",
    "resource_not_found": "The requested dataset is not published on this device. Check the dataset name and try again.",
    "storeback_disabled": "Storeback sharing is currently turned off on this device.",
    "invalid_proof_format": "The payment proof could not be read. Check that the transaction ID and payment reference are formatted properly and try again.",
    "invalid_request": "The request could not be processed. Check the details and try again.",
    "settlement_rejected": "The payment could not be verified. Start a new payment request and try again.",
}

LEGACY_ERROR_CODE_MAP: Dict[str, str] = {
    "payment_required": "payment_required",
    "challenge_expired": "challenge_expired",
    "nonce_mismatch": "nonce_unknown",
    "nonce_replayed": "nonce_consumed",
    "tx_replayed": "proof_replayed",
    "insufficient_amount": "underpaid",
    "recipient_mismatch": "recipient_mismatch",
    "digest_mismatch": "settlement_rejected",
    "invalid_proof": "invalid_proof_format",
    "unsupported_chain": "settlement_rejected",
    "invalid_request": "invalid_request",
    "unknown_slug": "resource_not_found",
    "dataset_not_found": "resource_not_found",
    "dataset_empty": "empty_vault",
    "missing_slug": "invalid_request",
}

STATUS_FALLBACK_CODES: Dict[int, str] = {
    402: "payment_required",
    403: "storeback_disabled",
    404: "resource_not_found",
    422: "invalid_request",
}


class StorebackError(Exception):
    """Raised when a Storeback query or manifest call fails."""

    def __init__(
        self,
        status_code: int,
        error_code: str,
        user_message: str,
        detail: Optional[str] = None,
        payload: Optional[dict] = None,
    ) -> None:
        self.status_code = int(status_code)
        self.error_code = str(error_code)
        self.user_message = str(user_message)
        self.detail = detail
        self.payload = payload
        super().__init__(self.user_message)

    def __str__(self) -> str:
        return f"[{self.error_code}] (HTTP {self.status_code}): {self.user_message}"


def _as_text(value: Any) -> Optional[str]:
    if value is None:
        return None
    if isinstance(value, str):
        text = value.strip()
        return text or None
    if isinstance(value, (int, float, bool)):
        return str(value)
    return None


def _decode_payload(body: Union[bytes, str, Mapping[str, Any], None]) -> Optional[dict]:
    if body is None:
        return None
    if isinstance(body, Mapping):
        return dict(body)
    if isinstance(body, bytes):
        text = body.decode("utf-8", errors="replace").strip()
    else:
        text = str(body).strip()
    if not text:
        return None
    try:
        parsed = json.loads(text)
    except (TypeError, ValueError, json.JSONDecodeError):
        return {"raw": text}
    if isinstance(parsed, dict):
        return parsed
    return {"raw": parsed}


def _infer_code_from_text(text: Optional[str]) -> Optional[str]:
    if not text:
        return None
    lowered = text.lower()
    checks = (
        ("challenge_expired", ("expired", "ttl")),
        ("nonce_missing", ("missing nonce", "nonce is missing")),
        ("nonce_consumed", ("nonce already", "nonce has already")),
        ("proof_replayed", ("already redeemed", "replay")),
        ("underpaid", ("below the challenged", "underpaid", "insufficient")),
        ("memo_missing", ("missing the required storeback memo", "memo missing", "no memos")),
        ("memo_mismatch", ("memo does not", "memo mismatch")),
        ("recipient_mismatch", ("destination does not match", "wrong recipient", "recipient")),
        ("invalid_token_contract", ("token contract", "usdc contract")),
        ("insufficient_confirmations", ("confirmation",)),
        ("tx_not_validated", ("not validated", "receipt not found")),
        ("rpc_unavailable", ("rpc error", "rpc json")),
        ("simulated_proof_rejected", ("demo proof", "0xdemo_")),
        ("empty_vault", ("no records", "dataset has no", "empty")),
        ("resource_not_found", ("not found", "unknown slug", "does not exist")),
        ("storeback_disabled", ("disabled",)),
        ("invalid_proof_format", ("malformed", "invalid payment proof", "must start with x402")),
        ("invalid_request", ("slug is required", "missing slug")),
        ("nonce_unknown", ("nonce is missing, unknown", "unknown nonce", "nonce")),
    )
    for code, needles in checks:
        if any(needle in lowered for needle in needles):
            return code
    return None


def parse_storeback_error(
    status_code: int,
    body: Union[bytes, str, Mapping[str, Any], None] = None,
    status_text: Optional[str] = None,
) -> StorebackError:
    """
    Build a `StorebackError` from an HTTP status and JSON/legacy error body.

    Prefers additive `error_code` / `user_message`. Falls back to legacy
    `detail`, `verification_error`, `message`, `error`, then HTTP status text.
    """
    payload = _decode_payload(body)
    data = payload or {}

    raw_code = _as_text(data.get("error_code"))
    legacy_error = _as_text(data.get("error"))
    detail = (
        _as_text(data.get("detail"))
        or _as_text(data.get("verification_error"))
        or _as_text(data.get("message"))
    )
    user_message = _as_text(data.get("user_message"))

    error_code = None
    if raw_code:
        error_code = raw_code
    elif legacy_error:
        error_code = LEGACY_ERROR_CODE_MAP.get(legacy_error, legacy_error)
    if not error_code:
        error_code = _infer_code_from_text(detail) or _infer_code_from_text(legacy_error)
    if not error_code:
        error_code = STATUS_FALLBACK_CODES.get(int(status_code), "invalid_request")

    if not user_message:
        user_message = (
            _as_text(data.get("message"))
            or detail
            or (legacy_error if legacy_error and " " in legacy_error else None)
            or _as_text(status_text)
            or DEFAULT_USER_MESSAGES.get(error_code)
            or legacy_error
            or f"Storeback request failed with HTTP {status_code}"
        )

    return StorebackError(
        status_code=int(status_code),
        error_code=error_code,
        user_message=user_message,
        detail=detail,
        payload=payload,
    )
