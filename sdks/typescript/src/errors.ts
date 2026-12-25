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
  payment_required: "Payment is required before this dataset can be returned.",
  challenge_expired: "This payment challenge has expired. Request a new challenge and try again.",
  nonce_unknown: "The payment nonce is not recognized by this seller.",
  nonce_missing: "The payment proof is missing a nonce.",
  nonce_consumed: "This payment nonce has already been used.",
  nonce_resource_mismatch: "This payment nonce was issued for a different dataset.",
  proof_replayed: "This payment proof has already been redeemed.",
  underpaid: "The payment amount is below the challenged price.",
  memo_missing: "The XRPL payment is missing the required Storeback memo.",
  memo_mismatch: "The XRPL memo does not match the challenge nonce.",
  recipient_mismatch: "The payment was sent to the wrong recipient address.",
  invalid_token_contract: "The token contract is not the expected USDC contract.",
  insufficient_confirmations: "The payment does not yet have enough confirmations.",
  tx_not_validated: "The transaction has not been validated on-chain.",
  rpc_unavailable: "The settlement network is temporarily unavailable. Try again shortly.",
  simulated_proof_rejected: "Simulated demo proofs are not accepted by this seller.",
  seller_not_configured: "This seller is not fully configured to accept payments.",
  empty_vault: "This dataset has no records to return.",
  resource_not_found: "The requested dataset was not found.",
  storeback_disabled: "Storeback queries are disabled on this node.",
  invalid_proof_format: "The payment proof is malformed.",
  invalid_request: "The request is missing required fields or is malformed.",
  settlement_rejected: "The payment could not be verified.",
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
