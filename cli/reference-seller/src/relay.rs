//! HTTP client for directory announce and heartbeat.

use crate::announce::AnnouncePayload;
use crate::heartbeat::HeartbeatPayload;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum RelayError {
    #[error("relay request failed: {0}")]
    Http(String),
    #[error("relay returned HTTP {status}: {body}")]
    Status { status: u16, body: String },
}

fn join_url(base: &str, path: &str) -> String {
    format!(
        "{}/{}",
        base.trim_end_matches('/'),
        path.trim_start_matches('/')
    )
}

pub async fn post_announce(
    relay_url: &str,
    payload: &AnnouncePayload,
) -> Result<String, RelayError> {
    post_json(
        &join_url(relay_url, "/v1/storeback/directory/announce"),
        payload,
    )
    .await
}

pub async fn post_heartbeat(
    relay_url: &str,
    payload: &HeartbeatPayload,
) -> Result<String, RelayError> {
    post_json(
        &join_url(relay_url, "/v1/storeback/directory/heartbeat"),
        payload,
    )
    .await
}

async fn post_json<T: serde::Serialize>(url: &str, payload: &T) -> Result<String, RelayError> {
    let client = reqwest::Client::new();
    let response = client
        .post(url)
        .header("User-Agent", "StorebackReferenceSeller/0.1")
        .json(payload)
        .send()
        .await
        .map_err(|e| RelayError::Http(e.to_string()))?;
    let status = response.status().as_u16();
    let body = response
        .text()
        .await
        .map_err(|e| RelayError::Http(e.to_string()))?;
    if !(200..300).contains(&status) {
        return Err(RelayError::Status { status, body });
    }
    Ok(body)
}
