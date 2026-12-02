//! MCP server at `/mcp`, driven with raw JSON-RPC over streamable HTTP.

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode, header};
use fluin::db::Db;
use fluin::events::{EventSource, Events};
use fluin::spec::{self, ops::Operation};
use fluin::{AppState, app};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;

async fn state(token: Option<&str>, hosts: &[&str]) -> AppState {
    AppState {
        db: Db::in_memory().await.unwrap(),
        api_token: token.map(str::to_owned),
        events: Events::new(),
        mcp_allowed_hosts: hosts.iter().map(|h| h.to_string()).collect(),
        shutdown: tokio_util::sync::CancellationToken::new(),
    }
}

fn default_hosts() -> Vec<&'static str> {
    vec!["localhost", "127.0.0.1", "::1"]
}

struct Client {
    app: Router,
    host: String,
    token: Option<String>,
    session: Option<String>,
    next_id: u64,
}

impl Client {
    fn new(app: Router) -> Self {
        Self {
            app,
            host: "localhost".into(),
            token: None,
            session: None,
            next_id: 1,
        }
    }

    async fn post(&mut self, body: Value) -> (StatusCode, Option<Value>) {
        let mut req = Request::builder()
            .method(Method::POST)
            .uri("/mcp")
            .header(header::HOST, &self.host)
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::ACCEPT, "application/json, text/event-stream")
            .header("mcp-protocol-version", "2025-06-18");
        if let Some(t) = &self.token {
            req = req.header(header::AUTHORIZATION, format!("Bearer {t}"));
        }
        if let Some(s) = &self.session {
            req = req.header("mcp-session-id", s);
        }
        let res = self
            .app
            .clone()
            .oneshot(req.body(Body::from(body.to_string())).unwrap())
            .await
            .unwrap();
        let status = res.status();
        if let Some(s) = res.headers().get("mcp-session-id") {
            self.session = Some(s.to_str().unwrap().to_string());
        }
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let text = String::from_utf8_lossy(&bytes);
        let json = serde_json::from_str::<Value>(&text).ok().or_else(|| {
            // SSE fallback: the last `data:` line carries the response.
            text.lines()
                .filter_map(|l| l.strip_prefix("data:"))
                .filter_map(|d| serde_json::from_str::<Value>(d.trim()).ok())
                .next_back()
        });
        (status, json)
    }

    async fn initialize(&mut self) -> StatusCode {
        let (status, _) = self
            .post(
                json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {
                "protocolVersion": "2025-06-18", "capabilities": {},
                "clientInfo": { "name": "test", "version": "0" } } }),
            )
            .await;
        if status.is_success() {
            self.post(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))
                .await;
        }
        status
    }

    async fn request(&mut self, method: &str, params: Value) -> Value {
        self.next_id += 1;
        let (status, body) = self
            .post(
                json!({ "jsonrpc": "2.0", "id": self.next_id, "method": method, "params": params }),
            )
            .await;
        assert!(status.is_success(), "{method}: {status} {body:?}");
        let body = body.expect("json-rpc response");
        assert!(body.get("error").is_none(), "{method}: {body}");
        body["result"].clone()
    }

    /// Calls a tool and returns `(is_error, text)`.
    async fn tool(&mut self, name: &str, args: Value) -> (bool, String) {
        let result = self
            .request("tools/call", json!({ "name": name, "arguments": args }))
            .await;
        let text = result["content"][0]["text"]
            .as_str()
            .unwrap_or("")
            .to_string();
        (result["isError"].as_bool().unwrap_or(false), text)
    }

    async fn tool_json(&mut self, name: &str, args: Value) -> Value {
        let (is_error, text) = self.tool(name, args).await;
        assert!(!is_error, "{name}: {text}");
        serde_json::from_str(&text).unwrap_or_else(|_| panic!("{name} returned non-JSON: {text}"))
    }
}

async fn client(token: Option<&str>) -> (Client, AppState) {
    let st = state(token, &default_hosts()).await;
    let mut c = Client::new(app(st.clone(), None));
    c.token = token.map(str::to_owned);
    assert!(c.initialize().await.is_success());
    (c, st)
}

