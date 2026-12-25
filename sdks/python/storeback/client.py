"""
Official Storeback Protocol Client (Python — RFC-0402 v1.2)
Zero-dependency stdlib HTTP client negotiating HTTP 402 challenges and settling
micropayments over XRPL Drops or Base USDC.
"""

import json
import secrets
import urllib.error
import urllib.request
from typing import Any, Callable, Dict, Optional, Tuple
from urllib.parse import urlencode

from .errors import parse_storeback_error
from .models import X402Challenge, X402Proof

PaymentSigner = Callable[[X402Challenge], X402Proof]

BASE_MAINNET_USDC_CONTRACT = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
DEFAULT_QUERY_PATH = "/v1/storeback/query"
DEFAULT_MANIFEST_PATH = "/v1/storeback/manifest"
XRPL_MEMO_TYPE = "storeback/x402"


class StorebackClient:
    """Client for discovering, negotiating, signing, and querying Storeback endpoints."""

    def __init__(
        self,
        base_url: str = "http://localhost:8090",
        xrpl_seed: Optional[str] = None,
        xrpl_rpc_url: str = "https://xrplcluster.com",
        base_private_key: Optional[str] = None,
        base_rpc_url: str = "https://mainnet.base.org",
        payment_signer: Optional[PaymentSigner] = None,
        preferred_chain: str = "xrpl",
        timeout: int = 15,
        query_path: str = DEFAULT_QUERY_PATH,
        manifest_path: str = DEFAULT_MANIFEST_PATH,
        slug_query_param: str = "slug",
        auto_pay: bool = True,
    ):
        self.base_url = base_url.rstrip("/")
        self.xrpl_seed = xrpl_seed
        self.xrpl_rpc_url = xrpl_rpc_url
        self.base_private_key = base_private_key
        self.base_rpc_url = base_rpc_url
        self.payment_signer = payment_signer
        self.preferred_chain = preferred_chain
        self.timeout = timeout
        self.query_path = query_path if query_path.startswith("/") else f"/{query_path}"
        self.manifest_path = (
            manifest_path if manifest_path.startswith("/") else f"/{manifest_path}"
        )
        self.slug_query_param = slug_query_param
        self.auto_pay = auto_pay

    def _http_get(self, url: str, headers: Optional[Dict[str, str]] = None) -> Tuple[int, Dict[str, str], bytes]:
        req_headers = {"User-Agent": "StorebackPythonSDK/1.2.0", **(headers or {})}
        req = urllib.request.Request(url, headers=req_headers, method="GET")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                return resp.status, dict(resp.headers.items()), resp.read()
        except urllib.error.HTTPError as err:
            body = err.read() if err.fp else b""
            hdrs = dict(err.headers.items()) if err.headers else {}
            return err.code, hdrs, body

    def resolve_endpoint(self, slug_or_url: str) -> str:
        """Resolves either a dataset slug or a full HTTP(S) URL into a queryable endpoint."""
        if slug_or_url.startswith("http://") or slug_or_url.startswith("https://"):
            return slug_or_url
        query_str = urlencode({self.slug_query_param: slug_or_url})
        return f"{self.base_url}{self.query_path}?{query_str}"

    def get_manifest(self) -> Dict[str, Any]:
        """Fetches the signed JSON-LD DataCatalog manifest from the configured host."""
        status, _, body = self._http_get(f"{self.base_url}{self.manifest_path}")
        if status != 200:
            raise parse_storeback_error(status, body, f"HTTP {status}")
        return json.loads(body.decode("utf-8"))

    def get_challenge(self, slug_or_url: str) -> X402Challenge:
        """Sends an unauthenticated probe to retrieve the RFC-0402 v1.2 challenge."""
        endpoint_url = self.resolve_endpoint(slug_or_url)
        status, hdrs, body = self._http_get(endpoint_url)
        if status != 402:
            raise parse_storeback_error(status, body, f"HTTP {status}")
        return X402Challenge.from_headers(hdrs)

    def _has_payment_method(self) -> bool:
        return bool(
            self.payment_signer
            or self.xrpl_seed
            or self.base_private_key
        )

    @staticmethod
    def create_localhost_simulated_proof(challenge: X402Challenge, chain: str = "xrpl") -> X402Proof:
        """
        Builds a localhost-only simulated proof (`0xDEMO_...`) for local test benches.
        Live Storeback verifiers reject `0xDEMO_` proofs from non-loopback IPs.
        """
        demo_tx = f"0xDEMO_{secrets.token_hex(29).upper()}"
        return X402Proof(
            chain=chain,
            tx_hash=demo_tx,
            nonce=challenge.nonce,
            amount_drops=challenge.price_drops if chain == "xrpl" else None,
            amount_usdc_micros=challenge.price_usdc_micros if chain == "base" else None,
        )

    def sign_and_submit_payment(self, challenge: X402Challenge) -> X402Proof:
        """
        Signs and broadcasts an on-chain micropayment satisfying `challenge`.
        Delegates to `payment_signer` if supplied, otherwise signs via `xrpl-py` or `web3`.
        """
        if self.payment_signer is not None:
            return self.payment_signer(challenge)

        if self.preferred_chain == "xrpl" and self.xrpl_seed:
            return self._sign_xrpl_payment(challenge)
        if self.preferred_chain == "base" and self.base_private_key:
            return self._sign_base_usdc_payment(challenge)
        if self.xrpl_seed:
            return self._sign_xrpl_payment(challenge)
        if self.base_private_key:
            return self._sign_base_usdc_payment(challenge)

        raise RuntimeError(
            "No payment signer configured. Pass `payment_signer=...`, `xrpl_seed=...` "
            "(with `pip install xrpl-py`), or `base_private_key=...` (with `pip install web3 eth-account`), "
            "or pass an explicit `X402Proof` to `query(..., proof=...)`."
        )

    def _sign_xrpl_payment(self, challenge: X402Challenge) -> X402Proof:
        try:
            from xrpl.clients import JsonRpcClient
            from xrpl.models.transactions import Memo, Payment
            from xrpl.transaction import submit_and_wait
            from xrpl.wallet import Wallet
        except ImportError as exc:
            raise RuntimeError(
                "Optional dependency `xrpl-py` is required for direct XRPL signing. "
                "Install via `pip install xrpl-py` or pass a custom `payment_signer`."
            ) from exc

        if not challenge.recipient_xrpl or challenge.price_drops <= 0:
            raise ValueError("Challenge does not specify a valid XRPL recipient and drop price.")

        client = JsonRpcClient(self.xrpl_rpc_url)
        wallet = Wallet.from_seed(self.xrpl_seed)
        memo_hex = challenge.nonce.encode("utf-8").hex().upper()
        type_hex = XRPL_MEMO_TYPE.encode("utf-8").hex().upper()
        tx = Payment(
            account=wallet.address,
            amount=str(challenge.price_drops),
            destination=challenge.recipient_xrpl,
            memos=[Memo(memo_data=memo_hex, memo_type=type_hex)],
        )
        response = submit_and_wait(tx, client, wallet)
        tx_hash = response.result.get("hash", "")
        if not tx_hash:
            raise RuntimeError(f"XRPL transaction submission did not return a hash: {response.result}")
        return X402Proof(
            chain="xrpl",
            tx_hash=tx_hash,
            nonce=challenge.nonce,
            amount_drops=challenge.price_drops,
            payer_address=wallet.address,
        )

    def _sign_base_usdc_payment(self, challenge: X402Challenge) -> X402Proof:
        try:
            from web3 import Web3
        except ImportError as exc:
            raise RuntimeError(
                "Optional dependency `web3` is required for direct Base USDC signing. "
                "Install via `pip install web3 eth-account` or pass a custom `payment_signer`."
            ) from exc

        if not challenge.recipient_base_usdc or challenge.price_usdc_micros <= 0:
            raise ValueError("Challenge does not specify a valid Base USDC recipient and micro-USDC price.")

        w3 = Web3(Web3.HTTPProvider(self.base_rpc_url))
        acct = w3.eth.account.from_key(self.base_private_key)
        erc20_abi = [
            {
                "name": "transfer",
                "type": "function",
                "stateMutability": "nonpayable",
                "inputs": [
                    {"name": "to", "type": "address"},
                    {"name": "value", "type": "uint256"},
                ],
                "outputs": [{"name": "", "type": "bool"}],
            }
        ]
        contract = w3.eth.contract(
            address=Web3.to_checksum_address(BASE_MAINNET_USDC_CONTRACT),
            abi=erc20_abi,
        )
        nonce_count = w3.eth.get_transaction_count(acct.address)
        tx = contract.functions.transfer(
            Web3.to_checksum_address(challenge.recipient_base_usdc),
            int(challenge.price_usdc_micros),
        ).build_transaction(
            {
                "chainId": 8453,
                "from": acct.address,
                "nonce": nonce_count,
            }
        )
        signed = acct.sign_transaction(tx)
        tx_hash_bytes = w3.eth.send_raw_transaction(signed.raw_transaction)
        tx_hash = "0x" + tx_hash_bytes.hex().lstrip("0x")
        return X402Proof(
            chain="base",
            tx_hash=tx_hash,
            nonce=challenge.nonce,
            amount_usdc_micros=challenge.price_usdc_micros,
            payer_address=acct.address,
        )

    def query_with_proof(
        self,
        slug_or_url: str,
        proof: X402Proof,
        use_x_payment: bool = False,
    ) -> Dict[str, Any]:
        """Submits an HTTP query with an on-chain payment proof."""
        endpoint_url = self.resolve_endpoint(slug_or_url)
        headers: Dict[str, str] = {}
        if use_x_payment:
            headers["X-PAYMENT"] = proof.to_x_payment_header()
        else:
            headers["Authorization"] = proof.to_authorization_header()

        status, _, body = self._http_get(endpoint_url, headers=headers)
        if status == 200:
            return json.loads(body.decode("utf-8"))
        raise parse_storeback_error(status, body, f"HTTP {status}")

    def query(
        self,
        slug_or_url: str,
        proof: Optional[X402Proof] = None,
        use_x_payment: bool = False,
    ) -> Dict[str, Any]:
        """
        End-to-end RFC-0402 negotiation:
        1. Probes endpoint for `HTTP 402` challenge (if `proof` is not pre-supplied).
        2. Signs & broadcasts settlement via `sign_and_submit_payment(challenge)`.
        3. Re-submits request with cryptographic `X402Proof` and returns synthesized JSON.
        """
        if proof is None:
            endpoint_url = self.resolve_endpoint(slug_or_url)
            status, hdrs, body = self._http_get(endpoint_url)
            if status == 200:
                return json.loads(body.decode("utf-8"))
            if status != 402:
                raise parse_storeback_error(status, body, f"HTTP {status}")
            if not self.auto_pay or not self._has_payment_method():
                raise parse_storeback_error(status, body, "Payment Required")
            challenge = X402Challenge.from_headers(hdrs)
            proof = self.sign_and_submit_payment(challenge)
        return self.query_with_proof(slug_or_url, proof=proof, use_x_payment=use_x_payment)
