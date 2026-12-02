//! Spec edits against the database: read → apply → conditional write (retrying on a concurrent
//! write) → publish a change event. Used by the MCP server.

use std::collections::BTreeMap;

use serde_json::Value;

use super::model::{NodeStatus, Project, View, new_id, now_iso};
use super::ops::{self, Applied, Operation};
use crate::AppState;
use crate::db::WriteOutcome;
use crate::events::{EventSource, ProjectEvent};

/// How many times a batch is re-applied when another client wrote in between.
const MAX_ATTEMPTS: usize = 3;

#[derive(Debug, thiserror::Error)]
pub enum ServiceError {
    #[error("project \"{0}\" not found")]
    NotFound(String),
    /// The batch was rejected; the message says which operation and why.
    #[error("{0}")]
    Invalid(String),
    #[error("the stored project has an unexpected shape: {0}")]
    Corrupt(String),
    #[error("database error: {0}")]
    Db(#[from] sqlx::Error),
    #[error("the project kept changing while saving; try again")]
    Busy,
}

#[derive(Debug, Clone)]
pub struct EditOutcome {
    pub revision: i64,
    pub refs: BTreeMap<String, String>,
    pub node_ids: Vec<String>,
}

/// Loads a project as the typed model, with its revision.
pub async fn load(state: &AppState, project_id: &str) -> Result<(Project, i64), ServiceError> {
    let record = state
        .db
        .get_project(project_id)
        .await?
        .ok_or_else(|| ServiceError::NotFound(project_id.to_string()))?;
    let project =
        serde_json::from_value(record.project).map_err(|e| ServiceError::Corrupt(e.to_string()))?;
    Ok((project, record.revision))
}

pub async fn edit(
    state: &AppState,
    project_id: &str,
    operations: &[Operation],
) -> Result<EditOutcome, ServiceError> {
    write_with(state, project_id, |p| {
        ops::apply(p, operations).map_err(|e| e.message)
    })
    .await
}

pub async fn set_status(
    state: &AppState,
    project_id: &str,
    node_ids: &[String],
    status: Option<NodeStatus>,
) -> Result<EditOutcome, ServiceError> {
    write_with(state, project_id, |p| {
        ops::set_status(p, node_ids, status).map_err(|e| e.message)
    })
    .await
}

/// Creates a project with one empty view named "Main".
pub async fn create_project(state: &AppState, name: &str) -> Result<Project, ServiceError> {
    let now = now_iso();
    let view_id = new_id("view");
    let project = Project {
        id: new_id("proj"),
        name: name.to_string(),
        created_at: now.clone(),
        updated_at: now.clone(),
        active_view_id: Some(view_id.clone()),
        views: vec![View {
            id: view_id.clone(),
            name: "Main".into(),
            created_at: now.clone(),
            updated_at: now,
            nodes: vec![],
            edges: vec![],
            extra: Default::default(),
        }],
        presentations: vec![],
        extra: Default::default(),
    };
    let value = to_value(&project)?;
    match state
        .db
        .put_project(&project.id, &project.name, &value, None)
        .await?
    {
        WriteOutcome::Written(result) => {
            state.events.publish(ProjectEvent {
                project_id: project.id.clone(),
                revision: Some(result.revision),
                source: EventSource::Mcp,
                view_ids: vec![view_id],
                node_ids: vec![],
            });
            Ok(project)
        }
        // A freshly generated id collided; extremely unlikely.
        WriteOutcome::Conflict(_) => Err(ServiceError::Busy),
    }
}

async fn write_with(
    state: &AppState,
    project_id: &str,
    change: impl Fn(&Project) -> Result<(Project, Applied), String>,
) -> Result<EditOutcome, ServiceError> {
    for _ in 0..MAX_ATTEMPTS {
        let (project, revision) = load(state, project_id).await?;
        let (updated, applied) = change(&project).map_err(ServiceError::Invalid)?;
        let value = to_value(&updated)?;
        match state
            .db
            .put_project(project_id, &updated.name, &value, Some(revision))
            .await?
        {
            WriteOutcome::Written(result) => {
                state.events.publish(ProjectEvent {
                    project_id: project_id.to_string(),
                    revision: Some(result.revision),
                    source: EventSource::Mcp,
                    view_ids: applied.view_ids,
                    node_ids: applied.node_ids.clone(),
                });
                return Ok(EditOutcome {
                    revision: result.revision,
                    refs: applied.refs,
                    node_ids: applied.node_ids,
                });
            }
            WriteOutcome::Conflict(None) => {
                return Err(ServiceError::NotFound(project_id.to_string()));
            }
            WriteOutcome::Conflict(Some(_)) => continue,
        }
    }
    Err(ServiceError::Busy)
}

fn to_value(project: &Project) -> Result<Value, ServiceError> {
    serde_json::to_value(project).map_err(|e| ServiceError::Corrupt(e.to_string()))
}
