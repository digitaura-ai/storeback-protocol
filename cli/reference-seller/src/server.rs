//! HTTP 402 paid-query server.

use crate::challenge::{challenge_headers, unix_now, ChallengeStore};
use crate::dataset::{DatasetCatalog, DatasetLookup};
use crate::errors::{catalog_error_body, payment_failure_body, payment_required_body};
use crate::payment::{
    authorize_proof, extract_proof_from_headers, verify_settlement, PaymentError, ReplayGuard,
    SettledAmount, SettlementConfig,
};
use axum::extract::{ConnectInfo, Query, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

#[derive(Clone)]
pub struct SellerConfig {
    pub bind: String,
    pub port: u16,
    pub node_id: String,
    pub xrpl_address: String,
    pub base_address: String,
    pub price_drops: u64,
    pub price_usdc_micro: u64,
    pub challenge_ttl_secs: u64,
    pub allow_demo_proofs: bool,
    pub xrpl_rpc_url: String,
    pub base_rpc_url: String,
    pub digest_key: [u8; 32],
}

#[derive(Default)]
pub struct TelemetryCounters {
    pub queries_served: AtomicU64,
    pub xrpl_drops_settled: AtomicU64,
    pub base_usdc_micro_settled: AtomicU64,
    last_queries: AtomicU64,
    last_drops: AtomicU64,
    last_usdc: AtomicU64,
}

impl TelemetryCounters {
    pub fn record_query(&self, settled: SettledAmount) {
        self.queries_served.fetch_add(1, Ordering::SeqCst);
        match settled {
            SettledAmount::Xrpl(drops) => {
                self.xrpl_drops_settled.fetch_add(drops, Ordering::SeqCst);
            }
            SettledAmount::Base(micros) => {
                self.base_usdc_micro_settled
                    .fetch_add(micros, Ordering::SeqCst);
            }
        }
    }

    /// Returns unsigned deltas since the previous heartbeat snapshot and advances the snapshot.
    pub fn take_deltas(&self) -> (u64, u64, u64) {
        let queries = self.queries_served.load(Ordering::SeqCst);
        let drops = self.xrpl_drops_settled.load(Ordering::SeqCst);
        let usdc = self.base_usdc_micro_settled.load(Ordering::SeqCst);
        let dq = queries.saturating_sub(self.last_queries.swap(queries, Ordering::SeqCst));
        let dd = drops.saturating_sub(self.last_drops.swap(drops, Ordering::SeqCst));
        let du = usdc.saturating_sub(self.last_usdc.swap(usdc, Ordering::SeqCst));
        (dq, dd, du)
    }
}

#[derive(Clone)]
pub struct SellerState {
    pub config: SellerConfig,
    pub catalog: Arc<DatasetCatalog>,
    pub challenges: Arc<ChallengeStore>,
    pub replay: Arc<ReplayGuard>,
    pub telemetry: Arc<TelemetryCounters>,
}

impl SellerState {
    pub fn new(config: SellerConfig, catalog: DatasetCatalog) -> Self {
        let ttl = config.challenge_ttl_secs;
        Self {
            config,
            catalog: Arc::new(catalog),
            challenges: Arc::new(ChallengeStore::new(ttl)),
            replay: Arc::new(ReplayGuard::new()),
            telemetry: Arc::new(TelemetryCounters::default()),
        }
    }
}

pub fn router(state: SellerState) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/v1/vault/storeback/query", get(query))
        .route("/v1/storeback/query", get(query))
        .route("/v1/storeback/manifest", get(manifest))
        .with_state(state)
}

pub async fn bind_listener(
    state: &SellerState,
) -> Result<(tokio::net::TcpListener, SocketAddr), std::io::Error> {
    let addr: SocketAddr = format!("{}:{}", state.config.bind, state.config.port)
        .parse()
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, format!("{e}")))?;
    let listener = tokio::net::TcpListener::bind(addr).await?;
    let local = listener.local_addr()?;
    Ok((listener, local))
}

