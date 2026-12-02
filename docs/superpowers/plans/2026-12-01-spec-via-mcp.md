# Specs via MCP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an agent (Claude Code) write, read and mark progress on a Fluin spec through an MCP server, while the browser shows the agent's changes live and follows it.

**Architecture:** The Rust backend gains a pure `spec` module (typed project model, layout, batch operations, Markdown), an event bus with an SSE endpoint, and an `rmcp` streamable-HTTP MCP server at `/mcp`. All of them write through the existing `Db::put_project` revision check. The Vue front gains a node `status`, keeps the open view out of sync, listens to `/api/events`, and gets a "Follow" toggle.

**Tech Stack:** Rust 2024, Axum 0.8, sqlx 0.9 / SQLite, `rmcp` 3.12.0 (features `server`, `macros`, `transport-streamable-http-server`), `schemars` (via rmcp), Vue 3 + TS, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-01-spec-via-mcp-design.md`

## Global Constraints

- Do **not** `git commit` unless the user asks; each task ends with a checkpoint (full checks green) instead.
- UI text in English. Demo content stays in Portuguese. No i18n.
- Decisions are yes/no only: `branch: 'yes' | 'no'`. `yes` leaves the right port, `no` the bottom port.
- Node status: `status?: 'open' | 'implemented'`; absent = decided.
- Old projects without the new fields must keep loading unchanged.
- One binary serves `/api`, `/mcp` and the static front.
- `FLUIN_API_TOKEN`, when set, protects `/api/*` (except `/api/health`), `/api/events` and `/mcp` with the same `Authorization: Bearer`.
- Front checks: `cd web && npm run lint && npm run format:check && npm test && npm run build` (`build` runs `vue-tsc -b`).
- Backend checks: `cd backend && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test`.

## Review Focus

1. Agent batch that references a node id from a **different view** in `connect`/`add_node.parent` → must fail with a clear error, never create a cross-view edge.
2. Browser has the agent's project open **while editing text** of a node when an MCP write arrives → map updates, editor and camera don't jump (Follow exception).
3. Event stream drops (backend restarted) → front reconnects with backoff and the pill doesn't stay "Synced" while offline; a missed event is recovered by the next full reconcile.
4. Markdown for a view with a **cycle** (A → B → A) and a node with two parents → each node printed once, later references as `↪`.
5. Deployed behind a real hostname → `/mcp` rejects the request by default (rmcp loopback `allowed_hosts`); `FLUIN_MCP_ALLOWED_HOSTS` must make it work.

Each of these has a test in its owning task (marked **[RF n]**).

---

### Task 1: Node status in the editor

**Files:**
- Modify: `web/src/types/project.ts` (add `NodeStatus`, `FlowNode.status`)
- Modify: `web/src/store/persistence.ts` (`normalizeNode`)
- Modify: `web/src/store/graph.ts` (`setNodeStatus`, reset in `updateNodeText`/`updateNodeNotes`)
- Modify: `web/src/engine/canvasRenderer.ts` (status badge)
- Modify: `web/src/components/NodeDetailsBar.vue` (status control)
- Modify: `web/src/composables/useProjectsStore.ts` (expose `setNodeStatus`)
- Test: `web/src/composables/useProjectsStore.test.ts`

**Interfaces:**
- Produces: `export type NodeStatus = 'open' | 'implemented'`; `FlowNode.status?: NodeStatus`; `setNodeStatus(nodeId: string, status: NodeStatus | null): void` (records history, `scheduleSave`).

- [ ] **Step 1: Write failing tests** in `useProjectsStore.test.ts`:
  - `keeps a valid node status and drops unknown ones when loading`: store a project in `fluin:projects:v3` whose nodes have `status: 'open'`, `'implemented'`, `'weird'`; after load expect `'open'`, `'implemented'`, `undefined`.
  - `setNodeStatus is undoable`: set `'open'`, then `undo()` → `undefined`; `setNodeStatus(id, null)` removes the key.
  - `editing text or notes of an implemented node clears its status`: `implemented` + `updateNodeText(id, 'changed')` → `undefined`; same for `updateNodeNotes(id, 'x')`; `moveNode` leaves it.
  - `an open node stays open when its text changes`.
- [ ] **Step 2:** `cd web && npx vitest run src/composables/useProjectsStore.test.ts` → the 4 new tests FAIL.
- [ ] **Step 3:** Implement. `normalizeNode` keeps `status` only if it is one of the two values (omit the key otherwise). Reset rule only for `implemented`. Renderer: a small circular badge at the node's top-right corner (`?` for open, `✓` for implemented) using existing theme tokens; must not change `width/height`. `NodeDetailsBar`: a three-option control "Decided / Open / Implemented" calling `setNodeStatus`.
- [ ] **Step 4:** same command → PASS; then full front checks.
- [ ] **Step 5: Checkpoint** (no commit).

### Task 2: Open view is per-browser state

**Files:**
- Modify: `web/src/store/sync.ts` (`projectHash`, `adoptRemote`)
- Test: `web/src/store/sync.test.ts`

**Interfaces:**
- Consumes: existing `projectHash(project)`, `adoptRemote(record)`.
- Produces: `projectHash` ignores `activeViewId`; `adoptRemote` keeps the local `activeViewId` when that view still exists in the incoming project.

- [ ] **Step 1: Write failing tests** in `sync.test.ts`:
  - `switching views is not a local change`: server seeds a project with views v1, v2; sync; `store.selectView('v2')`; `server.requests = []`; `syncNow()` → zero `PUT` requests.
  - `a remote update keeps the view this browser has open`: after selecting v2 locally, `server.editRemotely` renames the project (its stored `activeViewId` is `v1`); `syncNow()` → `activeViewId.value === 'v2'`, no conflict copy.
  - `falls back when the open view was deleted remotely`: remote removes v2 → active view becomes the incoming project's `activeViewId` (or first view).
- [ ] **Step 2:** `npx vitest run src/store/sync.test.ts` → FAIL.
- [ ] **Step 3:** Hash `JSON.stringify({ ...project, activeViewId: null })`. In `adoptRemote`, copy the previous local `activeViewId` onto `incoming` if `incoming.views` contains it.
- [ ] **Step 4:** PASS + full front checks. **Step 5: Checkpoint.**

### Task 3: Rust spec model and layout

**Files:**
- Create: `backend/src/spec/mod.rs`, `backend/src/spec/model.rs`, `backend/src/spec/layout.rs`
- Create: `backend/tests/fixtures/node_dimensions.json`
- Modify: `backend/src/lib.rs` (`pub mod spec;`), `backend/Cargo.toml`
- Test: `backend/src/spec/layout.rs` (unit tests), `web/src/engine/nodeLayout.test.ts`

**Interfaces:**
- Produces (`spec::model`), all `#[serde(rename_all = "camelCase")]`, each struct with `#[serde(flatten)] pub extra: serde_json::Map<String, Value>` so unknown fields survive a round trip:
  - `Project { id, name, created_at, updated_at: String, active_view_id: Option<String>, views: Vec<View>, presentations: Vec<Presentation>, extra }`
  - `View { id, name, created_at, updated_at, nodes: Vec<Node>, edges: Vec<Edge>, extra }`
  - `Node { id, kind: NodeKind, text: String, notes: Option<String>, x, y, width, height: f64, status: Option<NodeStatus>, extra }`
  - `Edge { id, source, target, source_port: Option<PortSide>, target_port: Option<PortSide>, bidirectional: Option<bool>, branch: Option<Branch>, extra }`
  - `Presentation { id, name, created_at, updated_at, frames: Vec<Frame>, extra }`, `Frame { id, view_id, node_id, link_to: Option<Value>, extra }`
  - enums (lowercase serde): `NodeKind { Idea, Decision }`, `NodeStatus { Open, Implemented }`, `Branch { Yes, No }`, `PortSide { Top, Right, Bottom, Left }`
  - `Option` fields use `skip_serializing_if = "Option::is_none"`.
  - `pub fn new_id(prefix: &str) -> String` — same shape as front `createId`: `{prefix}-{millis base36}-{4 random base36 chars}`; `pub fn now_iso() -> String` (UTC, millisecond `...Z` like `toISOString`).
- Produces (`spec::layout`):
  - `pub fn node_dimensions(kind: NodeKind, text: &str) -> (f64, f64)` — exact port of `computeNodeDimensions` (`web/src/engine/nodeLayout.ts`), including `Math.round` (round half up toward +∞ like JS) and `chars` counted as UTF-16 code units (`text.encode_utf16().count()`), lines split on `\n`.
  - `pub fn place_child(view: &View, parent: &Node, branch: Option<Branch>) -> (f64, f64, PortSide, PortSide)` — returns `(x, y, source_port, target_port)`; direction right for ideas and `yes`, bottom for `no`; step `max(270, parent.width + 110)` / `max(185, parent.height + 95)`; nudge loop identical to `branchNodeInDirection` (8 tries, overlap `|dx|<70 && |dy|<55`, +125 y when horizontal, +220 x when vertical).
  - `pub fn place_root(view: &View) -> (f64, f64)` — `(0, 0)` for an empty view; otherwise `x = min x of nodes`, `y = max(y + height) + 120`.
- Cargo: add `rmcp = { version = "3.12.0", features = ["server", "macros", "transport-streamable-http-server"] }`, `rand`, `tokio-stream` (Task 6), `futures-util` as needed. Use `rmcp::schemars` re-export for `JsonSchema`.

- [ ] **Step 1: Write fixture + failing tests.** `node_dimensions.json`: array of `{kind, text, width, height}` covering `""`, `"Nova ideia"`, a 42+-char text, a 3-line text, a 5-line text, an accented text (`"Decisão?"`), for both kinds. Generate expected values once by running the TS function (a throwaway `npx tsx -e` script in the scratchpad). Rust test `dimensions_match_front_fixture` reads `tests/fixtures/node_dimensions.json` via `include_str!("../../tests/fixtures/node_dimensions.json")`. Vitest `nodeLayout.test.ts` `matches the shared fixture` reads the same file (`../../../backend/tests/fixtures/node_dimensions.json`). Rust tests: `child_goes_right_for_yes_and_bottom_for_no`, `child_is_nudged_off_an_existing_node`, `root_goes_below_the_lowest_node`, `project_round_trips_unknown_fields` (parse a project with an extra top-level and node-level key, serialize, keys still there).
- [ ] **Step 2:** `cargo test spec::` → FAIL (missing module).
- [ ] **Step 3:** Implement model + layout.
- [ ] **Step 4:** `cargo test` and `npx vitest run src/engine/nodeLayout.test.ts` → PASS. **Step 5: Checkpoint.**

### Task 4: Batch operations (`edit_spec` engine)

**Files:**
- Create: `backend/src/spec/ops.rs`
- Test: unit tests in `backend/src/spec/ops.rs`

**Interfaces:**
- Consumes: Task 3 model/layout.
- Produces:
  ```rust
  #[derive(Deserialize, JsonSchema)] #[serde(tag = "op", rename_all = "snake_case")]
  pub enum Operation {
      AddView { r#ref: Option<String>, name: String },
      RenameView { view: String, name: String },
      DeleteView { view: String },
      AddNode { r#ref: Option<String>, view: String, kind: NodeKind, text: String,
                notes: Option<String>, status: Option<NodeStatus>, parent: Option<String>, branch: Option<Branch> },
      UpdateNode { node: String, text: Option<String>, notes: Option<String>,
                   status: Option<Option<NodeStatus>>, kind: Option<NodeKind> },
      DeleteNode { node: String },
      Connect { source: String, target: String, branch: Option<Branch>, bidirectional: Option<bool> },
      Disconnect { edge: String },
      SetPresentation { r#ref: Option<String>, presentation: Option<String>, name: String, frames: Vec<String> },
  }
  pub struct Applied { pub refs: BTreeMap<String, String>, pub view_ids: Vec<String>, pub node_ids: Vec<String> }
  pub struct OpError { pub index: usize, pub message: String }
  pub fn apply(project: &Project, ops: &[Operation]) -> Result<(Project, Applied), OpError>
  pub fn set_status(project: &Project, node_ids: &[String], status: Option<NodeStatus>) -> Result<(Project, Applied), OpError>
  ```
  (`ref` serializes as `"ref"`.) Any id field accepts either a real id or a `$name` ref defined earlier in the same batch. `view_ids` = touched views, most recent first, deduplicated; `node_ids` = created/updated nodes. `apply` works on a clone; on error the input is untouched.

Rules to implement and test:
- `add_node` with `parent`: parent must be in the same `view`; parent decision ⇒ `branch` required and that branch not already used by the parent; parent idea ⇒ `branch` forbidden. Position via `place_child`, edge gets ports from it. Without parent: `place_root`. Size via `node_dimensions`.
- `update_node`: text change recomputes size; text or notes change on an `implemented` node (and `status` not given in the same op) clears status. `status: null` clears explicitly. Kind change from decision to idea clears `branch` on outgoing edges.
- `connect`: both nodes in the same view **[RF 1]**; same branch rules as `add_node`; no duplicate edge source→target. Ports: `right`/`left` for horizontal, `bottom`/`top` for `no`.
- `delete_node`: removes its edges and every presentation frame pointing to it. `delete_view`: refuses the last view; removes frames pointing to it.
- `set_presentation`: frames are node ids (any view); creates when `presentation` is absent, otherwise replaces frames + name.
- Updates `updated_at` of touched views, presentations and the project with `now_iso()`. Never touches `active_view_id`.
- Error messages name the op index and the cause, e.g. `operation 3 (add_node): parent "$login" is a decision; give branch "yes" or "no"`.

- [ ] **Step 1: Write failing tests:** `builds_a_tree_with_refs_in_one_batch`, `batch_is_all_or_nothing` (3rd op invalid → `Err{index:2}`, original unchanged), `decision_children_need_a_free_branch`, `idea_children_reject_branch`, `cross_view_connect_is_rejected` **[RF 1]**, `delete_node_cascades_edges_and_frames`, `last_view_cannot_be_deleted`, `editing_implemented_node_clears_status`, `explicit_status_in_same_update_wins`, `set_presentation_creates_then_replaces`, `unknown_ref_is_an_error`, `active_view_is_never_changed`.
- [ ] **Step 2:** `cargo test spec::ops` → FAIL. **Step 3:** implement. **Step 4:** PASS + backend checks. **Step 5: Checkpoint.**

### Task 5: Markdown rendering and `GET /api/projects/{id}/spec.md`

**Files:**
- Create: `backend/src/spec/markdown.rs`
- Modify: `backend/src/api.rs` (route `/projects/{id}/spec.md`, query `?view=<id>`), `backend/src/db.rs` only if a helper is needed
- Test: unit tests in `markdown.rs`; `backend/tests/api.rs`

**Interfaces:**
- Produces: `pub fn render(project: &Project, view: Option<&str>) -> Result<String, String>` (Err for unknown view id) and `pub fn open_nodes(project: &Project, view: Option<&str>) -> Vec<(String /*view name*/, String /*node id*/, String /*text*/)>`; `pub fn counts(project: &Project) -> (usize /*nodes*/, usize /*open*/, usize /*implemented*/)`.

Format (fixed so the agent can rely on it):
```
# <project name>

