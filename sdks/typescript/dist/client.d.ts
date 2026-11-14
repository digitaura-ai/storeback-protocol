/**
 * Storeback Protocol Client (TypeScript — RFC-0402 v1.1)
 * Enables autonomous machine-to-machine micropayments and sovereign data vending.
 */
import { PaymentChain, PaymentSigner, StorebackResponse, X402Challenge, X402Proof } from "./types";
export interface StorebackClientConfig {
    baseUrl?: string;
    xrplSecret?: string;
    xrplWssUrl?: string;
    basePrivateKey?: string;
    paymentSigner?: PaymentSigner;
    preferredChain?: PaymentChain;
    timeoutMs?: number;
}
export declare class StorebackClient {
    private config;
    constructor(config?: StorebackClientConfig);
    /**
     * Resolves either a dataset slug or a full HTTP(S) URL into a queryable endpoint
     */
    resolveEndpoint(slugOrUrl: string): string;
    /**
     * Fetches the host's signed JSON-LD DataCatalog manifest
     */
    getManifest(): Promise<Record<string, any>>;
    /**
     * Probes endpoint to extract RFC-0402 v1.1 HTTP challenge
     */
    getChallenge(slugOrUrl: string): Promise<X402Challenge>;
    /**
     * Builds a localhost-only simulated proof (`0xDEMO_...`) for local test benches.
     * Live Storeback verifiers reject `0xDEMO_` proofs from non-loopback IPs.
     */
    static createLocalhostSimulatedProof(challenge: X402Challenge, chain?: PaymentChain): X402Proof;
    /**
     * Signs and submits an on-chain micropayment satisfying `challenge`.
     * Uses `paymentSigner` callback when supplied, or optional `xrpl` peer package when `xrplSecret` is set.
     */
    signAndSubmitPayment(challenge: X402Challenge): Promise<X402Proof>;
    /**
     * Queries protected endpoint with verified payment proof
     */
    queryWithProof<T = any>(slugOrUrl: string, proof: X402Proof, options?: {
        useXPayment?: boolean;
    }): Promise<StorebackResponse<T>>;
    /**
     * End-to-end RFC-0402 v1.1 query:
     * Probes for `HTTP 402` challenge, signs/obtains `X402Proof`, and returns synthesized JSON.
     */
    query<T = any>(slugOrUrl: string, options?: {
        proof?: X402Proof;
        useXPayment?: boolean;
    }): Promise<StorebackResponse<T>>;
}
