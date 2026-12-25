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
    "payment_required": "Payment is required before this dataset can be returned.",
    "challenge_expired": "This payment challenge has expired. Request a new challenge and try again.",
    "nonce_unknown": "The payment nonce is not recognized by this seller.",
    "nonce_missing": "The payment proof is missing a nonce.",
    "nonce_consumed": "This payment nonce has already been used.",
    "nonce_resource_mismatch": "This payment nonce was issued for a different dataset.",
    "proof_replayed": "This payment proof has already been redeemed.",
    "underpaid": "The payment amount is below the challenged price.",
    "memo_missing": "The XRPL payment is missing the required Storeback memo.",
    "memo_mismatch": "The XRPL memo does not match the challenge nonce.",
    "recipient_mismatch": "The payment was sent to the wrong recipient address.",
    "invalid_token_contract": "The token contract is not the expected USDC contract.",
    "insufficient_confirmations": "The payment does not yet have enough confirmations.",
    "tx_not_validated": "The transaction has not been validated on-chain.",
    "rpc_unavailable": "The settlement network is temporarily unavailable. Try again shortly.",
    "simulated_proof_rejected": "Simulated demo proofs are not accepted by this seller.",
    "seller_not_configured": "This seller is not fully configured to accept payments.",
    "empty_vault": "This dataset has no records to return.",
    "resource_not_found": "The requested dataset was not found.",
    "storeback_disabled": "Storeback queries are disabled on this node.",
    "invalid_proof_format": "The payment proof is malformed.",
    "invalid_request": "The request is missing required fields or is malformed.",
    "settlement_rejected": "The payment could not be verified.",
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