Nodes: 12 · Open: 2 · Implemented: 5

**Open (blocks implementing this scope):**
- <text> — view "<view>" `id:<node id>`

## <view name>

- <idea text> `id:<id>` [open|implemented]
  > note lines, each prefixed with "> "
- **<decision text>** `id:<id>`
  - **Yes →** <child rendered as above, nested>
  - **No →** ...
  - ↪ back to "<text>" `id:<id>`     (already printed node)
- <A> `id:..` ↔ <B>                  (bidirectional edges: "↔ <target text>" sub-item)

### Unconnected
- ...

## Presentations
1. **<presentation name>**: <node text> → <node text> → ...
```
Traversal per view: roots = nodes with no incoming edge (bidirectional edges count as no incoming for both ends), ordered by `(y, x)`; DFS from each root, children ordered yes, no, then unlabeled by `(y, x)`; a node already printed becomes a `↪` line **[RF 4]**. If every node has an incoming edge (pure cycle), start from the top-left node. Nodes not reached go to `### Unconnected`. The "Open" block is omitted when there are none. With `view`, only that view's section and its open nodes; presentations section only lists frames in that view.

- [ ] **Step 1: Failing tests:** `renders_decision_branches_in_yes_no_order`, `prints_each_node_once_in_cycles_and_joins` **[RF 4]**, `lists_open_nodes_in_summary`, `notes_are_quoted`, `view_scope_limits_output`, `unknown_view_is_an_error`; integration `spec_md_endpoint_returns_markdown` (status 200, `content-type: text/markdown; charset=utf-8`, contains `# First`) and `spec_md_requires_token`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS + checks. **Step 5: Checkpoint.**

