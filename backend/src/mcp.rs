//! MCP server (streamable HTTP at `/mcp`) that lets an agent write, read and implement specs.
//!
//! Connect from Claude Code with
//! `claude mcp add --transport http fluin http://127.0.0.1:3000/mcp`
//! (add `--header "Authorization: Bearer <token>"` when `FLUIN_API_TOKEN` is set).

use std::sync::Arc;

use axum::Router;
use axum::middleware;
use rmcp::handler::server::router::prompt::PromptRouter;
use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{
    CallToolResult, ContentBlock, Implementation, PromptMessage, Role, ServerCapabilities,
    ServerConfig,
};
use rmcp::schemars::{self, JsonSchema};
use rmcp::transport::streamable_http_server::session::local::LocalSessionManager;
use rmcp::transport::streamable_http_server::{StreamableHttpServerConfig, StreamableHttpService};
use rmcp::{
    ErrorData, ServerHandler, prompt, prompt_handler, prompt_router, tool, tool_handler,
    tool_router,
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::AppState;
use crate::spec::markdown;
use crate::spec::model::NodeStatus;
use crate::spec::ops::Operation;
use crate::spec::service::{self, ServiceError};

const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;

const INSTRUCTIONS: &str = "\
Fluin holds software specs as visual maps that a human and an agent build together.
- A project is one spec. Views are its modules (e.g. Overview, Auth, Billing).
- An idea node is a requirement, behaviour or concept; put details and acceptance criteria in its notes.
- A decision node is a yes/no condition in the system's flow, with a \"yes\" and a \"no\" branch.
- Node status: none = decided; \"open\" = still to be discussed; \"implemented\" = built.
- Write with edit_spec: one batch of operations, applied all-or-nothing. Give new objects a ref
  like \"$login\" and use it as an id later in the same batch (parent, connect, frames).
  Pass parent to attach and auto-place a node; never compute coordinates.
- Mark unresolved questions as open instead of guessing. When the spec is ready, build a review
  presentation (set_presentation) that walks through it in order. A frame can dive into a
  sub-presentation and come back: { \"node\": \"$x\", \"linkTo\": { \"presentation\": \"$detail\" } }
  (create the sub-presentation earlier in the batch).
- Read with get_spec (Markdown with `id:` markers). Never implement nodes marked open, or a scope
  that contains open nodes: list them and ask the human first.
- After implementing, mark the nodes implemented with set_status.
- The human watches the map live in the browser while you edit it.";

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateProjectParams {
    /// Name of the spec / software.
    pub name: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum SpecFormat {
    Markdown,
    Json,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GetSpecParams {
    pub project_id: String,
    /// Only this view (id). Omit for the whole project.
    #[serde(default)]
    pub view: Option<String>,
    /// "markdown" (default) or "json" (the raw project document with its revision).
    #[serde(default)]
    pub format: Option<SpecFormat>,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct EditSpecParams {
    pub project_id: String,
    /// Operations applied in order, all or nothing.
    #[schemars(with = "Vec<Operation>")]
    pub operations: Vec<Value>,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SetStatusParams {
    pub project_id: String,
    pub node_ids: Vec<String>,
    /// "open", "implemented", or null for decided. Required.
    #[serde(default, deserialize_with = "crate::spec::ops::present")]
    #[schemars(with = "Option<NodeStatus>")]
    pub status: Option<Option<NodeStatus>>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct WriteSpecArgs {
    /// What the spec is about.
    #[serde(default)]
    pub topic: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct ImplementSpecArgs {
    pub project_id: String,
    /// Only this view (id).
    #[serde(default)]
    pub view: Option<String>,
}

#[derive(Clone)]
pub struct FluinMcp {
    state: AppState,
    tool_router: ToolRouter<FluinMcp>,
    prompt_router: PromptRouter<FluinMcp>,
}

fn ok_json(value: Value) -> Result<CallToolResult, ErrorData> {
    Ok(CallToolResult::success(vec![ContentBlock::text(
        value.to_string(),
    )]))
}

fn tool_error(message: impl Into<String>) -> Result<CallToolResult, ErrorData> {
    Ok(CallToolResult::error(vec![ContentBlock::text(
        message.into(),
    )]))
}

fn service_error(err: ServiceError) -> Result<CallToolResult, ErrorData> {
    if let ServiceError::Db(e) = &err {
        tracing::error!(error = %e, "database error in MCP tool");
    }
    tool_error(err.to_string())
}

#[tool_router]
impl FluinMcp {
    pub fn new(state: AppState) -> Self {
        Self {
            state,
            tool_router: Self::tool_router(),
            prompt_router: Self::prompt_router(),
        }
    }

    #[tool(
        description = "List the specs (projects) with node counts: total, open and implemented."
    )]
    async fn list_projects(&self) -> Result<CallToolResult, ErrorData> {
        let summaries = match self.state.db.list_projects().await {
            Ok(s) => s,
            Err(e) => return service_error(e.into()),
        };
        let mut out = Vec::with_capacity(summaries.len());
        for s in summaries {
            let (nodes, open, implemented) = match service::load(&self.state, &s.id).await {
                Ok((project, _)) => markdown::counts(&project),
                Err(_) => (0, 0, 0),
            };
            out.push(json!({
                "id": s.id, "name": s.name, "revision": s.revision, "updatedAt": s.updated_at,
                "nodes": nodes, "open": open, "implemented": implemented,
            }));
        }
        ok_json(Value::Array(out))
    }

    #[tool(
        description = "Create a new spec (project) with one empty view. Returns its id and view id."
    )]
    async fn create_project(
        &self,
        Parameters(p): Parameters<CreateProjectParams>,
    ) -> Result<CallToolResult, ErrorData> {
        if p.name.trim().is_empty() {
            return tool_error("name must not be empty");
        }
        match service::create_project(&self.state, p.name.trim()).await {
            Ok(project) => ok_json(json!({
                "id": project.id, "viewId": project.views[0].id, "revision": 1,
            })),
            Err(e) => service_error(e),
        }
    }

    #[tool(
        description = "Read a spec. Markdown (default) lists open nodes first and marks every node \
with `id:<id>`; format \"json\" returns the raw project document and its revision."
    )]
    async fn get_spec(
        &self,
        Parameters(p): Parameters<GetSpecParams>,
    ) -> Result<CallToolResult, ErrorData> {
        let (project, revision) = match service::load(&self.state, &p.project_id).await {
            Ok(v) => v,
            Err(e) => return service_error(e),
        };
        match p.format.unwrap_or(SpecFormat::Markdown) {
            SpecFormat::Markdown => match markdown::render(&project, p.view.as_deref()) {
                Ok(md) => Ok(CallToolResult::success(vec![ContentBlock::text(md)])),
                Err(e) => tool_error(e),
            },
            SpecFormat::Json => ok_json(json!({ "revision": revision, "project": project })),
        }
    }

    #[tool(
        description = "Edit a spec with a batch of operations, applied all-or-nothing. Operations \
(field \"op\"): add_view, rename_view, delete_view, add_node, update_node, delete_node, connect, \
disconnect, set_presentation. Give new objects a \"ref\" like \"$login\" and use it as an id later in \
the batch. add_node with \"parent\" connects and auto-places the node; a decision parent needs \
\"branch\": \"yes\" or \"no\". set_presentation frames are node ids, or \
{ \"node\", \"ref\"?, \"linkTo\": { \"presentation\", \"frame\"? } } to dive into another presentation. \
Returns the new revision and the ids created for each ref."
    )]
    async fn edit_spec(
        &self,
        Parameters(p): Parameters<EditSpecParams>,
    ) -> Result<CallToolResult, ErrorData> {
        if p.operations.is_empty() {
            return tool_error("operations is empty; nothing to change");
        }
        let mut operations = Vec::with_capacity(p.operations.len());
        for (i, raw) in p.operations.into_iter().enumerate() {
            match serde_json::from_value::<Operation>(raw) {
                Ok(op) => operations.push(op),
                Err(e) => return tool_error(format!("operation {i}: {e}")),
            }
        }
        match service::edit(&self.state, &p.project_id, &operations).await {
            Ok(out) => ok_json(json!({
                "revision": out.revision, "refs": out.refs, "nodeIds": out.node_ids,
            })),
            Err(e) => service_error(e),
        }
    }

    #[tool(
        description = "Set the status of several nodes at once: \"implemented\" after building them, \
\"open\" for questions still to discuss, or null for decided."
    )]
    async fn set_status(
        &self,
        Parameters(p): Parameters<SetStatusParams>,
    ) -> Result<CallToolResult, ErrorData> {
        let Some(status) = p.status else {
            return tool_error(
                "status is required: \"open\", \"implemented\", or null for decided",
            );
        };
        if p.node_ids.is_empty() {
            return tool_error("nodeIds is empty; nothing to change");
        }
        match service::set_status(&self.state, &p.project_id, &p.node_ids, status).await {
            Ok(out) => ok_json(json!({ "revision": out.revision })),
            Err(e) => service_error(e),
        }
    }
}

