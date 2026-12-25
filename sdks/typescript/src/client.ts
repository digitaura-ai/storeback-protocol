/**
 * Storeback Protocol Client (TypeScript — RFC-0402 v1.2)
 * Enables autonomous machine-to-machine micropayments and sovereign data vending.
 */

import { parseStorebackError } from "./errors";
import { PaymentChain, PaymentSigner, StorebackResponse, X402Challenge, X402Proof } from "./types";

export interface StorebackClientConfig {
  baseUrl?: string;
  xrplSecret?: string;
  xrplWssUrl?: string;
  basePrivateKey?: string;
  baseRpcUrl?: string;
  paymentSigner?: PaymentSigner;
  preferredChain?: PaymentChain;
  timeoutMs?: number;
  queryPath?: string;
  manifestPath?: string;
  slugQueryParam?: string;
  autoPay?: boolean;
}

export const DEFAULT_QUERY_PATH = "/v1/storeback/query";
export const DEFAULT_MANIFEST_PATH = "/v1/storeback/manifest";
export const XRPL_MEMO_TYPE = "storeback/x402";
const BASE_MAINNET_USDC_CONTRACT = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

function encodeBase64Utf8(input: string): string {
  const g = globalThis as Record<string, any>;
  if (g.Buffer && typeof g.Buffer.from === "function") {
    return g.Buffer.from(input, "utf-8").toString("base64");
  }
  return btoa(input);
}