### Task 6: Event bus and `GET /api/events`

**Files:**
- Create: `backend/src/events.rs`
- Modify: `backend/src/lib.rs` (`AppState.events: Events`), `backend/src/api.rs` (publish on PUT/DELETE; route `/events`), `backend/src/main.rs`, `backend/tests/api.rs` (`test_app` builds `Events::new()`)
- Test: `backend/tests/api.rs`

**Interfaces:**
- Produces:
  ```rust
  #[derive(Clone, Serialize)] #[serde(rename_all = "camelCase")]
  pub struct ProjectEvent { pub project_id: String, pub revision: Option<i64> /* None = deleted */,
      pub source: EventSource /* "api" | "mcp" */, pub view_ids: Vec<String>, pub node_ids: Vec<String> }
  #[derive(Clone)] pub struct Events(tokio::sync::broadcast::Sender<ProjectEvent>);
  impl Events { pub fn new() -> Self /* capacity 256 */; pub fn publish(&self, e: ProjectEvent); pub fn subscribe(&self) -> broadcast::Receiver<ProjectEvent>; }
  ```
- SSE: `event: project` with JSON data per event; a `: ping` comment every 20s (`axum::response::sse::KeepAlive`); on `RecvError::Lagged` send `event: resync` (front then runs a full reconcile). Route sits behind `require_token`.

