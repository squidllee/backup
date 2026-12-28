//! Launch-bench helper: boots the embedded backend on a library and prints its
//! RPC address and token as one JSON line, then serves until stdin closes.
use inkling_desktop::{DesktopConfig, RunningDesktopHost};
use std::io::Read;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let dir = std::env::args().nth(1).expect("library dir");
    let started = std::time::Instant::now();
    let mut cfg = DesktopConfig::for_library(dir.into());
    cfg.check_updates_on_start = false;
    let host = RunningDesktopHost::start(cfg).await?;
    println!(
        "{}",
        serde_json::json!({
            "rpc": host.info.rpc_base_url,
            "token": host.info.pairing_token,
            "startMs": started.elapsed().as_secs_f64() * 1000.0,
        })
    );
    tokio::task::spawn_blocking(|| {
        let mut sink = Vec::new();
        let _ = std::io::stdin().read_to_end(&mut sink);
    })
    .await?;
    host.shutdown().await;
    Ok(())
}