#[tokio::test]
async fn lists_tools_and_prompts() {
    let (mut c, _) = client(None).await;
    let tools = c.request("tools/list", json!({})).await;
    let mut names: Vec<&str> = tools["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    names.sort();
    assert_eq!(
        names,
        [
            "create_project",
            "edit_spec",
            "get_spec",
            "list_projects",
            "set_status"
        ]
    );
    let prompts = c.request("prompts/list", json!({})).await;
    let mut names: Vec<&str> = prompts["prompts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["name"].as_str().unwrap())
        .collect();
    names.sort();
    assert_eq!(names, ["implement_spec", "write_spec"]);
    let prompt = c
        .request(
            "prompts/get",
            json!({ "name": "implement_spec", "arguments": { "project_id": "p1" } }),
        )
        .await;
    let text = prompt["messages"][0]["content"]["text"].as_str().unwrap();
    assert!(text.contains("p1"), "{text}");
    assert!(text.contains("open"), "{text}");
}

#[tokio::test]
async fn create_edit_and_read_spec() {
    let (mut c, _) = client(None).await;
    let created = c
        .tool_json("create_project", json!({ "name": "Checkout" }))
        .await;
    let project_id = created["id"].as_str().unwrap().to_string();
    let view_id = created["viewId"].as_str().unwrap().to_string();
    assert_eq!(created["revision"], 1);

    let edited = c
        .tool_json(
            "edit_spec",
            json!({ "projectId": project_id, "operations": [
                { "op": "add_node", "ref": "$m", "view": view_id, "kind": "decision", "text": "Is a member?" },
                { "op": "add_node", "ref": "$y", "view": view_id, "kind": "idea", "text": "Dashboard", "parent": "$m", "branch": "yes" },
                { "op": "add_node", "view": view_id, "kind": "idea", "text": "Signup", "parent": "$m", "branch": "no", "status": "open" }
            ] }),
        )
        .await;
    assert_eq!(edited["revision"], 2);
    let dashboard = edited["refs"]["$y"].as_str().unwrap().to_string();

    let (is_error, md) = c.tool("get_spec", json!({ "projectId": project_id })).await;
    assert!(!is_error, "{md}");
    assert!(md.contains("# Checkout"), "{md}");
    assert!(md.contains("**Yes →** Dashboard"), "{md}");
    assert!(md.contains("Open: 1"), "{md}");

    let status = c
        .tool_json(
            "set_status",
            json!({ "projectId": project_id, "nodeIds": [dashboard], "status": "implemented" }),
        )
        .await;
    assert_eq!(status["revision"], 3);

    let list = c.tool_json("list_projects", json!({})).await;
    assert_eq!(list[0]["id"], project_id.as_str());
    assert_eq!(list[0]["nodes"], 3);
    assert_eq!(list[0]["open"], 1);
    assert_eq!(list[0]["implemented"], 1);

    let raw = c
        .tool_json(
            "get_spec",
            json!({ "projectId": project_id, "format": "json" }),
        )
        .await;
    assert_eq!(raw["revision"], 3);
    assert_eq!(
        raw["project"]["views"][0]["nodes"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
}

#[tokio::test]
async fn invalid_batch_is_a_tool_error_not_a_crash() {
    let (mut c, _) = client(None).await;
    let created = c.tool_json("create_project", json!({ "name": "X" })).await;
    let (is_error, text) = c
        .tool(
            "edit_spec",
            json!({ "projectId": created["id"], "operations": [
                { "op": "add_node", "view": "missing", "kind": "idea", "text": "A" }
            ] }),
        )
        .await;
    assert!(is_error);
    assert!(text.contains("operation 0"), "{text}");

    let (is_error, text) = c
        .tool("get_spec", json!({ "projectId": "does-not-exist" }))
        .await;
    assert!(is_error);
    assert!(text.contains("not found"), "{text}");
}

#[tokio::test]
async fn concurrent_edits_are_all_kept() {
    let st = state(None, &default_hosts()).await;
    let created = spec::service::create_project(&st, "Race").await.unwrap();
    let view = created.views[0].id.clone();
    let op = |text: &str| -> Vec<Operation> {
        serde_json::from_value(
            json!([{ "op": "add_node", "view": view, "kind": "idea", "text": text }]),
        )
        .unwrap()
    };
    let (a, b, c) = (op("A"), op("B"), op("C"));
    let (ra, rb, rc) = tokio::join!(
        spec::service::edit(&st, &created.id, &a),
        spec::service::edit(&st, &created.id, &b),
        spec::service::edit(&st, &created.id, &c),
    );
    ra.unwrap();
    rb.unwrap();
    rc.unwrap();
    let record = st.db.get_project(&created.id).await.unwrap().unwrap();
    assert_eq!(record.revision, 4);
    assert_eq!(
        record.project["views"][0]["nodes"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
}

#[tokio::test]
async fn mcp_write_publishes_event_with_source_mcp_and_touched_ids() {
    let (mut c, st) = client(None).await;
    let created = c.tool_json("create_project", json!({ "name": "Ev" })).await;
    let mut rx = st.events.subscribe();
    let edited = c
        .tool_json(
            "edit_spec",
            json!({ "projectId": created["id"], "operations": [
                { "op": "add_node", "ref": "$a", "view": created["viewId"], "kind": "idea", "text": "A" }
            ] }),
        )
        .await;
    let event = rx.try_recv().expect("event");
    assert_eq!(event.source, EventSource::Mcp);
    assert_eq!(event.project_id, created["id"].as_str().unwrap());
    assert_eq!(event.revision, Some(2));
    assert_eq!(
        event.view_ids,
        vec![created["viewId"].as_str().unwrap().to_string()]
    );
    assert_eq!(
        event.node_ids,
        vec![edited["refs"]["$a"].as_str().unwrap().to_string()]
    );
}

#[tokio::test]
async fn mcp_requires_token_when_configured() {
    let st = state(Some("secret"), &default_hosts()).await;
    let mut anonymous = Client::new(app(st.clone(), None));
    assert_eq!(anonymous.initialize().await, StatusCode::UNAUTHORIZED);

    let mut authed = Client::new(app(st, None));
    authed.token = Some("secret".into());
    assert!(authed.initialize().await.is_success());
}

#[tokio::test]
async fn foreign_host_rejected_by_default_and_allowed_when_configured() {
    let st = state(None, &default_hosts()).await;
    let mut c = Client::new(app(st, None));
    c.host = "fluin.example.com".into();
    assert!(!c.initialize().await.is_success());

    let st = state(None, &["fluin.example.com"]).await;
    let mut c = Client::new(app(st, None));
    c.host = "fluin.example.com".into();
    assert!(c.initialize().await.is_success());
}

#[tokio::test]
async fn edit_spec_schema_describes_every_operation() {
    let (mut c, _) = client(None).await;
    let tools = c.request("tools/list", json!({})).await;
    let edit = tools["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["name"] == "edit_spec")
        .unwrap();
    let schema = edit["inputSchema"].to_string();
    for op in [
        "add_view",
        "rename_view",
        "delete_view",
        "add_node",
        "update_node",
        "delete_node",
        "connect",
        "disconnect",
        "set_presentation",
    ] {
        assert!(
            schema.contains(&format!("\"{op}\"")),
            "{op} missing from {schema}"
        );
    }
}

#[tokio::test]
async fn set_status_requires_an_explicit_status_and_batches_must_not_be_empty() {
    let (mut c, _) = client(None).await;
    let created = c.tool_json("create_project", json!({ "name": "S" })).await;
    let edited = c
        .tool_json(
            "edit_spec",
            json!({ "projectId": created["id"], "operations": [
                { "op": "add_node", "ref": "$a", "view": created["viewId"], "kind": "idea", "text": "A", "status": "implemented" }
            ] }),
        )
        .await;
    let node = edited["refs"]["$a"].clone();

    // Forgetting `status` must not silently clear it.
    let (is_error, text) = c
        .tool(
            "set_status",
            json!({ "projectId": created["id"], "nodeIds": [node] }),
        )
        .await;
    assert!(is_error, "{text}");
    assert!(text.contains("status"), "{text}");

    // Explicit null clears it.
    let out = c
        .tool_json(
            "set_status",
            json!({ "projectId": created["id"], "nodeIds": [node], "status": null }),
        )
        .await;
    assert_eq!(out["revision"], 3);

    let (is_error, _) = c
        .tool(
            "edit_spec",
            json!({ "projectId": created["id"], "operations": [] }),
        )
        .await;
    assert!(is_error);
    let (is_error, _) = c
        .tool(
            "set_status",
            json!({ "projectId": created["id"], "nodeIds": [], "status": "open" }),
        )
        .await;
    assert!(is_error);
}