- [ ] **Step 1: Failing tests:** `put_and_delete_publish_events` (subscribe via `state.events.subscribe()` before calling the router; PUT → `revision: Some(1), source: api`; DELETE → `revision: None`), `events_endpoint_streams_sse` (GET `/api/events`, read the first chunk after a PUT, contains `event: project` and the project id), `events_require_token`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS + checks. **Step 5: Checkpoint.**

### Task 7: MCP server at `/mcp`

**Files:**
- Create: `backend/src/mcp.rs` (server, tools, prompts, instructions), `backend/src/spec/service.rs` (load → apply → put with retry → publish)
- Modify: `backend/src/lib.rs` (mount `/mcp`), `backend/src/config.rs` (`FLUIN_MCP_ALLOWED_HOSTS`), `backend/src/main.rs`
- Test: `backend/tests/mcp.rs`

**Interfaces:**
- Consumes: Tasks 3–6, `Db::{list_projects, get_project, put_project}`, `WriteOutcome`.
- Produces (`spec::service`):
  ```rust
  pub enum ServiceError { NotFound, Invalid(String) /* op error text */, Corrupt(String), Db(sqlx::Error), Busy /* 3 conflicts */ }
  pub async fn edit(state: &AppState, project_id: &str, ops: &[Operation]) -> Result<EditOutcome, ServiceError>
  pub async fn set_status(state: &AppState, project_id: &str, node_ids: &[String], status: Option<NodeStatus>) -> Result<EditOutcome, ServiceError>
  pub async fn create_project(state: &AppState, name: &str) -> Result<Project, ServiceError> // one view "Main", put with base None
  pub struct EditOutcome { pub revision: i64, pub refs: BTreeMap<String, String>, pub node_ids: Vec<String> }
  ```
  `edit`: `get_project` → parse `Project` (`Corrupt` on failure) → `ops::apply` → `put_project(id, &name, &value, Some(revision))`; on `Conflict` retry from the read, max 3 attempts, then `Busy`. On success publish `ProjectEvent{source: Mcp, view_ids, node_ids}`.
