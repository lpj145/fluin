use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode, header};
use fluin::db::Db;
use fluin::events::{EventSource, Events};
use fluin::{AppState, app};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;
use tower::ServiceExt;

async fn test_state(token: Option<&str>) -> AppState {
    AppState {
        db: Db::in_memory().await.expect("in-memory db"),
        api_token: token.map(str::to_owned),
        events: Events::new(),
        mcp_allowed_hosts: vec!["localhost".into()],
        shutdown: CancellationToken::new(),
    }
}

async fn test_app(token: Option<&str>) -> Router {
    app(test_state(token).await, None)
}

async fn call(
    app: &Router,
    method: Method,
    uri: &str,
    body: Option<Value>,
    token: Option<&str>,
) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(uri);
    if let Some(t) = token {
        req = req.header(header::AUTHORIZATION, format!("Bearer {t}"));
    }
    let req = match body {
        Some(b) => req
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(b.to_string())),
        None => req.body(Body::empty()),
    }
    .unwrap();

    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let json = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(Value::Null)
    };
    (status, json)
}

fn project(id: &str, name: &str) -> Value {
    json!({
        "id": id,
        "name": name,
        "createdAt": "2026-01-01T00:00:00.000Z",
        "updatedAt": "2026-01-01T00:00:00.000Z",
        "activeViewId": "v1",
        "views": [{ "id": "v1", "name": "Main", "nodes": [], "edges": [] }],
        "presentations": []
    })
}

#[tokio::test]
async fn health_is_public() {
    let app = test_app(Some("secret")).await;
    let (status, body) = call(&app, Method::GET, "/api/health", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "ok");
}

