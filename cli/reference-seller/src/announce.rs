//! Signed directory announcement payload formatting.

use crate::identity::Identity;
use serde::{Deserialize, Serialize};

/// Canonical announce signing string required by the public relay:
/// `${node_id}|${subdomain}|${catalog_digest}|${timestamp}`
pub fn canonical_announce_string(
    node_id: &str,
    subdomain: &str,
    catalog_digest: &str,
    timestamp: &str,
) -> String {
    format!("{node_id}|{subdomain}|{catalog_digest}|{timestamp}")
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AnnouncePayload {
    pub node_id: String,
    pub subdomain: String,
    pub did: String,
    pub signature: String,
    /// Unix seconds as a decimal string. The live relay verifies this exact form.
    pub timestamp: String,
    pub x402_endpoint: String,
    pub catalog_digest: String,
    pub dataset_count: u64,
    pub topics: Vec<String>,
    pub pricing_drops: u64,
    pub pricing_usdc_micro: u64,
    pub refund_attestation: bool,
    pub description: String,
}

pub struct AnnounceInput<'a> {
    pub node_id: &'a str,
    pub subdomain: &'a str,
    pub timestamp: &'a str,
    pub x402_endpoint: &'a str,
    pub catalog_digest: &'a str,
    pub dataset_count: u64,
    pub topics: Vec<String>,
    pub pricing_drops: u64,
    pub pricing_usdc_micro: u64,
    pub description: &'a str,
}

pub fn build_announce_payload(identity: &Identity, input: AnnounceInput<'_>) -> AnnouncePayload {
    let canonical = canonical_announce_string(
        input.node_id,
        input.subdomain,
        input.catalog_digest,
        input.timestamp,
    );
    AnnouncePayload {
        node_id: input.node_id.to_string(),
        subdomain: input.subdomain.to_string(),
        did: identity.did(),
        signature: identity.sign_hex(canonical.as_bytes()),
        timestamp: input.timestamp.to_string(),
        x402_endpoint: input.x402_endpoint.to_string(),
        catalog_digest: input.catalog_digest.to_string(),
        dataset_count: input.dataset_count,
        topics: input.topics,
        pricing_drops: input.pricing_drops,
        pricing_usdc_micro: input.pricing_usdc_micro,
        refund_attestation: false,
        description: input.description.to_string(),
    }
}

pub fn unix_timestamp_string(now_secs: u64) -> String {
    now_secs.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::identity::Identity;

    #[test]
    fn canonical_string_matches_required_template() {
        assert_eq!(
            canonical_announce_string(
                "shop_01",
                "shop01.node.storeback.io",
                "sha256:abcd",
                "1700000000"
            ),
            "shop_01|shop01.node.storeback.io|sha256:abcd|1700000000"
        );
    }

    #[test]
    fn announce_payload_contains_required_fields_and_verifies() {
        let identity = Identity::from_seed_bytes([1u8; 32]);
        let payload = build_announce_payload(
            &identity,
            AnnounceInput {
                node_id: "shop_01",
                subdomain: "shop01.node.storeback.io",
                timestamp: "1700000000",
                x402_endpoint: "http://127.0.0.1:8090/v1/vault/storeback/query",
                catalog_digest: "sha256:abcd",
                dataset_count: 2,
                topics: vec!["inventory".into(), "catalog".into()],
                pricing_drops: 500_000,
                pricing_usdc_micro: 500_000,
                description: "Reference seller inventory",
            },
        );

        assert!(!payload.refund_attestation);
        assert_eq!(payload.pricing_drops, 500_000);
        assert_eq!(payload.pricing_usdc_micro, 500_000);
        assert_eq!(payload.dataset_count, 2);
        assert_eq!(payload.did, identity.did());
        assert_eq!(payload.timestamp, "1700000000");

        let json = serde_json::to_value(&payload).unwrap();
        for key in [
            "node_id",
            "subdomain",
            "did",
            "signature",
            "timestamp",
            "x402_endpoint",
            "catalog_digest",
            "dataset_count",
            "topics",
            "pricing_drops",
            "pricing_usdc_micro",
            "refund_attestation",
            "description",
        ] {
            assert!(json.get(key).is_some(), "missing {key}");
        }
        assert!(json["pricing_drops"].is_u64());
        assert!(json["pricing_usdc_micro"].is_u64());
        assert!(json["dataset_count"].is_u64());
        assert_eq!(json["refund_attestation"], false);

        let canonical = canonical_announce_string(
            &payload.node_id,
            &payload.subdomain,
            &payload.catalog_digest,
            &payload.timestamp,
        );
        assert!(Identity::verify(&payload.did, canonical.as_bytes(), &payload.signature).unwrap());
    }
}