- `AppState` gains `mcp_allowed_hosts: Vec<String>`. Config: `FLUIN_MCP_ALLOWED_HOSTS` comma-separated; default `["localhost", "127.0.0.1", "::1"]`; passed to `StreamableHttpServerConfig::with_allowed_hosts` **[RF 5]**. Config uses `legacy_session_mode(false)`, `json_response(true)`, `max_request_body_bytes` = 16 MB, `sse_keep_alive` default.
- Mount: `router.nest_service("/mcp", StreamableHttpService::new(move || Ok(FluinMcp::new(state.clone())), Arc::new(LocalSessionManager::default()), config))`, wrapped by the same bearer-token check as `/api` (extract a reusable `fn token_ok(&AppState, &HeaderMap) -> bool` from `api::require_token`). Must sit before the SPA fallback.
- Tools (`#[tool_router]`, params via `Parameters<T>` with `JsonSchema`):
  | name | params | result (text content, JSON unless noted) |
  |---|---|---|
  | `list_projects` | — | `[{id, name, revision, updatedAt, nodes, open, implemented}]` |
  | `create_project` | `{name}` | `{id, viewId, revision}` |
  | `get_spec` | `{projectId, view?, format?: "markdown"\|"json"}` | Markdown text (default) or the project JSON with `revision` |
  | `edit_spec` | `{projectId, operations: [Operation]}` | `{revision, refs, nodeIds}` |
  | `set_status` | `{projectId, nodeIds, status: "open"\|"implemented"\|null}` | `{revision}` |
  `ServiceError::Invalid`/`NotFound`/`Busy` → tool result with `is_error: true` and a readable message (not a protocol error), so the model can fix and retry.
