/**
 * Structured Storeback protocol errors (RFC-0402 additive error catalog).
 *
 * Newer seller nodes return stable `error_code` and plain-language `user_message`
 * fields alongside legacy keys (`error`, `detail`, `verification_error`, `message`).
 */

export const STOREBACK_ERROR_CODES = [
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
] as const;

export type StorebackErrorCode = (typeof STOREBACK_ERROR_CODES)[number];

export const DEFAULT_USER_MESSAGES: Record<StorebackErrorCode, string> = {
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

const LEGACY_ERROR_CODE_MAP: Record<string, StorebackErrorCode> = {
  payment_required: "payment_required",
  challenge_expired: "challenge_expired",
  nonce_mismatch: "nonce_unknown",
  nonce_replayed: "nonce_consumed",
  tx_replayed: "proof_replayed",
  insufficient_amount: "underpaid",
  recipient_mismatch: "recipient_mismatch",
  digest_mismatch: "settlement_rejected",
  invalid_proof: "invalid_proof_format",
  unsupported_chain: "settlement_rejected",
  invalid_request: "invalid_request",
  unknown_slug: "resource_not_found",
  dataset_not_found: "resource_not_found",
  dataset_empty: "empty_vault",
  missing_slug: "invalid_request",
};

const STATUS_FALLBACK_CODES: Record<number, StorebackErrorCode> = {
  402: "payment_required",
  403: "storeback_disabled",
  404: "resource_not_found",
  422: "invalid_request",
};

export class StorebackError extends Error {
  readonly statusCode: number;
  readonly errorCode: StorebackErrorCode | string;
  readonly userMessage: string;
  readonly detail?: string;
  readonly payload?: Record<string, unknown>;

  constructor(
    statusCode: number,
    errorCode: StorebackErrorCode | string,
    userMessage: string,
    detail?: string,
    payload?: Record<string, unknown>
  ) {
    super(`[${errorCode}] (HTTP ${statusCode}): ${userMessage}`);
    this.name = "StorebackError";
    this.statusCode = statusCode;
    this.errorCode = errorCode;
    this.userMessage = userMessage;
    this.detail = detail;
    this.payload = payload;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

function asText(value: unknown): string | undefined {
  if (typeof value === "string") {
    const text = value.trim();
    return text ? text : undefined;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return undefined;
}

function decodePayload(
  body: unknown
): Record<string, unknown> | undefined {
  if (body == null) {
    return undefined;
  }
  if (typeof body === "object" && !Array.isArray(body)) {
    return body as Record<string, unknown>;
  }
  const text = typeof body === "string" ? body.trim() : String(body).trim();
  if (!text) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { raw: parsed };
  } catch {
    return { raw: text };
  }
}

function inferCodeFromText(text: string | undefined): StorebackErrorCode | undefined {
  if (!text) {
    return undefined;
  }
  const lowered = text.toLowerCase();
  const checks: Array<[StorebackErrorCode, string[]]> = [
    ["challenge_expired", ["expired", "ttl"]],
    ["nonce_missing", ["missing nonce", "nonce is missing"]],
    ["nonce_consumed", ["nonce already", "nonce has already"]],
    ["proof_replayed", ["already redeemed", "replay"]],
    ["underpaid", ["below the challenged", "underpaid", "insufficient"]],
    ["memo_missing", ["missing the required storeback memo", "memo missing", "no memos"]],
    ["memo_mismatch", ["memo does not", "memo mismatch"]],
    ["recipient_mismatch", ["destination does not match", "wrong recipient", "recipient"]],
    ["invalid_token_contract", ["token contract", "usdc contract"]],
    ["insufficient_confirmations", ["confirmation"]],
    ["tx_not_validated", ["not validated", "receipt not found"]],
    ["rpc_unavailable", ["rpc error", "rpc json"]],
    ["simulated_proof_rejected", ["demo proof", "0xdemo_"]],
    ["empty_vault", ["no records", "dataset has no", "empty"]],
    ["resource_not_found", ["not found", "unknown slug", "does not exist"]],
    ["storeback_disabled", ["disabled"]],
    ["invalid_proof_format", ["malformed", "invalid payment proof", "must start with x402"]],
    ["invalid_request", ["slug is required", "missing slug"]],
    ["nonce_unknown", ["nonce is missing, unknown", "unknown nonce", "nonce"]],
  ];
  for (const [code, needles] of checks) {
    if (needles.some((needle) => lowered.includes(needle))) {
      return code;
    }
  }
  return undefined;
}

/**
 * Build a `StorebackError` from an HTTP status and JSON/legacy error body.
 *
 * Prefers additive `error_code` / `user_message`. Falls back to legacy
 * `detail`, `verification_error`, `message`, `error`, then HTTP status text.
 */
export function parseStorebackError(
  statusCode: number,
  body?: unknown,
  statusText?: string
): StorebackError {
  const payload = decodePayload(body);
  const data = payload ?? {};

  const rawCode = asText(data.error_code);
  const legacyError = asText(data.error);
  const detail =
    asText(data.detail) || asText(data.verification_error) || asText(data.message);
  let userMessage = asText(data.user_message);

  let errorCode: StorebackErrorCode | string | undefined = rawCode;
  if (!errorCode && legacyError) {
    errorCode = LEGACY_ERROR_CODE_MAP[legacyError] ?? legacyError;
  }
  if (!errorCode) {
    errorCode = inferCodeFromText(detail) || inferCodeFromText(legacyError);
  }
  if (!errorCode) {
    errorCode = STATUS_FALLBACK_CODES[statusCode] ?? "invalid_request";
  }

  if (!userMessage) {
    userMessage =
      asText(data.message) ||
      detail ||
      (legacyError && legacyError.includes(" ") ? legacyError : undefined) ||
      asText(statusText) ||
      DEFAULT_USER_MESSAGES[errorCode as StorebackErrorCode] ||
      legacyError ||
      `Storeback request failed with HTTP ${statusCode}`;
  }

  return new StorebackError(statusCode, errorCode, userMessage, detail, payload);
}
