//! Fluin backend: stores projects in SQLite and (optionally) serves the built web app.

pub mod api;
pub mod config;
pub mod db;
pub mod error;
pub mod events;
pub mod mcp;
pub mod spec;

use std::path::Path;

use axum::Router;
use axum::extract::DefaultBodyLimit;
use tower_http::services::{ServeDir, ServeFile};
use tower_http::trace::TraceLayer;

use crate::db::Db;

/// Largest accepted request body. Projects are JSON documents; this leaves plenty of room.
const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;

#[derive(Clone)]
pub struct AppState {
    pub db: Db,
    /// When set, `/api/*` (except `/api/health`) requires `Authorization: Bearer <token>`.
    pub api_token: Option<String>,
    /// Change notifications for `/api/events`.
    pub events: events::Events,
    /// `Host` values accepted on `/mcp`.
    pub mcp_allowed_hosts: Vec<String>,
    /// Cancelled on shutdown so long-lived responses (event streams, MCP) end and the server
    /// can stop instead of waiting for every open browser tab.
    pub shutdown: tokio_util::sync::CancellationToken,
}

/// Builds the full application. With `static_dir`, every non-API path is served from that
/// directory, falling back to its `index.html` (single-page app).
pub fn app(state: AppState, static_dir: Option<&Path>) -> Router {
    let mut router = Router::new()
        .merge(mcp::router(state.clone()))
        .nest("/api", api::router(state));

    if let Some(dir) = static_dir {
        let spa = ServeDir::new(dir).fallback(ServeFile::new(dir.join("index.html")));
        router = router.fallback_service(spa);
    }

    router
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .layer(TraceLayer::new_for_http())
}