- `get_info()`: server name `fluin`, version `CARGO_PKG_VERSION`, tools + prompts capabilities, `instructions` = the convention from spec §2, in English, ≤ 25 lines (projects = specs, views = modules, idea = requirement with acceptance criteria in notes, decision = yes/no condition, `open` = still to discuss, use `edit_spec` batches with `$refs`, build a review presentation at the end, never implement open nodes, mark `implemented` after implementing).
- Prompts (`#[prompt_router]`): `write_spec { topic?: String }` and `implement_spec { project_id: String, view: Option<String> }`; text bodies follow spec §3 ("Instruções e prompts do MCP").

- [ ] **Step 1: Failing tests** in `tests/mcp.rs` using raw JSON-RPC over the router with `oneshot` (POST `/mcp`, headers `content-type: application/json`, `accept: application/json, text/event-stream`, `host: localhost`; send `initialize`, then `tools/call`). Helper `mcp_call(app, method, params) -> Value`. Tests:
  - `lists_tools_and_prompts` (names exactly the five tools and two prompts)
  - `create_edit_and_read_spec` (create → `edit_spec` with a decision + yes/no children via refs → `get_spec` markdown contains `**Yes →**`)
  - `invalid_batch_is_a_tool_error_not_a_crash` (`isError: true`, message contains `operation 0`)
  - `concurrent_edits_are_all_kept` (3 `service::edit` calls via `tokio::join!` on the same project, each adding one node; all succeed, the project has 3 nodes, revision = start + 3)
  - `mcp_write_publishes_event_with_source_mcp_and_touched_ids`
  - `mcp_requires_token_when_configured`
  - `foreign_host_rejected_by_default_and_allowed_when_configured` **[RF 5]**
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS + backend checks; manual smoke: `cargo run`, then `claude mcp add --transport http fluin-dev http://127.0.0.1:3000/mcp` and `claude mcp list` shows it connected (ask the user to run it if needed). **Step 5: Checkpoint.**

### Task 8: Live updates and Follow in the front

**Files:**
- Create: `web/src/store/events.ts` (stream client), `web/src/store/follow.ts`
- Modify: `web/src/store/sync.ts` (start events after a successful sync; `pullProject(id)`), `web/src/components/TopToolbar.vue` (Follow toggle), `web/src/composables/useProjectsStore.ts`, `web/src/store/camera.ts` (`frameNodes`)
- Test: `web/src/store/events.test.ts`

