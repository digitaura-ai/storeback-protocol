"""
Storeback Protocol Data Models (RFC-0402 v1.2)
"""

import base64
import hashlib
import hmac
import json
from dataclasses import dataclass
from typing import Dict, Optional


def _header(headers: Dict[str, str], suffix: str) -> Optional[str]:
    """Return canonical X-Storeback-* value, falling back to legacy X-402-* aliases."""
    canonical = headers.get(f"x-storeback-{suffix}")
    if canonical is not None:
        return canonical
    return headers.get(f"x-402-{suffix}")


def canonical_digest_payload(
    version: str,
    slug: str,
    price_drops: int,
    price_usdc_micros: int,
    recipient_xrpl: str,
    recipient_base_usdc: str,
    nonce: str,
    expires_at: int,
) -> str:
    return "\n".join(
        [
            "storeback-v1.2-digest",
            version,
            slug,
            str(price_drops),
            str(price_usdc_micros),
            recipient_xrpl,
            recipient_base_usdc,
            nonce,
            str(expires_at),
        ]
    )


def compute_digest_hex(key: bytes, payload: str) -> str:
    if len(key) < 32:
        raise ValueError("Digest key must be at least 32 bytes")
    return hmac.new(key, payload.encode("utf-8"), hashlib.sha256).hexdigest()


@dataclass
class X402Challenge:
    version: str
    realm: str
    slug: str
    price_drops: int
    price_xrp: float
    price_usdc_micros: int
    price_usdc: float
    recipient_xrpl: str
    recipient_base_usdc: str
    nonce: str
    expires_at: int
    digest: Optional[str] = None

    @classmethod
    def from_headers(cls, headers: Dict[str, str]) -> "X402Challenge":
        h = {k.lower(): v for k, v in headers.items()}
        drops = int(_header(h, "price-drops") or 0)
        raw_xrp = _header(h, "price-xrp")
        xrp = float(raw_xrp) if raw_xrp is not None else drops / 1_000_000
        raw_micros = _header(h, "price-usdc-micros") or _header(h, "price-usdc-micro")
        raw_usdc = _header(h, "price-usdc")
        if raw_micros is not None:
            micros = int(raw_micros)
        elif raw_usdc is not None:
            micros = int(round(float(raw_usdc) * 1_000_000))
        else:
            micros = 0
        usdc = float(raw_usdc) if raw_usdc is not None else micros / 1_000_000

        realm_raw = h.get("www-authenticate", "Storeback Sovereign Data Vending")
        if 'realm="' in realm_raw:
            realm = realm_raw.split('realm="', 1)[1].split('"', 1)[0]
        else:
            realm = realm_raw

        return cls(
            version=_header(h, "version") or "1.2",
            realm=realm,
            slug=_header(h, "slug") or "",
            price_drops=drops,
            price_xrp=xrp,
            price_usdc_micros=micros,
            price_usdc=usdc,
            recipient_xrpl=_header(h, "recipient-xrpl") or "",
            recipient_base_usdc=_header(h, "recipient-base-usdc")
            or _header(h, "recipient-base")
            or "",
            nonce=_header(h, "nonce") or "",
            expires_at=int(_header(h, "expires") or 0),
            digest=_header(h, "digest"),
        )

    def digest_payload(self) -> str:
        return canonical_digest_payload(
            self.version,
            self.slug,
            self.price_drops,
            self.price_usdc_micros,
            self.recipient_xrpl,
            self.recipient_base_usdc,
            self.nonce,
            self.expires_at,
        )

    def verify_digest(self, key: bytes) -> bool:
        if not self.digest:
            return False
        expected = compute_digest_hex(key, self.digest_payload())
        return hmac.compare_digest(self.digest, expected)


@dataclass
class X402Proof:
    chain: str
    tx_hash: str
    nonce: str
    amount_drops: Optional[int] = None
    amount_usdc_micros: Optional[int] = None
    payer_address: Optional[str] = None

    def to_authorization_header(self) -> str:
        return f"x402 tx_hash={self.tx_hash} nonce={self.nonce} chain={self.chain}"

    def to_x_payment_header(self) -> str:
        payload = {
            "chain": self.chain,
            "network": self.chain,
            "tx_hash": self.tx_hash,
            "nonce": self.nonce,
        }
        if self.amount_drops is not None:
            payload["amount_drops"] = self.amount_drops
        if self.amount_usdc_micros is not None:
            payload["amount_usdc_micros"] = self.amount_usdc_micros
        if self.payer_address is not None:
            payload["payer_address"] = self.payer_address
        return base64.b64encode(json.dumps(payload).encode("utf-8")).decode("utf-8")
