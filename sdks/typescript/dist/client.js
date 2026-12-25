"use strict";
/**
 * Storeback Protocol Client (TypeScript — RFC-0402 v1.2)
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
exports.StorebackClient = exports.XRPL_MEMO_TYPE = exports.DEFAULT_MANIFEST_PATH = exports.DEFAULT_QUERY_PATH = void 0;
exports.canonicalDigestPayload = canonicalDigestPayload;
exports.computeDigestHex = computeDigestHex;
const errors_1 = require("./errors");
exports.DEFAULT_QUERY_PATH = "/v1/storeback/query";
exports.DEFAULT_MANIFEST_PATH = "/v1/storeback/manifest";
exports.XRPL_MEMO_TYPE = "storeback/x402";
const BASE_MAINNET_USDC_CONTRACT = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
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
function headerValue(headers, suffix) {
    return headers.get(`x-storeback-${suffix}`) ?? headers.get(`x-402-${suffix}`);
}
function normalizePath(path) {
    return path.startsWith("/") ? path : `/${path}`;
}
function canonicalDigestPayload(challenge) {
    return [
        "storeback-v1.2-digest",
        challenge.version,
        challenge.slug,
        String(challenge.priceDrops),
        String(challenge.priceUsdcMicros),
        challenge.recipientXrpl,
        challenge.recipientBaseUsdc,
        challenge.nonce,
        String(challenge.expiresAt),
    ].join("\n");
}
async function computeDigestHex(key, payload) {
    const encoder = new TextEncoder();
    const keyBytes = encoder.encode(key);
    if (keyBytes.length < 32) {
        throw new Error("Digest key must be at least 32 bytes");
    }
    const cryptoKey = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signature = await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(payload));
    return Array.from(new Uint8Array(signature))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
}
class StorebackClient {
    constructor(config = {}) {
        this.config = {
            baseUrl: "http://localhost:8090",
            xrplWssUrl: "wss://xrplcluster.com",
            baseRpcUrl: "https://mainnet.base.org",
            preferredChain: "xrpl",
            timeoutMs: 15000,
            queryPath: exports.DEFAULT_QUERY_PATH,
            manifestPath: exports.DEFAULT_MANIFEST_PATH,
            slugQueryParam: "slug",
            autoPay: true,
            ...config,
        };
        this.config.queryPath = normalizePath(this.config.queryPath || exports.DEFAULT_QUERY_PATH);
        this.config.manifestPath = normalizePath(this.config.manifestPath || exports.DEFAULT_MANIFEST_PATH);
    }
    /**
     * Resolves either a dataset slug or a full HTTP(S) URL into a queryable endpoint
     */
    resolveEndpoint(slugOrUrl) {
        if (slugOrUrl.startsWith("http://") || slugOrUrl.startsWith("https://")) {
            return slugOrUrl;
        }
        const base = (this.config.baseUrl || "http://localhost:8090").replace(/\/+$/, "");
        const param = encodeURIComponent(this.config.slugQueryParam || "slug");
        return `${base}${this.config.queryPath}?${param}=${encodeURIComponent(slugOrUrl)}`;
    }
    /**
     * Fetches the host's signed JSON-LD DataCatalog manifest
     */
    async getManifest() {
        const base = (this.config.baseUrl || "http://localhost:8090").replace(/\/+$/, "");
        const res = await fetch(`${base}${this.config.manifestPath}`, { method: "GET" });
        if (!res.ok) {
            throw (0, errors_1.parseStorebackError)(res.status, await res.text(), res.statusText);
        }
        return (await res.json());
    }
    /**
     * Probes endpoint to extract RFC-0402 v1.2 HTTP challenge
     */
    async getChallenge(slugOrUrl) {
        const endpointUrl = this.resolveEndpoint(slugOrUrl);
        const res = await fetch(endpointUrl, { method: "GET" });
        if (res.status !== 402) {
            throw (0, errors_1.parseStorebackError)(res.status, await res.text(), res.statusText);
        }
        return this.challengeFromResponse(res);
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
     * Uses `paymentSigner` callback when supplied, optional `xrpl` peer signing,
     * or optional `ethers` peer signing for Base USDC.
     */
    async signAndSubmitPayment(challenge) {
        if (this.config.paymentSigner) {
            return await this.config.paymentSigner(challenge);
        }
        if (this.config.preferredChain === "base" && this.config.basePrivateKey) {
            return this.signBaseUsdcPayment(challenge);
        }
        if (this.config.preferredChain === "xrpl" && this.config.xrplSecret) {
            return this.signXrplPayment(challenge);
        }
        if (this.config.xrplSecret) {
            return this.signXrplPayment(challenge);
        }
        if (this.config.basePrivateKey) {
            return this.signBaseUsdcPayment(challenge);
        }
        throw new Error("No payment signer configured. Pass `paymentSigner: async (challenge) => proof`, `xrplSecret` " +
            "(with `npm install xrpl`), or `basePrivateKey` (with `npm install ethers`), or pass `{ proof }` to `client.query(...)`.");
    }
    async signXrplPayment(challenge) {
        let xrplMod;
        try {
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
                            MemoType: toHexUtf8(exports.XRPL_MEMO_TYPE),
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
    async signBaseUsdcPayment(challenge) {
        let ethersMod;
        try {
            const ethersPkg = "ethers";
            ethersMod = await Promise.resolve(`${ethersPkg}`).then(s => __importStar(require(s)));
        }
        catch {
            throw new Error("Optional peer dependency `ethers` is required when `basePrivateKey` is set. " +
                "Run `npm install ethers` or supply a custom `paymentSigner` callback.");
        }
        if (!challenge.recipientBaseUsdc || challenge.priceUsdcMicros <= 0) {
            throw new Error("Challenge does not specify a valid Base USDC recipient and micro-USDC price.");
        }
        const provider = new ethersMod.JsonRpcProvider(this.config.baseRpcUrl || "https://mainnet.base.org");
        const wallet = new ethersMod.Wallet(this.config.basePrivateKey, provider);
        const contract = new ethersMod.Contract(BASE_MAINNET_USDC_CONTRACT, ["function transfer(address to, uint256 value) returns (bool)"], wallet);
        const tx = await contract.transfer(challenge.recipientBaseUsdc, BigInt(challenge.priceUsdcMicros));
        const receipt = await tx.wait();
        return {
            chain: "base",
            txHash: receipt?.hash || tx.hash,
            nonce: challenge.nonce,
            amountUsdcMicros: challenge.priceUsdcMicros,
            payerAddress: wallet.address,
        };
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
        throw (0, errors_1.parseStorebackError)(res.status, await res.text(), res.statusText);
    }
    hasPaymentMethod() {
        return Boolean(this.config.paymentSigner || this.config.xrplSecret || this.config.basePrivateKey);
    }
    /**
     * End-to-end RFC-0402 v1.2 query:
     * Probes for `HTTP 402` challenge, signs/obtains `X402Proof`, and returns synthesized JSON.
     */
    async query(slugOrUrl, options = {}) {
        if (!options.proof) {
            const endpointUrl = this.resolveEndpoint(slugOrUrl);
            const probe = await fetch(endpointUrl, { method: "GET" });
            if (probe.status === 200) {
                return (await probe.json());
            }
            if (probe.status !== 402) {
                throw (0, errors_1.parseStorebackError)(probe.status, await probe.text(), probe.statusText);
            }
            if (!this.config.autoPay || !this.hasPaymentMethod()) {
                throw (0, errors_1.parseStorebackError)(probe.status, await probe.text(), probe.statusText || "Payment Required");
            }
            const challenge = await this.challengeFromResponse(probe);
            const proof = await this.signAndSubmitPayment(challenge);
            return this.queryWithProof(slugOrUrl, proof, { useXPayment: options.useXPayment });
        }
        return this.queryWithProof(slugOrUrl, options.proof, { useXPayment: options.useXPayment });
    }
    async challengeFromResponse(res) {
        const h = res.headers;
        const drops = parseInt(headerValue(h, "price-drops") || "0", 10);
        const rawXrp = headerValue(h, "price-xrp");
        const xrp = parseFloat(rawXrp || (drops / 1000000).toString());
        const rawMicros = headerValue(h, "price-usdc-micros") ?? headerValue(h, "price-usdc-micro");
        const rawUsdc = headerValue(h, "price-usdc");
        const micros = rawMicros !== null
            ? parseInt(rawMicros, 10)
            : Math.round(parseFloat(rawUsdc || "0") * 1000000);
        const usdc = parseFloat(rawUsdc || (micros / 1000000).toString());
        const authAttr = h.get("www-authenticate") || 'x402 realm="Storeback Sovereign Data Vending"';
        const realmMatch = authAttr.match(/realm="([^"]+)"/i);
        return {
            version: headerValue(h, "version") || "1.2",
            realm: realmMatch ? realmMatch[1] : "Storeback Sovereign Data Vending",
            slug: headerValue(h, "slug") || "",
            priceDrops: drops,
            priceXrp: xrp,
            priceUsdcMicros: micros,
            priceUsdc: usdc,
            recipientXrpl: headerValue(h, "recipient-xrpl") || "",
            recipientBaseUsdc: headerValue(h, "recipient-base-usdc") || headerValue(h, "recipient-base") || "",
            nonce: headerValue(h, "nonce") || "",
            expiresAt: parseInt(headerValue(h, "expires") || "0", 10),
            digest: headerValue(h, "digest") || undefined,
        };
    }
}
exports.StorebackClient = StorebackClient;
