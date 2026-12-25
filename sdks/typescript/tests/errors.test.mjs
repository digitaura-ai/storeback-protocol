import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import {
  DEFAULT_USER_MESSAGES,
  STOREBACK_ERROR_CODES,
  StorebackClient,
  StorebackError,
  parseStorebackError,
} from "../dist/index.js";

const canonicalUserMessages = {
  payment_required: "Payment is required to access this dataset. Complete the payment request and submit your payment proof.",
  challenge_expired: "This payment request has expired. Start a new request and pay with the new reference.",
  nonce_unknown: "This payment reference was not issued by this seller. Start a new request and pay with the reference it provides.",
  nonce_missing: "The payment proof is missing its payment reference. Include the reference from your payment request and try again.",
  nonce_consumed: "This payment reference has already been used. Start a new request to pay for another query.",
  nonce_resource_mismatch: "This payment request was issued for a different dataset or payment method. Start a new request for the dataset you want.",
  proof_replayed: "This payment has already been used. Send a new payment for a fresh request.",
  underpaid: "The payment amount is below the required price. Send a new payment for the full amount shown in the request.",
  memo_missing: "The XRP payment is missing its payment memo. Resend the payment with the payment reference in the memo.",
  memo_mismatch: "The payment memo does not match the payment reference. Resend the payment using the exact reference from your request.",
  recipient_mismatch: "The payment was sent to the wrong receiving address or tag. Send payment to the address listed in your request.",
  invalid_token_contract: "The Base payment did not use official USDC. Send official USDC on Base to the address listed in your request.",
  insufficient_confirmations: "The Base payment is still waiting for network confirmations. Wait a few seconds and submit the same proof again.",
  tx_not_validated: "The payment could not be confirmed on the network yet. Wait for it to settle and try again, or send a new payment if it failed.",
  rpc_unavailable: "Unable to reach the payment network to verify this payment. Check your internet connection or try again shortly.",
  simulated_proof_rejected: "Test or demo payments are not accepted. Send a real XRP or Base USDC payment.",
  seller_not_configured: "No receiving address is set for this payment method, so payments cannot be accepted yet.",
  empty_vault: "This dataset has no live records available right now, so no payment was requested.",
  resource_not_found: "The requested dataset is not published on this device. Check the dataset name and try again.",
  storeback_disabled: "Storeback sharing is currently turned off on this device.",
  invalid_proof_format: "The payment proof could not be read. Check that the transaction ID and payment reference are formatted properly and try again.",
  invalid_request: "The request could not be processed. Check the details and try again.",
  settlement_rejected: "The payment could not be verified. Start a new payment request and try again.",
};

const challengeHeaders = {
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
};

