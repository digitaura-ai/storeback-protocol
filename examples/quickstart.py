#!/usr/bin/env python3
"""Storeback <10-minute quickstart: local Path A and optional public Path B."""

from __future__ import annotations

import json
import os
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "sdks" / "python"))

from storeback import StorebackClient, StorebackError  # noqa: E402

LOCAL_BASE = os.environ.get("STOREBACK_BASE_URL", "http://127.0.0.1:8090")
QUERY_PATH = os.environ.get("STOREBACK_QUERY_PATH", "/v1/storeback/query")
RUN_PATH_B = os.environ.get("STOREBACK_QUICKSTART_PATH", "a").lower() in {"b", "both", "all"}
RELAY_DIRECTORY = "https://relay.storeback.io/v1/storeback/directory/manifests"


def local_signer(challenge):
    return StorebackClient.create_localhost_simulated_proof(challenge)


def run_path_a() -> None:
    print("Path A: local reference seller", LOCAL_BASE)
    client = StorebackClient(
        base_url=LOCAL_BASE,
        query_path=QUERY_PATH,
        payment_signer=local_signer,
    )
    challenge = client.get_challenge("inventory-precision-parts")
    print(
        "challenge",
        challenge.slug,
        "drops=",
        challenge.price_drops,
        "nonce=",
        challenge.nonce,
    )
    result = client.query("inventory-precision-parts")
    print("paid query status=", result.get("status"), "items=", result.get("item_count"))
    if result.get("data"):
        print("first record=", result["data"][0])

    try:
        client.query("empty-catalog")
    except StorebackError as err:
        print("caught StorebackError:", err)
        print(" error_code=", err.error_code)
        print(" user_message=", err.user_message)
        if err.error_code != "empty_vault":
            raise


def discover_demo_node() -> dict:
    request = urllib.request.Request(
        RELAY_DIRECTORY,
        headers={"User-Agent": "StorebackPythonSDK/1.2.0", "Accept": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=15) as resp:
        directory = json.loads(resp.read().decode("utf-8"))
    for manifest in directory.get("manifests", []):
        if manifest.get("node_id") == "node_digitaura_demo_01":
            return manifest
    raise RuntimeError("node_digitaura_demo_01 was not listed in the public directory")


def run_path_b() -> None:
    print("Path B: public discovery via", RELAY_DIRECTORY)
    node = discover_demo_node()
    endpoint = node["x402_endpoint"]
    print("discovered", node["node_id"], endpoint)
    if endpoint != "https://demo.storeback.io/v1/vault/storeback/query":
        raise RuntimeError(f"unexpected demo endpoint: {endpoint}")
    client = StorebackClient(base_url=endpoint, auto_pay=False)
    slug_url = endpoint + "?slug=storeback.demo.benchmark.v1"
    challenge = client.get_challenge(slug_url)
    print(
        "live challenge",
        challenge.version,
        challenge.slug or "(headers parsed)",
        "drops=",
        challenge.price_drops,
        "nonce=",
        challenge.nonce,
        "digest=",
        challenge.digest,
    )
    try:
        client.query(slug_url)
        raise RuntimeError("expected StorebackError payment_required with auto_pay disabled")
    except StorebackError as err:
        print("caught StorebackError:", err)
        print(" error_code=", err.error_code)
        print(" user_message=", err.user_message)
        if err.error_code not in {"payment_required", "simulated_proof_rejected"}:
            raise
    proof = StorebackClient.create_localhost_simulated_proof(challenge)
    try:
        client.query(slug_url, proof=proof)
        raise RuntimeError("expected live demo node to reject 0xDEMO_ proofs")
    except StorebackError as err:
        print("caught StorebackError:", err)
        print(" error_code=", err.error_code)
        print(" user_message=", err.user_message)
        if err.error_code not in {"simulated_proof_rejected", "payment_required"}:
            raise


def main() -> int:
    try:
        run_path_a()
        if RUN_PATH_B:
            run_path_b()
    except StorebackError as err:
        print("StorebackError:", err, file=sys.stderr)
        return 1
    except Exception as err:
        print("quickstart failed:", err, file=sys.stderr)
        return 1
    print("quickstart complete")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
