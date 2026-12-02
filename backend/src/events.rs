//! Change notifications. Every successful write (REST or MCP) is published here, and
//! `GET /api/events` streams them to browsers so they can pull changes (and follow the agent).

use std::convert::Infallible;
use std::time::Duration;

use axum::extract::State;
use axum::response::sse::{Event, KeepAlive, Sse};
use futures_util::{Stream, StreamExt};
use serde::Serialize;
use tokio::sync::broadcast;
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::wrappers::errors::BroadcastStreamRecvError;

use crate::AppState;

const CAPACITY: usize = 256;
const KEEP_ALIVE: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum EventSource {
    /// The REST API (browsers).
    Api,
    /// An agent through the MCP server.
    Mcp,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectEvent {
    pub project_id: String,
    /// New revision, or `None` when the project was deleted.
    pub revision: Option<i64>,
    pub source: EventSource,
    /// Views touched by the change, most recent first (MCP writes only).
    pub view_ids: Vec<String>,
    /// Nodes created or changed (MCP writes only).
    pub node_ids: Vec<String>,
}

impl ProjectEvent {
    pub fn api(project_id: &str, revision: Option<i64>) -> Self {
        Self {
            project_id: project_id.to_string(),
            revision,
            source: EventSource::Api,
            view_ids: vec![],
            node_ids: vec![],
        }
    }
}

#[derive(Clone)]
pub struct Events(broadcast::Sender<ProjectEvent>);

impl Default for Events {
    fn default() -> Self {
        Self::new()
    }
}

impl Events {
    pub fn new() -> Self {
        Self(broadcast::channel(CAPACITY).0)
    }

    /// Publishing with no listeners is fine.
    pub fn publish(&self, event: ProjectEvent) {
        let _ = self.0.send(event);
    }

    pub fn subscribe(&self) -> broadcast::Receiver<ProjectEvent> {
        self.0.subscribe()
    }
}

/// `GET /api/events`: `event: project` per change; `event: resync` when this listener fell
/// behind and missed events (the client should then run a full sync).
pub async fn stream(
    State(state): State<AppState>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let events = BroadcastStream::new(state.events.subscribe())
        .take_until(state.shutdown.clone().cancelled_owned())
        .map(|item| {
            Ok(match item {
                Ok(event) => Event::default()
                    .event("project")
                    .json_data(&event)
                    .unwrap_or_else(|_| Event::default().event("resync").data("{}")),
                Err(BroadcastStreamRecvError::Lagged(_)) => {
                    Event::default().event("resync").data("{}")
                }
            })
        });
    Sse::new(events).keep_alive(KeepAlive::new().interval(KEEP_ALIVE).text("ping"))
}
