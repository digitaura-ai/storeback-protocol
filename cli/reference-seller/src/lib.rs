//! Minimal Apache-2.0 Storeback reference seller node.
//!
//! This crate implements public RFC-0402 v1.2 seller behavior only:
//! Ed25519 `did:key` identity, signed directory announcements, integer
//! heartbeat telemetry, and an HTTP 402 paid-query server.

pub mod announce;
pub mod challenge;
pub mod dataset;
pub mod errors;
pub mod heartbeat;
pub mod identity;
pub mod money;
pub mod payment;
pub mod relay;
pub mod server;

pub use announce::{canonical_announce_string, AnnouncePayload};
pub use dataset::DatasetCatalog;
pub use heartbeat::HeartbeatPayload;
pub use identity::{did_key_from_public_key, Identity};
pub use money::{format_usdc_from_micro, format_xrp_from_drops, Drops, UsdcMicro};
pub use server::{serve, SellerConfig, SellerState};
