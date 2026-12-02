use fluin::config::Config;
use fluin::db::Db;
use fluin::{AppState, app};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("fluin=info,tower_http=info")),
        )
        .init();

    let config = Config::from_env()?;
    let db = Db::connect(&config.database_url).await?;

    if config.api_token.is_none() && !config.addr.ip().is_loopback() {
        tracing::warn!(
            addr = %config.addr,
            "listening on a public address without FLUIN_API_TOKEN: anyone can read and change projects"
        );
    }
    if let Some(dir) = &config.static_dir {
        tracing::info!(dir = %dir.display(), "serving web app");
    }

    let shutdown = tokio_util::sync::CancellationToken::new();
    let router = app(
        AppState {
            db,
            api_token: config.api_token.clone(),
            events: fluin::events::Events::new(),
            mcp_allowed_hosts: config.mcp_allowed_hosts.clone(),
            shutdown: shutdown.clone(),
        },
        config.static_dir.as_deref(),
    );

    let listener = tokio::net::TcpListener::bind(config.addr).await?;
    tracing::info!(addr = %config.addr, db = %config.database_url, "fluin backend listening");
    axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            shutdown_signal().await;
            // Ends open event streams and MCP sessions so graceful shutdown can finish.
            shutdown.cancel();
        })
        .await?;
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut s) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            s.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    tracing::info!("shutting down");
}
