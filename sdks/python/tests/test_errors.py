"""Conformance tests for StorebackError catalog surfacing."""

from __future__ import annotations

import json
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from storeback import (  # noqa: E402
    STOREBACK_ERROR_CODES,
    StorebackClient,
    StorebackError,
    X402Proof,
    parse_storeback_error,
)

CHALLENGE_HEADERS = {
    "WWW-Authenticate": 'x402 realm="Storeback Sovereign Data Vending"',
    "X-Storeback-Version": "1.2",
    "X-Storeback-Slug": "inventory-precision-parts",
    "X-Storeback-Price-Drops": "500000",
    "X-Storeback-Price-XRP": "0.500000",
    "X-Storeback-Price-USDC-Micros": "500000",
    "X-Storeback-Price-USDC": "0.50",
    "X-Storeback-Recipient-XRPL": "rExampleSellerWalletAddress",
    "X-Storeback-Recipient-Base-USDC": "0x000000000000000000000000000000000000dEaD",
    "X-Storeback-Nonce": "00112233445566778899aabbccddeeff",
    "X-Storeback-Expires": "1760000300",
    "X-Storeback-Digest": "faee970db196abc3bf3db12f46ab1e967555384b6a1b020251def21ba5a11ff1",
}


class CatalogErrorHandler(BaseHTTPRequestHandler):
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
        slug = parse_qs(parsed.query).get("slug", [""])[0]
        auth = self.headers.get("Authorization", "")

        if parsed.path == "/v1/storeback/manifest":
            self._send(
                403,
                {
                    "error": "disabled",
                    "error_code": "storeback_disabled",
                    "user_message": "Storeback queries are disabled on this node.",
                    "detail": "manifest endpoint disabled",
                },
            )
            return

        if slug == "missing-dataset":
            self._send(
                404,
                {
                    "error": "unknown_slug",
                    "error_code": "resource_not_found",
                    "user_message": "The requested dataset was not found.",
                    "detail": "no dataset exists for this slug",
                },
            )
            return

        if slug == "empty-catalog":
            self._send(
                404,
                {
                    "error": "dataset_empty",
                    "error_code": "empty_vault",
                    "user_message": "This dataset has no records to return.",
                    "detail": "vault is empty",
                },
            )
            return

        if slug == "empty-after-pay":
            if not auth:
                self._send(
                    402,
                    {
                        "error": "payment_required",
                        "error_code": "payment_required",
                        "user_message": "Payment is required before this dataset can be returned.",
                    },
                    CHALLENGE_HEADERS,
                )
                return
            self._send(
                422,
                {
                    "error": "dataset_empty",
                    "error_code": "empty_vault",
                    "user_message": "This dataset has no records to return.",
                    "detail": "paid query found an empty vault",
                    "refund_receipt": {
                        "status": "refunded",
                        "reason": "payload_corrupted",
                        "refunded_drops": 500000,
                    },
                },
            )
            return

        if slug == "legacy-node":
            if not auth:
                self._send(402, {"error": "payment_required", "message": "Payment Required"}, CHALLENGE_HEADERS)
                return
            self._send(
                402,
                {
                    "error": "insufficient_amount",
                    "message": "Integer settlement below challenged price",
                    "verification_error": "XRPL delivered drops are below the challenged price",
                    "status_code": 402,
                    "protocol": "storeback/1.2",
                },
            )
            return

        catalog_failures = {
            "underpaid": (
                402,
                "underpaid",
                "The payment amount is below the challenged price.",
            ),
            "memo_missing": (
                402,
                "memo_missing",
                "The XRPL payment is missing the required Storeback memo.",
            ),
            "challenge_expired": (
                402,
                "challenge_expired",
                "This payment challenge has expired. Request a new challenge and try again.",
            ),
            "proof_replayed": (
                402,
                "proof_replayed",
                "This payment proof has already been redeemed.",
            ),
        }
        if slug in catalog_failures:
            status, code, message = catalog_failures[slug]
            if not auth:
                self._send(
                    402,
                    {
                        "error": "payment_required",
                        "error_code": "payment_required",
                        "user_message": "Payment is required before this dataset can be returned.",
                    },
                    CHALLENGE_HEADERS,
                )
                return
            self._send(
                status,
                {
                    "error": code,
                    "error_code": code,
                    "user_message": message,
                    "detail": f"settlement rejected: {code}",
                    "verification_error": f"settlement rejected: {code}",
                },
            )
            return

        if not auth:
            self._send(
                402,
                {
                    "error": "payment_required",
                    "error_code": "payment_required",
                    "user_message": "Payment is required before this dataset can be returned.",
                },
                CHALLENGE_HEADERS,
            )
            return

        self._send(200, {"status": "success", "resource_slug": slug, "data": []})


class StorebackErrorCatalogTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), CatalogErrorHandler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        host, port = cls.server.server_address
        cls.base_url = f"http://{host}:{port}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        self.client = StorebackClient(
            base_url=self.base_url,
            payment_signer=lambda challenge: X402Proof(
                chain="xrpl",
                tx_hash="TESTTX",
                nonce=challenge.nonce,
                amount_drops=challenge.price_drops,
            ),
        )

    def _proof(self) -> X402Proof:
        return X402Proof(
            chain="xrpl",
            tx_hash="TESTTX",
            nonce=CHALLENGE_HEADERS["X-Storeback-Nonce"],
        )

    def test_canonical_error_code_tuple_has_23_values(self):
        self.assertEqual(len(STOREBACK_ERROR_CODES), 23)
        self.assertEqual(len(set(STOREBACK_ERROR_CODES)), 23)

    def test_storeback_error_str_format(self):
        err = StorebackError(402, "underpaid", "The payment amount is below the challenged price.")
        self.assertEqual(
            str(err),
            "[underpaid] (HTTP 402): The payment amount is below the challenged price.",
        )

    def test_402_post_payment_catalog_failures(self):
        for slug in ("underpaid", "memo_missing", "challenge_expired", "proof_replayed"):
            with self.subTest(slug=slug):
                with self.assertRaises(StorebackError) as raised:
                    self.client.query(slug, proof=self._proof())
                err = raised.exception
                self.assertEqual(err.status_code, 402)
                self.assertEqual(err.error_code, slug)
                self.assertTrue(err.user_message)
                self.assertIsNotNone(err.payload)
                self.assertEqual(err.payload["error_code"], slug)

    def test_403_storeback_disabled_on_manifest(self):
        with self.assertRaises(StorebackError) as raised:
            self.client.get_manifest()
        err = raised.exception
        self.assertEqual(err.status_code, 403)
        self.assertEqual(err.error_code, "storeback_disabled")
        self.assertEqual(err.user_message, "Storeback queries are disabled on this node.")
        self.assertEqual(err.payload["detail"], "manifest endpoint disabled")

    def test_404_empty_vault_and_resource_not_found(self):
        with self.assertRaises(StorebackError) as empty:
            self.client.query("empty-catalog")
        self.assertEqual(empty.exception.status_code, 404)
        self.assertEqual(empty.exception.error_code, "empty_vault")
        self.assertEqual(empty.exception.payload["error_code"], "empty_vault")

        with self.assertRaises(StorebackError) as missing:
            self.client.query("missing-dataset")
        self.assertEqual(missing.exception.status_code, 404)
        self.assertEqual(missing.exception.error_code, "resource_not_found")
        self.assertTrue(missing.exception.user_message)

    def test_422_empty_vault_includes_refund_receipt_payload(self):
        with self.assertRaises(StorebackError) as raised:
            self.client.query("empty-after-pay", proof=self._proof())
        err = raised.exception
        self.assertEqual(err.status_code, 422)
        self.assertEqual(err.error_code, "empty_vault")
        self.assertEqual(err.user_message, "This dataset has no records to return.")
        self.assertEqual(err.payload["refund_receipt"]["status"], "refunded")
        self.assertEqual(err.payload["refund_receipt"]["refunded_drops"], 500000)

    def test_legacy_response_falls_back_without_error_code(self):
        with self.assertRaises(StorebackError) as raised:
            self.client.query("legacy-node", proof=self._proof())
        err = raised.exception
        self.assertEqual(err.status_code, 402)
        self.assertEqual(err.error_code, "underpaid")
        self.assertEqual(err.user_message, "Integer settlement below challenged price")
        self.assertEqual(
            err.detail,
            "XRPL delivered drops are below the challenged price",
        )
        self.assertNotIn("error_code", err.payload)
        self.assertNotIn("user_message", err.payload)

    def test_parser_falls_back_to_http_status_text(self):
        err = parse_storeback_error(500, b"", "Internal Server Error")
        self.assertEqual(err.status_code, 500)
        self.assertEqual(err.user_message, "Internal Server Error")
        self.assertTrue(str(err).startswith("[invalid_request] (HTTP 500):"))

    def test_query_without_autopay_raises_payment_required(self):
        client = StorebackClient(base_url=self.base_url, auto_pay=False)
        with self.assertRaises(StorebackError) as raised:
            client.query("inventory-precision-parts")
        self.assertEqual(raised.exception.status_code, 402)
        self.assertEqual(raised.exception.error_code, "payment_required")
        self.assertTrue(raised.exception.user_message)


if __name__ == "__main__":
    unittest.main()