#[tokio::test]
async fn create_read_update_list_delete() {
    let app = test_app(None).await;

    let (status, created) = call(
        &app,
        Method::PUT,
        "/api/projects/p1",
        Some(json!({ "baseRevision": null, "project": project("p1", "First") })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{created}");
    assert_eq!(created["revision"], 1);

    let (status, got) = call(&app, Method::GET, "/api/projects/p1", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(got["revision"], 1);
    assert_eq!(got["project"], project("p1", "First"));

    let (status, updated) = call(
        &app,
        Method::PUT,
        "/api/projects/p1",
        Some(json!({ "baseRevision": 1, "project": project("p1", "Renamed") })),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(updated["revision"], 2);

    let (status, list) = call(&app, Method::GET, "/api/projects", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["id"], "p1");
    assert_eq!(list[0]["name"], "Renamed");
    assert_eq!(list[0]["revision"], 2);

    let (status, _) = call(
        &app,
        Method::DELETE,
        "/api/projects/p1?baseRevision=2",
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    let (status, _) = call(&app, Method::GET, "/api/projects/p1", None, None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Deleting again is fine (idempotent).
    let (status, _) = call(&app, Method::DELETE, "/api/projects/p1", None, None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn stale_writes_are_rejected_with_the_current_copy() {
    let app = test_app(None).await;
    let put =
        |base: Value, name: &str| json!({ "baseRevision": base, "project": project("p1", name) });

    call(
        &app,
        Method::PUT,
        "/api/projects/p1",
        Some(put(Value::Null, "A")),
        None,
    )
    .await;
    call(
        &app,
        Method::PUT,
        "/api/projects/p1",
        Some(put(json!(1), "B")),
        None,
    )
    .await;

    // Another client still based on revision 1.
    let (status, body) = call(
        &app,
        Method::PUT,
        "/api/projects/p1",
        Some(put(json!(1), "C")),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"], "conflict");
    assert_eq!(body["current"]["revision"], 2);
    assert_eq!(body["current"]["project"]["name"], "B");

    // Creating over an existing project is a conflict too.
    let (status, body) = call(
        &app,
        Method::PUT,
        "/api/projects/p1",
        Some(put(Value::Null, "D")),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["current"]["revision"], 2);

    // Updating a project that was deleted elsewhere: conflict with no current copy.
    call(&app, Method::DELETE, "/api/projects/p1", None, None).await;
    let (status, body) = call(
        &app,
        Method::PUT,
        "/api/projects/p1",
        Some(put(json!(2), "E")),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(body["current"].is_null());
}

#[tokio::test]
async fn stale_delete_is_rejected() {
    let app = test_app(None).await;
    call(
        &app,
        Method::PUT,
        "/api/projects/p1",
        Some(json!({ "baseRevision": null, "project": project("p1", "A") })),
        None,
    )
    .await;
    call(
        &app,
        Method::PUT,
        "/api/projects/p1",
        Some(json!({ "baseRevision": 1, "project": project("p1", "B") })),
        None,
    )
    .await;

    let (status, body) = call(
        &app,
        Method::DELETE,
        "/api/projects/p1?baseRevision=1",
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["current"]["revision"], 2);
}

#[tokio::test]
async fn invalid_payloads_are_rejected() {
    let app = test_app(None).await;
    let cases = [
        (
            "/api/projects/p1",
            json!({ "baseRevision": null, "project": [] }),
        ),
        (
            "/api/projects/p1",
            json!({ "baseRevision": null, "project": project("other", "X") }),
        ),
        (
            "/api/projects/p1",
            json!({ "baseRevision": null, "project": { "id": "p1", "views": [] } }),
        ),
        (
            "/api/projects/p1",
            json!({ "baseRevision": null, "project": { "id": "p1", "name": "X" } }),
        ),
        (
            "/api/projects/bad%20id",
            json!({ "baseRevision": null, "project": project("bad id", "X") }),
        ),
    ];
    for (uri, body) in cases {
        let (status, _) = call(&app, Method::PUT, uri, Some(body.clone()), None).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{uri} {body}");
    }
}

#[tokio::test]
async fn token_is_required_when_configured() {
    let app = test_app(Some("secret")).await;

    let (status, _) = call(&app, Method::GET, "/api/projects", None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let (status, _) = call(&app, Method::GET, "/api/projects", None, Some("wrong")).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let (status, _) = call(&app, Method::GET, "/api/projects", None, Some("secret")).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn unknown_api_routes_are_json_404() {
    let app = test_app(None).await;
    let (status, body) = call(&app, Method::GET, "/api/nope", None, None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"], "not_found");
}

#[tokio::test]
async fn data_survives_reconnecting_to_the_same_file() {
    let dir = std::env::temp_dir().join(format!("fluin-test-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("persist.db");
    let _ = std::fs::remove_file(&path);
    let url = format!("sqlite://{}", path.display());

    {
        let db = Db::connect(&url).await.unwrap();
        db.put_project("p1", "Kept", &project("p1", "Kept"), None)
            .await
            .unwrap();
    }

    let db = Db::connect(&url).await.unwrap();
    let record = db
        .get_project("p1")
        .await
        .unwrap()
        .expect("project persisted");
    assert_eq!(record.project["name"], "Kept");
    let _ = std::fs::remove_dir_all(&dir);
}

async fn raw_get(app: &Router, uri: &str, token: Option<&str>) -> (StatusCode, String, String) {
    let mut req = Request::builder().method(Method::GET).uri(uri);
    if let Some(t) = token {
        req = req.header(header::AUTHORIZATION, format!("Bearer {t}"));
    }
    let res = app
        .clone()
        .oneshot(req.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = res.status();
    let content_type = res
        .headers()
        .get(header::CONTENT_TYPE)
        .map(|v| v.to_str().unwrap().to_string())
        .unwrap_or_default();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (
        status,
        content_type,
        String::from_utf8_lossy(&bytes).into_owned(),
    )
}

#[tokio::test]
async fn spec_md_endpoint_returns_markdown() {
    let app = test_app(None).await;
    let mut p = project("p1", "First");
    p["views"][0]["nodes"] = json!([{ "id": "n1", "kind": "idea", "text": "Login", "notes": "",
        "x": 0, "y": 0, "width": 176, "height": 74, "status": "open" }]);
    call(
        &app,
        Method::PUT,
        "/api/projects/p1",
        Some(json!({ "baseRevision": null, "project": p })),
        None,
    )
    .await;

    let (status, content_type, body) = raw_get(&app, "/api/projects/p1/spec.md", None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(content_type, "text/markdown; charset=utf-8");
    assert!(body.starts_with("# First\n"), "{body}");
    assert!(body.contains("- Login `id:n1` [open]"), "{body}");

    let (status, _, _) = raw_get(&app, "/api/projects/p1/spec.md?view=v1", None).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _, _) = raw_get(&app, "/api/projects/p1/spec.md?view=nope", None).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _, _) = raw_get(&app, "/api/projects/missing/spec.md", None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn spec_md_requires_token() {
    let app = test_app(Some("secret")).await;
    let (status, _, _) = raw_get(&app, "/api/projects/p1/spec.md", None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn put_and_delete_publish_events() {
    let state = test_state(None).await;
    let mut rx = state.events.subscribe();
    let app = app(state, None);
    call(
        &app,
        Method::PUT,
        "/api/projects/p1",
        Some(json!({ "baseRevision": null, "project": project("p1", "A") })),
        None,
    )
    .await;
    let created = rx.try_recv().expect("event after PUT");
    assert_eq!(created.project_id, "p1");
    assert_eq!(created.revision, Some(1));
    assert_eq!(created.source, EventSource::Api);

    call(&app, Method::DELETE, "/api/projects/p1", None, None).await;
    let deleted = rx.try_recv().expect("event after DELETE");
    assert_eq!(deleted.revision, None);

    // A rejected write publishes nothing.
    call(
        &app,
        Method::PUT,
        "/api/projects/p2",
        Some(json!({ "baseRevision": 7, "project": project("p2", "B") })),
        None,
    )
    .await;
    assert!(rx.try_recv().is_err());
}

#[tokio::test]
async fn events_endpoint_streams_sse() {
    let app = test_app(None).await;
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/events")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        res.headers()[header::CONTENT_TYPE].to_str().unwrap(),
        "text/event-stream"
    );
    call(
        &app,
        Method::PUT,
        "/api/projects/p9",
        Some(json!({ "baseRevision": null, "project": project("p9", "A") })),
        None,
    )
    .await;
    let mut body = res.into_body();
    let frame = tokio::time::timeout(std::time::Duration::from_secs(2), body.frame())
        .await
        .expect("an event within 2s")
        .unwrap()
        .unwrap();
    let text = String::from_utf8(frame.into_data().unwrap().to_vec()).unwrap();
    assert!(text.contains("event: project"), "{text}");
    assert!(text.contains("\"projectId\":\"p9\""), "{text}");
}

#[tokio::test]
async fn events_require_token() {
    let app = test_app(Some("secret")).await;
    let (status, _) = call(&app, Method::GET, "/api/events", None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn event_streams_end_on_shutdown() {
    let state = test_state(None).await;
    // Keep the event channel open: only the shutdown token may end the stream.
    let keep_alive = state.clone();
    let app = app(state, None);
    let res = app
        .oneshot(
            Request::builder()
                .uri("/api/events")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let mut body = res.into_body();
    keep_alive.shutdown.cancel();
    let next = tokio::time::timeout(std::time::Duration::from_secs(2), body.frame())
        .await
        .expect("the stream must end when the server shuts down");
    assert!(next.is_none(), "stream should be finished");
}