pub async fn serve_listener(
    listener: tokio::net::TcpListener,
    state: SellerState,
) -> Result<(), std::io::Error> {
    axum::serve(
        listener,
        router(state).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await
}

pub async fn serve(state: SellerState) -> Result<(), std::io::Error> {
    let (listener, _) = bind_listener(&state).await?;
    serve_listener(listener, state).await
}

async fn health() -> impl IntoResponse {
    Json(json!({
        "status": "ok",
        "protocol": "RFC-0402 v1.2",
        "role": "reference-seller"
    }))
}

async fn manifest(State(state): State<SellerState>) -> impl IntoResponse {
    let datasets: Vec<Value> = state
        .catalog
        .datasets
        .values()
        .map(|dataset| {
            json!({
                "@type": "Dataset",
                "slug": dataset.slug,
                "title": dataset.title,
                "record_count": dataset.records.len(),
                "pricing": {
                    "amount_drops": state.config.price_drops,
                    "amount_micros": state.config.price_usdc_micro
                }
            })
        })
        .collect();
    Json(json!({
        "@context": "https://storeback.org/schemas/v1",
        "@type": "DataCatalog",
        "protocol_version": "1.2.0",
        "node_id": state.config.node_id,
        "datasets": datasets
    }))
}

#[derive(Debug, Deserialize)]
struct QueryParams {
    slug: Option<String>,
}

async fn query(
    State(state): State<SellerState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(params): Query<QueryParams>,
    headers: HeaderMap,
) -> Response {
    let Some(slug) = params.slug.filter(|s| !s.trim().is_empty()) else {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "missing_slug",
            "invalid_request",
            "",
            "Query parameter slug is required",
        );
    };

    match state.catalog.lookup_status(&slug) {
        DatasetLookup::Missing => {
            return json_error(
                StatusCode::NOT_FOUND,
                "dataset_not_found",
                "resource_not_found",
                &slug,
                "No dataset exists for this slug",
            );
        }
        DatasetLookup::Empty => {
            return json_error(
                StatusCode::UNPROCESSABLE_ENTITY,
                "dataset_empty",
                "empty_vault",
                &slug,
                "Dataset has no records",
            );
        }
        DatasetLookup::Ready => {}
    }

    let authorization = header_str(&headers, "authorization");
    let x_payment = header_str(&headers, "x-payment");
    let storeback_proof = header_str(&headers, "x-storeback-proof");
    let legacy_proof = header_str(&headers, "x-402-proof");
    if authorization.is_none()
        && x_payment.is_none()
        && storeback_proof.is_none()
        && legacy_proof.is_none()
    {
        return issue_challenge(&state, &slug);
    }

    let proof = match extract_proof_from_headers(
        authorization,
        x_payment,
        storeback_proof,
        legacy_proof,
        header_str(&headers, "x-storeback-nonce"),
        header_str(&headers, "x-402-nonce"),
    ) {
        Ok(proof) => proof,
        Err(err) => return payment_required(&state, &slug, err),
    };

    let now = unix_now();
    let challenge = match authorize_proof(&state.challenges, &state.replay, &proof, &slug, now) {
        Ok(challenge) => challenge,
        Err(err) => return payment_required(&state, &slug, err),
    };

    let settlement_cfg = SettlementConfig {
        allow_demo_proofs: state.config.allow_demo_proofs,
        xrpl_rpc_url: state.config.xrpl_rpc_url.clone(),
        base_rpc_url: state.config.base_rpc_url.clone(),
    };
    let settled =
        match verify_settlement(&proof, &challenge, &settlement_cfg, Some(addr.ip())).await {
            Ok(amount) => amount,
            Err(err) => return payment_required(&state, &slug, err),
        };

    if let Err(err) = state.replay.redeem(&proof.nonce, &proof.tx_hash) {
        return payment_required(&state, &slug, err);
    }
    state.challenges.take(&proof.nonce);
    state.telemetry.record_query(settled);

    let dataset = state
        .catalog
        .get(&slug)
        .expect("ready dataset remains present");
    let (amount_drops, amount_usdc_micro) = match settled {
        SettledAmount::Xrpl(v) => (v, 0),
        SettledAmount::Base(v) => (0, v),
    };

    (
        StatusCode::OK,
        Json(json!({
            "status": "success",
            "resource_slug": slug,
            "title": dataset.title,
            "item_count": dataset.records.len(),
            "data": dataset.records,
            "settlement": {
                "chain": proof.chain.as_str(),
                "tx_hash": proof.tx_hash,
                "amount_drops": amount_drops,
                "amount_usdc_micro": amount_usdc_micro
            }
        })),
    )
        .into_response()
}

fn challenge_terms<'a>(
    state: &'a SellerState,
    slug: &'a str,
) -> crate::challenge::ChallengeTerms<'a> {
    crate::challenge::ChallengeTerms {
        slug,
        price_drops: state.config.price_drops,
        price_usdc_micro: state.config.price_usdc_micro,
        recipient_xrpl: &state.config.xrpl_address,
        recipient_base: &state.config.base_address,
        digest_key: &state.config.digest_key,
        now: unix_now(),
    }
}

fn issue_challenge(state: &SellerState, slug: &str) -> Response {
    let challenge = state.challenges.issue(challenge_terms(state, slug));
    let mut response = (
        StatusCode::PAYMENT_REQUIRED,
        Json(payment_required_body(slug)),
    )
        .into_response();
    apply_challenge_headers(response.headers_mut(), &challenge);
    response
}

fn payment_required(state: &SellerState, slug: &str, err: PaymentError) -> Response {
    let challenge = state.challenges.issue(challenge_terms(state, slug));
    let mut response = (
        StatusCode::PAYMENT_REQUIRED,
        Json(payment_failure_body(slug, &err)),
    )
        .into_response();
    apply_challenge_headers(response.headers_mut(), &challenge);
    response
}

fn apply_challenge_headers(headers: &mut HeaderMap, challenge: &crate::challenge::IssuedChallenge) {
    for (name, value) in challenge_headers(challenge) {
        if let (Ok(header_name), Ok(header_value)) = (
            HeaderName::from_bytes(name.as_bytes()),
            HeaderValue::from_str(&value),
        ) {
            headers.insert(header_name, header_value);
        }
    }
}

fn json_error(
    status: StatusCode,
    legacy_error: &str,
    error_code: &str,
    slug: &str,
    message: &str,
) -> Response {
    (
        status,
        Json(catalog_error_body(
            status.as_u16(),
            legacy_error,
            error_code,
            slug,
            message,
        )),
    )
        .into_response()
}

fn header_str<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|v| v.to_str().ok())
}
