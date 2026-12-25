"""Conformance tests for the Python SDK against a mock X-Storeback 402 server."""

from __future__ import annotations

import json
import os
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from storeback import StorebackClient, StorebackError, X402Challenge, X402Proof  # noqa: E402
from storeback.models import compute_digest_hex  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parents[3]
VECTORS = json.loads((REPO_ROOT / "spec" / "golden-vectors.json").read_text(encoding="utf-8"))
DIGEST_KEY = VECTORS["digest"]["test_key_utf8"].encode("utf-8")
CHALLENGE_VECTOR = next(v for v in VECTORS["vectors"] if v["id"] == "challenge_402_dual_rail")
CHALLENGE_HEADERS = CHALLENGE_VECTOR["response"]["headers"]


class MockStorebackHandler(BaseHTTPRequestHandler):
    redeemed_nonces = set()
    redeemed_txs = set()

    def log_message(self, format, *args):  # noqa: A003
        return

    def _send(self, status: int, body: dict, headers: dict | None = None):
        payload = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):  # noqa: N802
        parsed = urlparse(self.path)
        if parsed.path == "/v1/storeback/manifest":
            self._send(
                200,
                {
                    "@context": "https://storeback.org/schemas/v1",
                    "@type": "DataCatalog",
                    "protocol_version": "1.2.0",
                    "datasets": [],
                },
            )
            return

        if parsed.path != "/v1/storeback/query" and parsed.path != "/custom/query":
            self._send(
                404,
                {
                    "error": "unknown_slug",
                    "message": "not found",
                    "status_code": 404,
                    "protocol": "storeback/1.2",
                },
            )
            return

        slug = parse_qs(parsed.query).get("slug", [""])[0]
        if slug != "inventory-precision-parts":
            self._send(
                404,
                {
                    "error": "unknown_slug",
                    "message": "unknown slug",
                    "status_code": 404,
                    "protocol": "storeback/1.2",
                },
            )
            return

        auth = self.headers.get("Authorization", "")
        x_payment = self.headers.get("X-PAYMENT", "")
        if not auth and not x_payment:
            self._send(402, CHALLENGE_VECTOR["response"]["body"], CHALLENGE_HEADERS)
            return

        nonce = CHALLENGE_HEADERS["X-Storeback-Nonce"]
        if auth:
            if not auth.lower().startswith("x402 "):
                self._send(
                    402,
                    {
                        "error": "invalid_proof",
                        "message": "Malformed payment proof",
                        "status_code": 402,
                        "protocol": "storeback/1.2",
                    },
                )
                return
            parts = dict(
                token.split("=", 1) for token in auth.split()[1:] if "=" in token
            )
            tx_hash = parts.get("tx_hash", "")
            proof_nonce = parts.get("nonce", "")
            chain = parts.get("chain", "xrpl")
        else:
            import base64

            decoded = json.loads(base64.b64decode(x_payment).decode("utf-8"))
            tx_hash = decoded.get("tx_hash", "")
            proof_nonce = decoded.get("nonce", "")
            chain = decoded.get("chain", "base")

        if proof_nonce != nonce:
            self._send(
                402,
                {
                    "error": "nonce_mismatch",
                    "message": "nonce mismatch",
                    "status_code": 402,
                    "protocol": "storeback/1.2",
                },
            )
            return
        if proof_nonce in self.redeemed_nonces:
            self._send(
                402,
                {
                    "error": "nonce_replayed",
                    "message": "Nonce already redeemed",
                    "status_code": 402,
                    "protocol": "storeback/1.2",
                },
            )
            return
        if tx_hash in self.redeemed_txs:
            self._send(
                402,
                {
                    "error": "tx_replayed",
                    "message": "Transaction already redeemed",
                    "status_code": 402,
                    "protocol": "storeback/1.2",
                },
            )
            return

        self.redeemed_nonces.add(proof_nonce)
        self.redeemed_txs.add(tx_hash)
        settlement = {"chain": chain, "tx_hash": tx_hash}
        if chain == "base":
            settlement["amount_usdc_micros"] = 500000
        else:
            settlement["amount_drops"] = 500000
        self._send(
            200,
            {
                "status": "success",
                "resource_slug": slug,
                "data": [{"sku": "TI-50", "qty": 420}],
                "settlement": settlement,
            },
        )


class PythonSdkConformanceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        MockStorebackHandler.redeemed_nonces = set()
        MockStorebackHandler.redeemed_txs = set()
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), MockStorebackHandler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        host, port = cls.server.server_address
        cls.base_url = f"http://{host}:{port}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        MockStorebackHandler.redeemed_nonces = set()
        MockStorebackHandler.redeemed_txs = set()
        self.client = StorebackClient(base_url=self.base_url)

    def test_default_query_path_is_configurable(self):
        self.assertEqual(
            self.client.resolve_endpoint("inventory-precision-parts"),
            f"{self.base_url}/v1/storeback/query?slug=inventory-precision-parts",
        )
        custom = StorebackClient(
            base_url=self.base_url,
            query_path="/custom/query",
        )
        challenge = custom.get_challenge("inventory-precision-parts")
        self.assertEqual(challenge.slug, "inventory-precision-parts")

    def test_parses_canonical_x_storeback_headers(self):
        challenge = self.client.get_challenge("inventory-precision-parts")
        self.assertEqual(challenge.version, "1.2")
        self.assertEqual(challenge.price_drops, 500000)
        self.assertEqual(challenge.price_usdc_micros, 500000)
        self.assertEqual(challenge.nonce, "00112233445566778899aabbccddeeff")
        self.assertEqual(
            challenge.digest,
            "faee970db196abc3bf3db12f46ab1e967555384b6a1b020251def21ba5a11ff1",
        )
        self.assertTrue(challenge.verify_digest(DIGEST_KEY))

    def test_legacy_x402_headers_still_parse(self):
        parsed = X402Challenge.from_headers(
            {
                "X-402-Slug": "legacy-slug",
                "X-402-Price-Drops": "42",
                "X-402-Nonce": "abcd",
                "X-402-Version": "1.1",
            }
        )
        self.assertEqual(parsed.slug, "legacy-slug")
        self.assertEqual(parsed.price_drops, 42)

    def test_canonical_header_wins_over_legacy(self):
        parsed = X402Challenge.from_headers(
            {
                "X-Storeback-Slug": "canonical",
                "X-402-Slug": "legacy",
                "X-Storeback-Nonce": "abcd",
            }
        )
        self.assertEqual(parsed.slug, "canonical")

    def test_query_with_xrpl_and_base_proofs(self):
        challenge = self.client.get_challenge("inventory-precision-parts")
        xrpl_proof = X402Proof(
            chain="xrpl",
            tx_hash="XRPLTX1",
            nonce=challenge.nonce,
            amount_drops=challenge.price_drops,
        )
        result = self.client.query("inventory-precision-parts", proof=xrpl_proof)
        self.assertEqual(result["status"], "success")
        self.assertEqual(result["settlement"]["amount_drops"], 500000)

        MockStorebackHandler.redeemed_nonces = set()
        MockStorebackHandler.redeemed_txs = set()
        base_proof = X402Proof(
            chain="base",
            tx_hash="0xbasedemotx01",
            nonce=challenge.nonce,
            amount_usdc_micros=challenge.price_usdc_micros,
        )
        result = self.client.query(
            "inventory-precision-parts", proof=base_proof, use_x_payment=True
        )
        self.assertEqual(result["settlement"]["chain"], "base")

    def test_replay_and_invalid_proof_errors(self):
        challenge = self.client.get_challenge("inventory-precision-parts")
        proof = X402Proof(chain="xrpl", tx_hash="XRPLTX2", nonce=challenge.nonce)
        self.client.query("inventory-precision-parts", proof=proof)
        with self.assertRaises(StorebackError) as replayed:
            self.client.query("inventory-precision-parts", proof=proof)
        self.assertEqual(replayed.exception.status_code, 402)
        self.assertIn(replayed.exception.error_code, ("nonce_consumed", "proof_replayed", "nonce_replayed"))

        status, _, body = self.client._http_get(
            self.client.resolve_endpoint("inventory-precision-parts"),
            headers={"Authorization": "Bearer not-a-storeback-proof"},
        )
        self.assertEqual(status, 402)
        self.assertEqual(json.loads(body.decode("utf-8"))["error"], "invalid_proof")

    def test_golden_digest_vector(self):
        vector = next(v for v in VECTORS["vectors"] if v["id"] == "digest_verification")
        payload = CHALLENGE_VECTOR["canonical_digest_payload"]
        digest = compute_digest_hex(DIGEST_KEY, payload)
        self.assertEqual(digest, vector["expected_digest"])

    def test_manifest_uses_configured_path(self):
        manifest = self.client.get_manifest()
        self.assertEqual(manifest["@context"], "https://storeback.org/schemas/v1")


if __name__ == "__main__":
    unittest.main()