function toHexUtf8(input: string): string {
  return Array.from(new TextEncoder().encode(input))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

function headerValue(headers: Headers, suffix: string): string | null {
  return headers.get(`x-storeback-${suffix}`) ?? headers.get(`x-402-${suffix}`);
}

function normalizePath(path: string): string {
  return path.startsWith("/") ? path : `/${path}`;
}

export function canonicalDigestPayload(challenge: Pick<
  X402Challenge,
  | "version"
  | "slug"
  | "priceDrops"
  | "priceUsdcMicros"
  | "recipientXrpl"
  | "recipientBaseUsdc"
  | "nonce"
  | "expiresAt"
>): string {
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

export async function computeDigestHex(key: string, payload: string): Promise<string> {
  const encoder = new TextEncoder();
  const keyBytes = encoder.encode(key);
  if (keyBytes.length < 32) {
    throw new Error("Digest key must be at least 32 bytes");
  }
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(payload));
  return Array.from(new Uint8Array(signature))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export class StorebackClient {
  private config: Required<
    Pick<
      StorebackClientConfig,
      "baseUrl" | "xrplWssUrl" | "baseRpcUrl" | "preferredChain" | "timeoutMs" | "queryPath" | "manifestPath" | "slugQueryParam" | "autoPay"
    >
  > &
    StorebackClientConfig;

  constructor(config: StorebackClientConfig = {}) {
    this.config = {
      baseUrl: "http://localhost:8090",
      xrplWssUrl: "wss://xrplcluster.com",
      baseRpcUrl: "https://mainnet.base.org",
      preferredChain: "xrpl",
      timeoutMs: 15000,
      queryPath: DEFAULT_QUERY_PATH,
      manifestPath: DEFAULT_MANIFEST_PATH,
      slugQueryParam: "slug",
      autoPay: true,
      ...config,
    };
    this.config.queryPath = normalizePath(this.config.queryPath || DEFAULT_QUERY_PATH);
    this.config.manifestPath = normalizePath(this.config.manifestPath || DEFAULT_MANIFEST_PATH);
  }

  /**
   * Resolves either a dataset slug or a full HTTP(S) URL into a queryable endpoint
   */
  resolveEndpoint(slugOrUrl: string): string {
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
  async getManifest(): Promise<Record<string, any>> {
    const base = (this.config.baseUrl || "http://localhost:8090").replace(/\/+$/, "");
    const res = await fetch(`${base}${this.config.manifestPath}`, { method: "GET" });
    if (!res.ok) {
      throw parseStorebackError(res.status, await res.text(), res.statusText);
    }
    return (await res.json()) as Record<string, any>;
  }

  /**
   * Probes endpoint to extract RFC-0402 v1.2 HTTP challenge
   */
  async getChallenge(slugOrUrl: string): Promise<X402Challenge> {
    const endpointUrl = this.resolveEndpoint(slugOrUrl);
    const res = await fetch(endpointUrl, { method: "GET" });
    if (res.status !== 402) {
      throw parseStorebackError(res.status, await res.text(), res.statusText);
    }
    return this.challengeFromResponse(res);
  }

  /**
   * Builds a localhost-only simulated proof (`0xDEMO_...`) for local test benches.
   * Live Storeback verifiers reject `0xDEMO_` proofs from non-loopback IPs.
   */
  static createLocalhostSimulatedProof(
    challenge: X402Challenge,
    chain: PaymentChain = "xrpl"
  ): X402Proof {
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
  async signAndSubmitPayment(challenge: X402Challenge): Promise<X402Proof> {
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

    throw new Error(
      "No payment signer configured. Pass `paymentSigner: async (challenge) => proof`, `xrplSecret` " +
      "(with `npm install xrpl`), or `basePrivateKey` (with `npm install ethers`), or pass `{ proof }` to `client.query(...)`."
    );
  }

  private async signXrplPayment(challenge: X402Challenge): Promise<X402Proof> {
    let xrplMod: any;
    try {
      const xrplPkg = "xrpl";
      xrplMod = await import(xrplPkg);
    } catch {
      throw new Error(
        "Optional peer dependency `xrpl` is required when `xrplSecret` is set. " +
        "Run `npm install xrpl` or supply a custom `paymentSigner` callback."
      );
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
              MemoType: toHexUtf8(XRPL_MEMO_TYPE),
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
    } finally {
      await client.disconnect();
    }
  }

  private async signBaseUsdcPayment(challenge: X402Challenge): Promise<X402Proof> {
    let ethersMod: any;
    try {
      const ethersPkg = "ethers";
      ethersMod = await import(ethersPkg);
    } catch {
      throw new Error(
        "Optional peer dependency `ethers` is required when `basePrivateKey` is set. " +
        "Run `npm install ethers` or supply a custom `paymentSigner` callback."
      );
    }

    if (!challenge.recipientBaseUsdc || challenge.priceUsdcMicros <= 0) {
      throw new Error("Challenge does not specify a valid Base USDC recipient and micro-USDC price.");
    }

    const provider = new ethersMod.JsonRpcProvider(this.config.baseRpcUrl || "https://mainnet.base.org");
    const wallet = new ethersMod.Wallet(this.config.basePrivateKey, provider);
    const contract = new ethersMod.Contract(
      BASE_MAINNET_USDC_CONTRACT,
      ["function transfer(address to, uint256 value) returns (bool)"],
      wallet
    );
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
  async queryWithProof<T = any>(
    slugOrUrl: string,
    proof: X402Proof,
    options: { useXPayment?: boolean } = {}
  ): Promise<StorebackResponse<T>> {
    const endpointUrl = this.resolveEndpoint(slugOrUrl);
    const headers: Record<string, string> = {};

    if (options.useXPayment) {
      const payload = {
        chain: proof.chain,
        network: proof.chain,
        tx_hash: proof.txHash,
        nonce: proof.nonce,
      };
      headers["X-PAYMENT"] = encodeBase64Utf8(JSON.stringify(payload));
    } else {
      headers["Authorization"] = `x402 tx_hash=${proof.txHash} nonce=${proof.nonce} chain=${proof.chain}`;
    }

    const res = await fetch(endpointUrl, {
      method: "GET",
      headers,
    });

    if (res.status === 200) {
      return (await res.json()) as StorebackResponse<T>;
    }
    throw parseStorebackError(res.status, await res.text(), res.statusText);
  }

  private hasPaymentMethod(): boolean {
    return Boolean(
      this.config.paymentSigner || this.config.xrplSecret || this.config.basePrivateKey
    );
  }

  /**
   * End-to-end RFC-0402 v1.2 query:
   * Probes for `HTTP 402` challenge, signs/obtains `X402Proof`, and returns synthesized JSON.
   */
  async query<T = any>(
    slugOrUrl: string,
    options: { proof?: X402Proof; useXPayment?: boolean } = {}
  ): Promise<StorebackResponse<T>> {
    if (!options.proof) {
      const endpointUrl = this.resolveEndpoint(slugOrUrl);
      const probe = await fetch(endpointUrl, { method: "GET" });
      if (probe.status === 200) {
        return (await probe.json()) as StorebackResponse<T>;
      }
      if (probe.status !== 402) {
        throw parseStorebackError(probe.status, await probe.text(), probe.statusText);
      }
      if (!this.config.autoPay || !this.hasPaymentMethod()) {
        throw parseStorebackError(probe.status, await probe.text(), probe.statusText || "Payment Required");
      }
      const challenge = await this.challengeFromResponse(probe);
      const proof = await this.signAndSubmitPayment(challenge);
      return this.queryWithProof<T>(slugOrUrl, proof, { useXPayment: options.useXPayment });
    }
    return this.queryWithProof<T>(slugOrUrl, options.proof, { useXPayment: options.useXPayment });
  }

  private async challengeFromResponse(res: Response): Promise<X402Challenge> {
    const h = res.headers;
    const drops = parseInt(headerValue(h, "price-drops") || "0", 10);
    const rawXrp = headerValue(h, "price-xrp");
    const xrp = parseFloat(rawXrp || (drops / 1_000_000).toString());
    const rawMicros = headerValue(h, "price-usdc-micros") ?? headerValue(h, "price-usdc-micro");
    const rawUsdc = headerValue(h, "price-usdc");
    const micros = rawMicros !== null
      ? parseInt(rawMicros, 10)
      : Math.round(parseFloat(rawUsdc || "0") * 1_000_000);
    const usdc = parseFloat(rawUsdc || (micros / 1_000_000).toString());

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