function startCatalogServer() {
  const server = createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const send = (status, body, headers = {}) => {
      const payload = JSON.stringify(body);
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload),
        ...headers,
      });
      res.end(payload);
    };

    const slug = url.searchParams.get("slug") || "";
    const auth = req.headers.authorization || "";

    if (url.pathname === "/v1/storeback/manifest") {
      send(403, {
        error: "disabled",
        error_code: "storeback_disabled",
        user_message: "Storeback sharing is currently turned off on this device.",
        detail: "manifest endpoint disabled",
      });
      return;
    }

    if (slug === "missing-dataset") {
      send(404, {
        error: "unknown_slug",
        error_code: "resource_not_found",
        user_message: "The requested dataset is not published on this device. Check the dataset name and try again.",
        detail: "no dataset exists for this slug",
      });
      return;
    }

    if (slug === "empty-catalog") {
      send(404, {
        error: "dataset_empty",
        error_code: "empty_vault",
        user_message: "This dataset has no live records available right now, so no payment was requested.",
        detail: "vault is empty",
      });
      return;
    }

    if (slug === "empty-after-pay") {
      if (!auth) {
        send(
          402,
          {
            error: "payment_required",
            error_code: "payment_required",
            user_message: "Payment is required to access this dataset. Complete the payment request and submit your payment proof.",
          },
          challengeHeaders
        );
        return;
      }
      send(422, {
        error: "dataset_empty",
        error_code: "empty_vault",
        user_message: "This dataset has no live records available right now, so no payment was requested.",
        detail: "paid query found an empty vault",
        refund_receipt: {
          status: "refunded",
          reason: "payload_corrupted",
          refunded_drops: 500000,
        },
      });
      return;
    }

    if (slug === "legacy-node") {
      if (!auth) {
        send(402, { error: "payment_required", message: "Payment Required" }, challengeHeaders);
        return;
      }
      send(402, {
        error: "insufficient_amount",
        message: "Integer settlement below challenged price",
        verification_error: "XRPL delivered drops are below the challenged price",
        status_code: 402,
        protocol: "storeback/1.2",
      });
      return;
    }

    const catalogFailures = {
      underpaid: "The payment amount is below the required price. Send a new payment for the full amount shown in the request.",
      memo_missing: "The XRP payment is missing its payment memo. Resend the payment with the payment reference in the memo.",
      challenge_expired: "This payment request has expired. Start a new request and pay with the new reference.",
      proof_replayed: "This payment has already been used. Send a new payment for a fresh request.",
    };
    if (catalogFailures[slug]) {
      if (!auth) {
        send(
          402,
          {
            error: "payment_required",
            error_code: "payment_required",
            user_message: "Payment is required to access this dataset. Complete the payment request and submit your payment proof.",
          },
          challengeHeaders
        );
        return;
      }
      send(402, {
        error: slug,
        error_code: slug,
        user_message: catalogFailures[slug],
        detail: `settlement rejected: ${slug}`,
        verification_error: `settlement rejected: ${slug}`,
      });
      return;
    }

    if (!auth) {
      send(
        402,
        {
          error: "payment_required",
          error_code: "payment_required",
          user_message: "Payment is required to access this dataset. Complete the payment request and submit your payment proof.",
        },
        challengeHeaders
      );
      return;
    }

    send(200, { status: "success", resource_slug: slug, data: [] });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${address.port}`,
      });
    });
  });
}

test("TypeScript SDK StorebackError catalog", async (t) => {
  const mock = await startCatalogServer();
  t.after(() => mock.server.close());

  const proof = {
    chain: "xrpl",
    txHash: "TESTTX",
    nonce: challengeHeaders["X-Storeback-Nonce"],
  };
  const client = new StorebackClient({
    baseUrl: mock.baseUrl,
    paymentSigner: async (challenge) => ({
      chain: "xrpl",
      txHash: "TESTTX",
      nonce: challenge.nonce,
      amountDrops: challenge.priceDrops,
    }),
  });

  await t.test("canonical error code tuple has 23 values", () => {
    assert.equal(STOREBACK_ERROR_CODES.length, 23);
    assert.equal(new Set(STOREBACK_ERROR_CODES).size, 23);
    assert.deepEqual(DEFAULT_USER_MESSAGES, canonicalUserMessages);
  });

  await t.test("StorebackError uses name and formatted message", () => {
    const err = new StorebackError(
      402,
      "underpaid",
      "The payment amount is below the required price. Send a new payment for the full amount shown in the request."
    );
    assert.equal(err.name, "StorebackError");
    assert.equal(
      err.message,
      "[underpaid] (HTTP 402): The payment amount is below the required price. Send a new payment for the full amount shown in the request."
    );
  });

  await t.test("402 post-payment failures surface error_code and user_message", async () => {
    for (const slug of ["underpaid", "memo_missing", "challenge_expired", "proof_replayed"]) {
      await assert.rejects(
        () => client.query(slug, { proof }),
        (err) => {
          assert.equal(err instanceof StorebackError, true);
          assert.equal(err.statusCode, 402);
          assert.equal(err.errorCode, slug);
          assert.ok(err.userMessage);
          assert.equal(err.payload.error_code, slug);
          return true;
        }
      );
    }
  });

  await t.test("403 storeback_disabled surfaces on manifest", async () => {
    await assert.rejects(
      () => client.getManifest(),
      (err) => {
        assert.equal(err instanceof StorebackError, true);
        assert.equal(err.statusCode, 403);
        assert.equal(err.errorCode, "storeback_disabled");
        assert.equal(err.userMessage, "Storeback sharing is currently turned off on this device.");
        assert.equal(err.payload.detail, "manifest endpoint disabled");
        return true;
      }
    );
  });

  await t.test("404 empty_vault and resource_not_found surface payload", async () => {
    await assert.rejects(
      () => client.query("empty-catalog"),
      (err) => {
        assert.equal(err.statusCode, 404);
        assert.equal(err.errorCode, "empty_vault");
        assert.equal(err.payload.error_code, "empty_vault");
        return true;
      }
    );
    await assert.rejects(
      () => client.query("missing-dataset"),
      (err) => {
        assert.equal(err.statusCode, 404);
        assert.equal(err.errorCode, "resource_not_found");
        assert.ok(err.userMessage);
        return true;
      }
    );
  });

  await t.test("422 empty_vault includes refund receipt payload", async () => {
    await assert.rejects(
      () => client.query("empty-after-pay", { proof }),
      (err) => {
        assert.equal(err.statusCode, 422);
        assert.equal(err.errorCode, "empty_vault");
        assert.equal(err.userMessage, "This dataset has no live records available right now, so no payment was requested.");
        assert.equal(err.payload.refund_receipt.status, "refunded");
        assert.equal(err.payload.refund_receipt.refunded_drops, 500000);
        return true;
      }
    );
  });

  await t.test("legacy response without error_code falls back", async () => {
    await assert.rejects(
      () => client.query("legacy-node", { proof }),
      (err) => {
        assert.equal(err.statusCode, 402);
        assert.equal(err.errorCode, "underpaid");
        assert.equal(err.userMessage, "Integer settlement below challenged price");
        assert.equal(err.detail, "XRPL delivered drops are below the challenged price");
        assert.equal(err.payload.error_code, undefined);
        assert.equal(err.payload.user_message, undefined);
        return true;
      }
    );
  });

  await t.test("parser falls back to HTTP status text", () => {
    const err = parseStorebackError(500, "", "Internal Server Error");
    assert.equal(err.statusCode, 500);
    assert.equal(err.userMessage, "Internal Server Error");
    assert.equal(err.message, "[invalid_request] (HTTP 500): Internal Server Error");
  });

  await t.test("query without autoPay raises payment_required", async () => {
    const unpaid = new StorebackClient({ baseUrl: mock.baseUrl, autoPay: false });
    await assert.rejects(
      () => unpaid.query("inventory-precision-parts"),
      (err) => {
        assert.equal(err.statusCode, 402);
        assert.equal(err.errorCode, "payment_required");
        assert.ok(err.userMessage);
        return true;
      }
    );
  });
});
