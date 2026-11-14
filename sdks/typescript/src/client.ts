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

export class StorebackClient {
  private config: StorebackClientConfig;

  constructor(config: StorebackClientConfig = {}) {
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
  resolveEndpoint(slugOrUrl: string): string {
    if (slugOrUrl.startsWith("http://") || slugOrUrl.startsWith("https://")) {
      return slugOrUrl;
    }
    const base = (this.config.baseUrl || "http://localhost:8090").replace(/\/+$/, "");
    return `${base}/v1/vault/storeback/query?slug=${encodeURIComponent(slugOrUrl)}`;
  }

  /**
   * Fetches the host's signed JSON-LD DataCatalog manifest
   */
  async getManifest(): Promise<Record<string, any>> {
    const base = (this.config.baseUrl || "http://localhost:8090").replace(/\/+$/, "");
    const res = await fetch(`${base}/v1/vault/storeback/manifest`, { method: "GET" });
    if (!res.ok) {
      throw new Error(`Failed to fetch Storeback manifest: ${res.status} ${res.statusText}`);
    }
    return (await res.json()) as Record<string, any>;
  }

  /**
   * Probes endpoint to extract RFC-0402 v1.1 HTTP challenge
   */
  async getChallenge(slugOrUrl: string): Promise<X402Challenge> {
    const endpointUrl = this.resolveEndpoint(slugOrUrl);
    const res = await fetch(endpointUrl, { method: "GET" });
    if (res.status !== 402) {
      throw new Error(`Expected HTTP 402 Payment Required, received ${res.status}`);
    }

    const h = res.headers;
    const drops = parseInt(h.get("x-402-price-drops") || "0", 10);
    const xrp = parseFloat(h.get("x-402-price-xrp") || (drops / 1_000_000).toString());
    const rawMicros = h.get("x-402-price-usdc-micros") ?? h.get("x-402-price-usdc-micro");
    const micros = rawMicros !== null
      ? parseInt(rawMicros, 10)
      : Math.round(parseFloat(h.get("x-402-price-usdc") || "0") * 1_000_000);
    const usdc = parseFloat(h.get("x-402-price-usdc") || (micros / 1_000_000).toString());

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
   * Uses `paymentSigner` callback when supplied, or optional `xrpl` peer package when `xrplSecret` is set.
   */
  async signAndSubmitPayment(challenge: X402Challenge): Promise<X402Proof> {
    if (this.config.paymentSigner) {
      return await this.config.paymentSigner(challenge);
    }

    if (this.config.xrplSecret) {
      let xrplMod: any;
      try {
        // Dynamic load so `@storeback/sdk` stays zero-dependency when using a custom signer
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
      } finally {
        await client.disconnect();
      }
    }

    throw new Error(
      "No payment signer configured. Pass `paymentSigner: async (challenge) => proof` or `xrplSecret` " +
      "(with `npm install xrpl`), or pass `{ proof }` to `client.query(...)`."
    );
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
    } else if (res.status === 402) {
      const body: any = await res.json().catch(() => ({}));
      throw new Error(`HTTP 402 Payment Failed: ${body.verification_error || "Invalid proof"}`);
    } else {
      throw new Error(`HTTP Request failed with status ${res.status}: ${res.statusText}`);
    }
  }

  /**
   * End-to-end RFC-0402 v1.1 query:
   * Probes for `HTTP 402` challenge, signs/obtains `X402Proof`, and returns synthesized JSON.
   */
  async query<T = any>(
    slugOrUrl: string,
    options: { proof?: X402Proof; useXPayment?: boolean } = {}
  ): Promise<StorebackResponse<T>> {
    const proof = options.proof ?? (await this.signAndSubmitPayment(await this.getChallenge(slugOrUrl)));
    return this.queryWithProof<T>(slugOrUrl, proof, { useXPayment: options.useXPayment });
  }
}
