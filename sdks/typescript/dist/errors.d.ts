/**
 * Structured Storeback protocol errors (RFC-0402 additive error catalog).
 *
 * Newer seller nodes return stable `error_code` and plain-language `user_message`
 * fields alongside legacy keys (`error`, `detail`, `verification_error`, `message`).
 */
export declare const STOREBACK_ERROR_CODES: readonly ["payment_required", "challenge_expired", "nonce_unknown", "nonce_missing", "nonce_consumed", "nonce_resource_mismatch", "proof_replayed", "underpaid", "memo_missing", "memo_mismatch", "recipient_mismatch", "invalid_token_contract", "insufficient_confirmations", "tx_not_validated", "rpc_unavailable", "simulated_proof_rejected", "seller_not_configured", "empty_vault", "resource_not_found", "storeback_disabled", "invalid_proof_format", "invalid_request", "settlement_rejected"];
export type StorebackErrorCode = (typeof STOREBACK_ERROR_CODES)[number];
export declare const DEFAULT_USER_MESSAGES: Record<StorebackErrorCode, string>;
export declare class StorebackError extends Error {
    readonly statusCode: number;
    readonly errorCode: StorebackErrorCode | string;
    readonly userMessage: string;
    readonly detail?: string;
    readonly payload?: Record<string, unknown>;
    constructor(statusCode: number, errorCode: StorebackErrorCode | string, userMessage: string, detail?: string, payload?: Record<string, unknown>);
}
/**
 * Build a `StorebackError` from an HTTP status and JSON/legacy error body.
 *
 * Prefers additive `error_code` / `user_message`. Falls back to legacy
 * `detail`, `verification_error`, `message`, `error`, then HTTP status text.
 */
export declare function parseStorebackError(statusCode: number, body?: unknown, statusText?: string): StorebackError;