**Interfaces:**
- Consumes: `/api/events` SSE format from Task 6; existing `request()`, `adoptRemote`, `reconcile`, `isDirty`-style check (`meta.hashes[id] !== projectHash(p)`), `ensureValidSelection`, `fitView`.
- Produces:
  - `events.ts`: `startEventStream(onEvent: (e: ProjectEvent) => void, onResync: () => void): () => void` — `fetch(API_BASE + '/events', {headers: auth})`, parse `text/event-stream` from `response.body` (split on blank lines, `event:`/`data:` fields), reconnect with backoff 1s→2s→…→30s max, reset after a successful connect **[RF 3]**. Stops when the returned function is called.
  - `follow.ts`: `followAgent = ref<boolean>` persisted in `localStorage['fluin:follow-agent']` (default `true`, try/catch); `applyFollow(e: ProjectEvent): void` — only when `followAgent`, `e.source === 'mcp'`, not `isPresenting`, `editingNodeId === null` **[RF 2]**: `selectProject(e.projectId)` if different, `selectView(e.viewIds[0])` if present, then `frameNodes(e.nodeIds)` (or `fitView`).
  - `camera.ts`: `frameNodes(nodeIds: string[], viewportW: number, viewportH: number): void` — animated target that fits the bounding box of those nodes in the active view (same padding/zoom clamp as `fitView`).
  - `sync.ts` handler: event for project with `revision` greater than known and no local change → `pullProject(id)` (GET + `adoptRemote`) then `applyFollow`; unknown project → pull (new project created by the agent); `revision: null` → same as a remote delete in `reconcile`; local change present → `syncNow()` (existing conflict rule). `resync` → `syncNow()`.
  - Toolbar: a toggle button "Follow" (aria-pressed) next to the sync pill, visible only when `syncStatus` is `synced`/`syncing`.

- [ ] **Step 1: Failing tests** (`events.test.ts`, extend `FakeServer` from `sync.test.ts` — move it to `web/src/store/testServer.ts` and import from both): FakeServer gains `/api/events` returning a `ReadableStream` the test can push into (`server.emit(event)`).
  - `parses project events split across chunks`
  - `an agent edit is pulled without a conflict copy`
  - `follow switches to the agent's project and view` (two projects, agent event for the other one, `activeProjectId`/`activeViewId` change)
  - `follow does nothing while a node is being edited` **[RF 2]**
  - `follow off only updates the data`
  - `events from another browser never move the view` (`source: 'api'`)
  - `reconnects after the stream ends` **[RF 3]** (end stream, advance fake timers 1s, a second `/api/events` request is made)
  - `a resync event runs a full sync`
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS + full front checks. **Step 5: Checkpoint.**

### Task 9: Docs and end-to-end check

**Files:**
- Modify: `README.md` (new section "Specs com agentes"; env var `FLUIN_MCP_ALLOWED_HOSTS`; API table rows `GET /api/projects/{id}/spec.md`, `GET /api/events`; `/mcp`)
- Scratchpad only: `e2e/agent.mjs` (not committed)

- [ ] **Step 1:** README section: convention (spec §2), `claude mcp add --transport http fluin http://127.0.0.1:3000/mcp` (and `--header "Authorization: Bearer $FLUIN_API_TOKEN"`), the five tools, the prompts `/mcp__fluin__write_spec` and `/mcp__fluin__implement_spec`, and this `CLAUDE.md` snippet for the implemented repo:
  ```md
  ## Spec
  The spec for this repo lives in Fluin, project `<project id>` (MCP server `fluin`).
  Before implementing, read it with `get_spec`. Don't implement nodes marked open; ask instead.
  After implementing, mark the nodes with `set_status` → implemented.
  ```
- [ ] **Step 2:** E2E (headless Chromium + backend on a scratch port + Vite with `--bypass-lock`): open the app, wait for "Synced"; via MCP JSON-RPC (`fetch` to `/mcp`) `create_project` + `edit_spec` with 4 nodes; assert within 3s the browser shows the new project active and those nodes in localStorage, status badge rendered (screenshot); toggle Follow off, edit again, assert active project unchanged; `GET spec.md` matches the map.
- [ ] **Step 3:** Run both full check suites one last time. **Step 4: Checkpoint**, report to the user.