#[prompt_router]
impl FluinMcp {
    #[prompt(
        name = "write_spec",
        description = "Discuss a piece of software with the user and write its spec in Fluin as you go."
    )]
    async fn write_spec(&self, Parameters(args): Parameters<WriteSpecArgs>) -> Vec<PromptMessage> {
        let topic = args
            .topic
            .map(|t| format!(" about: {t}"))
            .unwrap_or_default();
        let text = format!(
            "Let's write a spec in Fluin{topic}.\n\
             1. Use list_projects to find an existing spec, or create_project for a new one.\n\
             2. Discuss the software with me one question at a time. After each answer, record it \
             right away with edit_spec: ideas for requirements (acceptance criteria in notes), yes/no \
             decisions for conditions in the flow, views for modules.\n\
             3. Anything we haven't settled goes in as a node with status \"open\" — don't guess.\n\
             4. Keep batches small and connected (use parent so nodes are placed for me; I'm \
             watching the map live).\n\
             5. When I say the spec is ready, build a review presentation with set_presentation \
             that walks through it in order, and tell me which nodes are still open."
        );
        vec![PromptMessage::new_text(Role::User, text)]
    }

    #[prompt(
        name = "implement_spec",
        description = "Implement a Fluin spec (or one view of it) in the current repository."
    )]
    async fn implement_spec(
        &self,
        Parameters(args): Parameters<ImplementSpecArgs>,
    ) -> Vec<PromptMessage> {
        let scope = match &args.view {
            Some(v) => format!("view \"{v}\" of spec \"{}\"", args.project_id),
            None => format!("spec \"{}\"", args.project_id),
        };
        let text = format!(
            "Implement {scope} from Fluin in this repository.\n\
             1. Read it with get_spec (projectId \"{project}\"{view_arg}).\n\
             2. If the summary lists open nodes, stop: show them to me and ask how to settle them \
             before writing code. Open nodes block the whole scope.\n\
             3. Otherwise implement the decided nodes that are not marked implemented yet, following \
             the notes as acceptance criteria and the yes/no branches as the system's behaviour.\n\
             4. After each part works (tests passing), mark its nodes implemented with set_status \
             using the `id:` values from the Markdown.\n\
             5. Finish with a short report: what was built, which nodes were marked, anything that \
             didn't fit the spec.",
            project = args.project_id,
            view_arg = args
                .view
                .as_ref()
                .map(|v| format!(", view \"{v}\""))
                .unwrap_or_default(),
        );
        vec![PromptMessage::new_text(Role::User, text)]
    }
}

#[tool_handler(router = self.tool_router)]
#[prompt_handler(router = self.prompt_router)]
impl ServerHandler for FluinMcp {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(
            ServerCapabilities::builder()
                .enable_tools()
                .enable_prompts()
                .build(),
        )
        .with_server_info(Implementation::new("fluin", env!("CARGO_PKG_VERSION")))
        .with_instructions(INSTRUCTIONS)
    }
}

/// `/mcp`, behind the same bearer token as `/api`.
pub fn router(state: AppState) -> Router {
    let config = StreamableHttpServerConfig::default()
        .with_allowed_hosts(state.mcp_allowed_hosts.clone())
        .with_legacy_session_mode(false)
        .with_json_response(true)
        .with_max_request_body_bytes(MAX_BODY_BYTES)
        .with_cancellation_token(state.shutdown.child_token());
    let for_service = state.clone();
    let service = StreamableHttpService::new(
        move || Ok(FluinMcp::new(for_service.clone())),
        Arc::new(LocalSessionManager::default()),
        config,
    );
    Router::new()
        .route_service("/mcp", service)
        .layer(middleware::from_fn_with_state(
            state.clone(),
            crate::api::require_token,
        ))
        .with_state(state)
}
