//! Storeback reference seller CLI.

use clap::Parser;
use std::net::IpAddr;
use std::path::PathBuf;
use std::time::Duration;
use storeback_reference_seller::announce::{
    build_announce_payload, unix_timestamp_string, AnnounceInput,
};
use storeback_reference_seller::challenge::unix_now;
use storeback_reference_seller::dataset::DatasetCatalog;
use storeback_reference_seller::heartbeat::build_heartbeat_payload;
use storeback_reference_seller::identity::Identity;
use storeback_reference_seller::relay::{post_announce, post_heartbeat};
use storeback_reference_seller::server::{serve, SellerConfig, SellerState};

#[derive(Debug, Parser)]
#[command(
    name = "storeback-reference-seller",
    about = "Minimal Apache-2.0 Storeback reference seller node (RFC-0402 v1.2)"
)]
struct Cli {
    /// TCP port for the paid-query HTTP server
    #[arg(long, default_value_t = 8090)]
    port: u16,

    /// Bind address for the paid-query HTTP server
    #[arg(long, default_value = "127.0.0.1")]
    bind: String,

    /// Directory relay base URL
    #[arg(long, default_value = "https://relay.storeback.io")]
    relay_url: String,

    /// Public node identifier announced to the relay
    #[arg(long, default_value = "reference_seller_01")]
    node_id: String,

    /// Public subdomain announced to the relay
    #[arg(long, default_value = "reference.node.storeback.io")]
    subdomain: String,

    /// XRPL classic address that receives drop payments
    #[arg(long, default_value = "rReferenceSellerXXXXXXXXXXXXXXXXX")]
    xrpl_address: String,

    /// Base address that receives USDC payments
    #[arg(long, default_value = "0x0000000000000000000000000000000000000001")]
    base_address: String,

    /// Per-query price in integer XRPL drops
    #[arg(long, default_value_t = 500_000)]
    price_drops: u64,

    /// Per-query price in integer Base micro-USDC (defaults to --price-drops)
    #[arg(long)]
    price_usdc_micro: Option<u64>,

    /// JSON dataset catalog served to paying buyers
    #[arg(long, default_value = "fixtures/sample-dataset.json")]
    dataset_file: PathBuf,

    /// Optional Ed25519 keyfile (created if missing). No secrets are hardcoded.
    #[arg(long)]
    keyfile: Option<PathBuf>,

    /// Public base URL used to build x402_endpoint (defaults to http://bind:port)
    #[arg(long)]
    public_url: Option<String>,

    /// Announce once at startup, then serve without re-announcing
    #[arg(long, default_value_t = false)]
    announce_once: bool,

    /// Skip relay announce and heartbeat
    #[arg(long, default_value_t = false)]
    no_announce: bool,

    /// Heartbeat interval in seconds
    #[arg(long, default_value_t = 60)]
    heartbeat_secs: u64,

    /// Challenge TTL in seconds
    #[arg(long, default_value_t = 300)]
    challenge_ttl_secs: u64,

    /// Accept 0xDEMO_ proofs from loopback clients (local benches)
    #[arg(long, default_value_t = false)]
    allow_demo_proofs: bool,

    #[arg(long, default_value = "https://xrplcluster.com")]
    xrpl_rpc_url: String,

    #[arg(long, default_value = "https://mainnet.base.org")]
    base_rpc_url: String,
}

#[tokio::main]
async fn main() {
    if let Err(err) = run().await {
        eprintln!("error: {err}");
        std::process::exit(1);
    }
}

async fn run() -> Result<(), String> {
    let cli = Cli::parse();
    let identity = match &cli.keyfile {
        Some(path) => Identity::load_or_create(path).map_err(|e| e.to_string())?,
        None => Identity::generate(),
    };
    eprintln!("node did: {}", identity.did());
    if cli.keyfile.is_none() {
        eprintln!("identity is ephemeral; pass --keyfile to persist this node key");
    }

    let catalog = DatasetCatalog::load(&cli.dataset_file).map_err(|e| e.to_string())?;
    let price_usdc_micro = cli.price_usdc_micro.unwrap_or(cli.price_drops);
    let public_url = cli
        .public_url
        .clone()
        .unwrap_or_else(|| format!("http://{}:{}", cli.bind, cli.port));
    let x402_endpoint = format!(
        "{}/v1/vault/storeback/query",
        public_url.trim_end_matches('/')
    );

    let bind_is_loopback = cli
        .bind
        .parse::<IpAddr>()
        .map(|ip| ip.is_loopback())
        .unwrap_or(cli.bind == "localhost");
    let allow_demo_proofs = cli.allow_demo_proofs || bind_is_loopback;

    let description = if catalog.description.is_empty() {
        format!(
            "Storeback reference seller node with {} dataset(s)",
            catalog.dataset_count()
        )
    } else {
        catalog.description.clone()
    };

    if !cli.no_announce {
        announce(
            &cli,
            &identity,
            &catalog,
            &x402_endpoint,
            price_usdc_micro,
            &description,
        )
        .await?;
    }

    if cli.announce_once && cli.no_announce {
        return Err("--announce-once and --no-announce cannot be combined".into());
    }

    let state = SellerState::new(
        SellerConfig {
            bind: cli.bind.clone(),
            port: cli.port,
            node_id: cli.node_id.clone(),
            xrpl_address: cli.xrpl_address.clone(),
            base_address: cli.base_address.clone(),
            price_drops: cli.price_drops,
            price_usdc_micro,
            challenge_ttl_secs: cli.challenge_ttl_secs,
            allow_demo_proofs,
            xrpl_rpc_url: cli.xrpl_rpc_url.clone(),
            base_rpc_url: cli.base_rpc_url.clone(),
            digest_key: identity.digest_key(),
        },
        catalog,
    );

    if !cli.no_announce {
        let heartbeat_state = state.clone();
        let relay_url = cli.relay_url.clone();
        let node_id = cli.node_id.clone();
        let interval = cli.heartbeat_secs.max(5);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(interval)).await;
                let (q, d, u) = heartbeat_state.telemetry.take_deltas();
                let payload = build_heartbeat_payload(&node_id, q, d, u);
                match post_heartbeat(&relay_url, &payload).await {
                    Ok(_) => eprintln!(
                        "heartbeat ok queries_delta={q} xrpl_drops_delta={d} base_usdc_micro_delta={u}"
                    ),
                    Err(err) => eprintln!("heartbeat failed: {err}"),
                }
            }
        });
    }

    eprintln!(
        "serving HTTP 402 queries on http://{}:{}/v1/vault/storeback/query",
        cli.bind, cli.port
    );
    serve(state).await.map_err(|e| e.to_string())
}

async fn announce(
    cli: &Cli,
    identity: &Identity,
    catalog: &DatasetCatalog,
    x402_endpoint: &str,
    price_usdc_micro: u64,
    description: &str,
) -> Result<(), String> {
    let timestamp = unix_timestamp_string(unix_now());
    let payload = build_announce_payload(
        identity,
        AnnounceInput {
            node_id: &cli.node_id,
            subdomain: &cli.subdomain,
            timestamp: &timestamp,
            x402_endpoint,
            catalog_digest: &catalog.catalog_digest,
            dataset_count: catalog.dataset_count(),
            topics: catalog.topics.clone(),
            pricing_drops: cli.price_drops,
            pricing_usdc_micro: price_usdc_micro,
            description,
        },
    );
    let body = post_announce(&cli.relay_url, &payload)
        .await
        .map_err(|e| e.to_string())?;
    eprintln!("announce ok: {body}");
    Ok(())
}
