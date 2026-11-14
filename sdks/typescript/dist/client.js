"use strict";
/**
 * Storeback Protocol Client (TypeScript — RFC-0402 v1.1)
 * Enables autonomous machine-to-machine micropayments and sovereign data vending.
 */
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.StorebackClient = void 0;
function encodeBase64Utf8(input) {
    const g = globalThis;
    if (g.Buffer && typeof g.Buffer.from === "function") {
        return g.Buffer.from(input, "utf-8").toString("base64");
    }
    return btoa(input);
}
function toHexUtf8(input) {
    return Array.from(new TextEncoder().encode(input))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("")
        .toUpperCase();
}
class StorebackClient {
    constructor(config = {}) {
        this.config = {
            baseUrl: "http://localhost:8090",
            xrplWssUrl: "wss://xrplcluster.com",
            preferredChain: "xrpl",
            timeoutMs: 15000,
            ...config,
        };
    }
    /**
     * Resolves either a dataset slug or a full HTTP(S) URL into a queryable endpoint
     */
    resolveEndpoint(slugOrUrl) {
        if (slugOrUrl.startsWith("http://") || slugOrUrl.startsWith("https://")) {
            return slugOrUrl;
        }
        const base = (this.config.baseUrl || "http://localhost:8090").replace(/\/+$/, "");
        return `${base}/v1/vault/storeback/query?slug=${encodeURIComponent(slugOrUrl)}`;
    }
    /**
     * Fetches the host's signed JSON-LD DataCatalog manifest
     */
    async getManifest() {
        const base = (this.config.baseUrl || "http://localhost:8090").replace(/\/+$/, "");
        const res = await fetch(`${base}/v1/vault/storeback/manifest`, { method: "GET" });
        if (!res.ok) {
            throw new Error(`Failed to fetch Storeback manifest: ${res.status} ${res.statusText}`);
        }
        return (await res.json());
    }
    /**
     * Probes endpoint to extract RFC-0402 v1.1 HTTP challenge
     */
    async getChallenge(slugOrUrl) {
        const endpointUrl = this.resolveEndpoint(slugOrUrl);
        const res = await fetch(endpointUrl, { method: "GET" });
        if (res.status !== 402) {
            throw new Error(`Expected HTTP 402 Payment Required, received ${res.status}`);
        }
        const h = res.headers;
        const drops = parseInt(h.get("x-402-price-drops") || "0", 10);
        const xrp = parseFloat(h.get("x-402-price-xrp") || (drops / 1000000).toString());
        const rawMicros = h.get("x-402-price-usdc-micros") ?? h.get("x-402-price-usdc-micro");
        const micros = rawMicros !== null
            ? parseInt(rawMicros, 10)
            : Math.round(parseFloat(h.get("x-402-price-usdc") || "0") * 1000000);
        const usdc = parseFloat(h.get("x-402-price-usdc") || (micros / 1000000).toString());
        const authAttr = h.get("www-authenticate") || 'x402 realm="Storeback Sovereign Data Vending"';
        const realmMatch = authAttr.match(/realm="([^"]+)"/i);
        return {
            version: h.get("x-402-version") || "1.1",
            realm: realmMatch ? realmMatch[1] : "Storeback Sovereign Data Vending",
            slug: h.get("x-402-slug") || "",
            priceDrops: drops,
            priceXrp: xrp,
            priceUsdcMicros: micros,
            priceUsdc: usdc,
            recipientXrpl: h.get("x-402-recipient-xrpl") || "",
            recipientBaseUsdc: h.get("x-402-recipient-base-usdc") || h.get("x-402-recipient-base") || "",
            nonce: h.get("x-402-nonce") || "",
            expiresAt: parseInt(h.get("x-402-expires") || "0", 10),
            digest: h.get("x-402-digest") || undefined,
        };
    }
    /**
     * Builds a localhost-only simulated proof (`0xDEMO_...`) for local test benches.
     * Live Storeback verifiers reject `0xDEMO_` proofs from non-loopback IPs.
     */
    static createLocalhostSimulatedProof(challenge, chain = "xrpl") {
        const rand = Array.from({ length: 58 }, () => Math.floor(Math.random() * 16).toString(16))
            .join("")
            .toUpperCase();
        return {
            chain,
            txHash: `0xDEMO_${rand}`,
            nonce: challenge.nonce,
            amountDrops: chain === "xrpl" ? challenge.priceDrops : undefined,
            amountUsdcMicros: chain === "base" ? challenge.priceUsdcMicros : undefined,
        };
    }
    /**
     * Signs and submits an on-chain micropayment satisfying `challenge`.
     * Uses `paymentSigner` callback when supplied, or optional `xrpl` peer package when `xrplSecret` is set.
     */
    async signAndSubmitPayment(challenge) {
        if (this.config.paymentSigner) {
            return await this.config.paymentSigner(challenge);
        }
        if (this.config.xrplSecret) {
            let xrplMod;
            try {
                // Dynamic load so `@storeback/sdk` stays zero-dependency when using a custom signer
                const xrplPkg = "xrpl";
                xrplMod = await Promise.resolve(`${xrplPkg}`).then(s => __importStar(require(s)));
            }
            catch {
                throw new Error("Optional peer dependency `xrpl` is required when `xrplSecret` is set. " +
                    "Run `npm install xrpl` or supply a custom `paymentSigner` callback.");
            }
            if (!challenge.recipientXrpl || challenge.priceDrops <= 0) {
                throw new Error("Challenge does not specify a valid XRPL recipient and drop price.");
            }
            const client = new xrplMod.Client(this.config.xrplWssUrl || "wss://xrplcluster.com");
            await client.connect();
            try {
                const wallet = xrplMod.Wallet.fromSeed(this.config.xrplSecret);
                const prepared = await client.autofill({
                    TransactionType: "Payment",
                    Account: wallet.address,
                    Amount: String(challenge.priceDrops),
                    Destination: challenge.recipientXrpl,
                    Memos: [
                        {
                            Memo: {
                                MemoData: toHexUtf8(challenge.nonce),
                                MemoType: toHexUtf8("storeback/x402"),
                            },
                        },
                    ],
                });
                const signed = wallet.sign(prepared);
                const result = await client.submitAndWait(signed.tx_blob);
                return {
                    chain: "xrpl",
                    txHash: signed.hash || result?.result?.hash,
                    nonce: challenge.nonce,
                    amountDrops: challenge.priceDrops,
                    payerAddress: wallet.address,
                };
            }
            finally {
                await client.disconnect();
            }
        }
        throw new Error("No payment signer configured. Pass `paymentSigner: async (challenge) => proof` or `xrplSecret` " +
            "(with `npm install xrpl`), or pass `{ proof }` to `client.query(...)`.");
    }
    /**
     * Queries protected endpoint with verified payment proof
     */
    async queryWithProof(slugOrUrl, proof, options = {}) {
        const endpointUrl = this.resolveEndpoint(slugOrUrl);
        const headers = {};
        if (options.useXPayment) {
            const payload = {
                chain: proof.chain,
                network: proof.chain,
                tx_hash: proof.txHash,
                nonce: proof.nonce,
            };
            headers["X-PAYMENT"] = encodeBase64Utf8(JSON.stringify(payload));
        }
        else {
            headers["Authorization"] = `x402 tx_hash=${proof.txHash} nonce=${proof.nonce} chain=${proof.chain}`;
        }
        const res = await fetch(endpointUrl, {
            method: "GET",
            headers,
        });
        if (res.status === 200) {
            return (await res.json());
        }
        else if (res.status === 402) {
            const body = await res.json().catch(() => ({}));
            throw new Error(`HTTP 402 Payment Failed: ${body.verification_error || "Invalid proof"}`);
        }
        else {
            throw new Error(`HTTP Request failed with status ${res.status}: ${res.statusText}`);
        }
    }
    /**
     * End-to-end RFC-0402 v1.1 query:
     * Probes for `HTTP 402` challenge, signs/obtains `X402Proof`, and returns synthesized JSON.
     */
    async query(slugOrUrl, options = {}) {
        const proof = options.proof ?? (await this.signAndSubmitPayment(await this.getChallenge(slugOrUrl)));
        return this.queryWithProof(slugOrUrl, proof, { useXPayment: options.useXPayment });
    }
}
exports.StorebackClient = StorebackClient;
