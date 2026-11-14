"""
Storeback Protocol Data Models (RFC-0402 v1.1)
"""

import base64
import json
from dataclasses import dataclass
from typing import Optional, Dict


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
        drops = int(h.get("x-402-price-drops", 0))
        xrp = float(h.get("x-402-price-xrp", drops / 1_000_000))
        raw_micros = h.get("x-402-price-usdc-micros") or h.get("x-402-price-usdc-micro")
        if raw_micros is not None:
            micros = int(raw_micros)
        elif "x-402-price-usdc" in h:
            micros = int(round(float(h["x-402-price-usdc"]) * 1_000_000))
        else:
            micros = 0
        usdc = float(h.get("x-402-price-usdc", micros / 1_000_000))

        realm_raw = h.get("www-authenticate", "Storeback Sovereign Data Vending")
        if 'realm="' in realm_raw:
            realm = realm_raw.split('realm="', 1)[1].split('"', 1)[0]
        else:
            realm = realm_raw

        return cls(
            version=h.get("x-402-version", "1.1"),
            realm=realm,
            slug=h.get("x-402-slug", ""),
            price_drops=drops,
            price_xrp=xrp,
            price_usdc_micros=micros,
            price_usdc=usdc,
            recipient_xrpl=h.get("x-402-recipient-xrpl", ""),
            recipient_base_usdc=h.get("x-402-recipient-base-usdc") or h.get("x-402-recipient-base", ""),
            nonce=h.get("x-402-nonce", ""),
            expires_at=int(h.get("x-402-expires", 0)),
            digest=h.get("x-402-digest"),
        )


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
