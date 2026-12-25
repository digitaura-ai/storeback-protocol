//! Directory heartbeat payload formatting. Counters are unsigned integers only.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HeartbeatPayload {
    pub node_id: String,
    pub queries_served_delta: u64,
    pub xrpl_drops_settled_delta: u64,
    pub base_usdc_micro_settled_delta: u64,
}

pub fn build_heartbeat_payload(
    node_id: &str,
    queries_served_delta: u64,
    xrpl_drops_settled_delta: u64,
    base_usdc_micro_settled_delta: u64,
) -> HeartbeatPayload {
    HeartbeatPayload {
        node_id: node_id.to_string(),
        queries_served_delta,
        xrpl_drops_settled_delta,
        base_usdc_micro_settled_delta,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn heartbeat_payload_uses_unsigned_integers_only() {
        let payload = build_heartbeat_payload("shop_01", 3, 1_500_000, 0);
        let json = serde_json::to_value(&payload).unwrap();
        assert_eq!(json["node_id"], "shop_01");
        assert_eq!(json["queries_served_delta"], 3);
        assert_eq!(json["xrpl_drops_settled_delta"], 1_500_000);
        assert_eq!(json["base_usdc_micro_settled_delta"], 0);
        assert!(json["queries_served_delta"].is_u64());
        assert!(json["xrpl_drops_settled_delta"].is_u64());
        assert!(json["base_usdc_micro_settled_delta"].is_u64());
        assert!(!json["queries_served_delta"].is_f64());

        let encoded = serde_json::to_string(&payload).unwrap();
        assert!(!encoded.contains('.'));
    }
}
