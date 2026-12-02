//! HTTP API, mounted under `/api`.
//!
//! | Method | Path                 | Body / query                       | Result                       |
//! |--------|----------------------|------------------------------------|------------------------------|
//! | GET    | `/health`            |                                    | `{ status, version }`        |
//! | GET    | `/projects`          |                                    | `[ProjectSummary]`           |
//! | GET    | `/projects/{id}`     |                                    | `ProjectRecord` or 404       |
//! | PUT    | `/projects/{id}`     | `{ baseRevision, project }`        | `{ revision, updatedAt }`    |
//! | DELETE | `/projects/{id}`     | `?baseRevision=n` (optional)       | 204                          |
//! | GET    | `/projects/{id}/spec.md` | `?view=<view id>` (optional)   | Markdown rendering of the spec |
//! | GET    | `/events`            |                                    | SSE stream of project changes |
//!
//! `baseRevision` is the revision the client's copy is based on (`null` to create). A stale
//! revision gets `409 { error: "conflict", current }` with the server copy, so nothing is ever
//! overwritten blindly. When an API token is configured, every route except `/health` requires
//! `Authorization: Bearer <token>`.

use axum::extract::{Path, Query, Request, State};
use axum::http::{StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::AppState;
use crate::db::{ProjectRecord, ProjectSummary, WriteOutcome, WriteResult};
use crate::error::ApiError;
use crate::events::{self, ProjectEvent};
use crate::spec;
use crate::spec::model::Project;

const MAX_ID_LEN: usize = 200;

pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/projects", get(list_projects))
        .route(
            "/projects/{id}",
            get(get_project).put(put_project).delete(delete_project),
        )
        .route("/projects/{id}/spec.md", get(get_spec_markdown))
        .route("/events", get(events::stream))
        // Applies to the routes above only; /health stays public for uptime checks.
        .route_layer(middleware::from_fn_with_state(state.clone(), require_token))
        .route("/health", get(health))
        .fallback(|| async { ApiError::NotFound })
        .with_state(state)
}

async fn health() -> Json<Value> {
    Json(json!({ "status": "ok", "version": env!("CARGO_PKG_VERSION") }))
}

async fn list_projects(
    State(state): State<AppState>,
) -> Result<Json<Vec<ProjectSummary>>, ApiError> {
    Ok(Json(state.db.list_projects().await?))
}

async fn get_project(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<ProjectRecord>, ApiError> {
    state
        .db
        .get_project(&id)
        .await?
        .map(Json)
        .ok_or(ApiError::NotFound)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PutBody {
    base_revision: Option<i64>,
    project: Value,
}

async fn put_project(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<PutBody>,
) -> Result<Json<WriteResult>, ApiError> {
    validate_id(&id)?;
    let project = body
        .project
        .as_object()
        .ok_or_else(|| ApiError::BadRequest("`project` must be an object".into()))?;
    if project.get("id").and_then(Value::as_str) != Some(id.as_str()) {
        return Err(ApiError::BadRequest(
            "`project.id` must match the URL".into(),
        ));
    }
    let name = project
        .get("name")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::BadRequest("`project.name` must be a string".into()))?;
    if !project.get("views").is_some_and(Value::is_array) {
        return Err(ApiError::BadRequest(
            "`project.views` must be an array".into(),
        ));
    }

    match state
        .db
        .put_project(&id, name, &body.project, body.base_revision)
        .await?
    {
        WriteOutcome::Written(result) => {
            state
                .events
                .publish(ProjectEvent::api(&id, Some(result.revision)));
            Ok(Json(result))
        }
        WriteOutcome::Conflict(current) => Err(ApiError::Conflict(current)),
    }
}

#[derive(Deserialize)]
struct SpecParams {
    view: Option<String>,
}

async fn get_spec_markdown(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(params): Query<SpecParams>,
) -> Result<Response, ApiError> {
    let record = state.db.get_project(&id).await?.ok_or(ApiError::NotFound)?;
    let project: Project = serde_json::from_value(record.project).map_err(|e| {
        ApiError::Unprocessable(format!("stored project has an unexpected shape: {e}"))
    })?;
    let markdown =
        spec::markdown::render(&project, params.view.as_deref()).map_err(ApiError::BadRequest)?;
    Ok((
        [(header::CONTENT_TYPE, "text/markdown; charset=utf-8")],
        markdown,
    )
        .into_response())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteParams {
    base_revision: Option<i64>,
}

async fn delete_project(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(params): Query<DeleteParams>,
) -> Result<StatusCode, ApiError> {
    match state.db.delete_project(&id, params.base_revision).await? {
        Ok(()) => {
            state.events.publish(ProjectEvent::api(&id, None));
            Ok(StatusCode::NO_CONTENT)
        }
        Err(current) => Err(ApiError::Conflict(Some(current))),
    }
}

fn validate_id(id: &str) -> Result<(), ApiError> {
    let ok = !id.is_empty()
        && id.len() <= MAX_ID_LEN
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if ok {
        Ok(())
    } else {
        Err(ApiError::BadRequest(
            "project ids may only contain letters, digits, '-' and '_'".into(),
        ))
    }
}

pub(crate) async fn require_token(
    State(state): State<AppState>,
    request: Request,
    next: Next,
) -> Response {
    let Some(expected) = state.api_token.as_deref() else {
        return next.run(request).await;
    };
    let provided = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "));
    match provided {
        Some(token) if constant_time_eq(token.as_bytes(), expected.as_bytes()) => {
            next.run(request).await
        }
        _ => ApiError::Unauthorized.into_response(),
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}
