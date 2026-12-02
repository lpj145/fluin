//! Batch edits an agent applies to a project (`edit_spec`). A batch is atomic: it is applied to a
//! copy and either every operation succeeds or the project is left untouched.
//!
//! Any id field accepts a real id or a `$name` ref given to an object created earlier in the
//! same batch, so an agent can build a whole branch of the spec in one call.

use std::collections::BTreeMap;

use rmcp::schemars::{self, JsonSchema};
use serde::{Deserialize, Deserializer};
use serde_json::{Value, json};

use super::layout::{node_dimensions, place_child, place_root};
use super::model::{
    Branch, Edge, Frame, Node, NodeKind, NodeStatus, PortSide, Presentation, Project, View, new_id,
    now_iso,
};

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Operation {
    /// Create a view (a module of the spec).
    AddView {
        #[serde(rename = "ref", default)]
        r#ref: Option<String>,
        name: String,
    },
    RenameView {
        view: String,
        name: String,
    },
    /// Delete a view with its nodes. The last view cannot be deleted.
    DeleteView {
        view: String,
    },
    /// Create a node. With `parent` it is connected to it and placed automatically; `branch`
    /// ("yes"/"no") is required when the parent is a decision and not allowed otherwise.
    AddNode {
        #[serde(rename = "ref", default)]
        r#ref: Option<String>,
        view: String,
        kind: NodeKind,
        text: String,
        #[serde(default)]
        notes: Option<String>,
        #[serde(default)]
        status: Option<NodeStatus>,
        #[serde(default)]
        parent: Option<String>,
        #[serde(default)]
        branch: Option<Branch>,
    },
    /// Change a node. `status: null` clears the status (decided). Changing the text or notes of
    /// an implemented node clears its status unless `status` is given too.
    UpdateNode {
        node: String,
        #[serde(default)]
        text: Option<String>,
        #[serde(default)]
        notes: Option<String>,
        #[serde(default, deserialize_with = "present")]
        #[schemars(with = "Option<NodeStatus>")]
        status: Option<Option<NodeStatus>>,
        #[serde(default)]
        kind: Option<NodeKind>,
    },
    /// Delete a node with its edges and presentation frames.
    DeleteNode {
        node: String,
    },
    /// Connect two nodes of the same view.
    Connect {
        source: String,
        target: String,
        #[serde(default)]
        branch: Option<Branch>,
        #[serde(default)]
        bidirectional: Option<bool>,
    },
    Disconnect {
        edge: String,
    },
    /// Create a presentation, or replace the name and frames of `presentation`. Each frame is a
    /// node id (any view), or `{ "node", "ref"?, "linkTo"? }` where `linkTo` makes that frame
    /// dive into another presentation (`{ "presentation", "frame"? }`, first frame by default).
    /// When replacing, frames of nodes that stay keep their id and their dive.
    SetPresentation {
        #[serde(rename = "ref", default)]
        r#ref: Option<String>,
        #[serde(default)]
        presentation: Option<String>,
        name: String,
        frames: Vec<FrameSpec>,
    },
}

/// A presentation frame: a node id, or a node with a ref and/or a dive into another presentation.
#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(untagged)]
pub enum FrameSpec {
    Node(String),
    Detailed(FrameDetail),
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct FrameDetail {
    pub node: String,
    /// Name this frame (e.g. "$intro") so a later `linkTo` in the batch can target it.
    #[serde(rename = "ref", default)]
    pub r#ref: Option<String>,
    /// Omitted: keep the frame's current dive (when replacing). `null`: remove it.
    #[serde(rename = "linkTo", default, deserialize_with = "present")]
    #[schemars(with = "Option<LinkSpec>")]
    pub link_to: Option<Option<LinkSpec>>,
}

/// Dive target: a presentation and, optionally, one of its frames (defaults to the first).
#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct LinkSpec {
    pub presentation: String,
    #[serde(default)]
    pub frame: Option<String>,
}

/// Distinguishes `"status": null` (Some(None)) from a missing field (None).
pub(crate) fn present<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(d).map(Some)
}

/// What a successful batch did.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Applied {
    /// `$ref` → id created for it.
    pub refs: BTreeMap<String, String>,
    /// Views touched, most recent first.
    pub view_ids: Vec<String>,
    /// Nodes created or changed (deleted ones excluded), in order.
    pub node_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct OpError {
    pub index: usize,
    pub message: String,
}

impl std::fmt::Display for OpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

pub fn apply(project: &Project, ops: &[Operation]) -> Result<(Project, Applied), OpError> {
    let mut editor = Editor {
        project: project.clone(),
        applied: Applied::default(),
        now: now_iso(),
    };
    for (index, op) in ops.iter().enumerate() {
        editor.apply_one(op).map_err(|msg| OpError {
            index,
            message: format!("operation {index} ({}): {msg}", op.name()),
        })?;
    }
    Ok(editor.finish())
}

pub fn set_status(
    project: &Project,
    node_ids: &[String],
    status: Option<NodeStatus>,
) -> Result<(Project, Applied), OpError> {
    let mut editor = Editor {
        project: project.clone(),
        applied: Applied::default(),
        now: now_iso(),
    };
    for (index, id) in node_ids.iter().enumerate() {
        let (vi, ni) = editor.find_node(id).map_err(|message| OpError {
            index,
            message: format!("node {index}: {message}"),
        })?;
        editor.project.views[vi].nodes[ni].status = status;
        editor.touch_view(vi);
        editor.touch_node(id);
    }
    Ok(editor.finish())
}

impl Operation {
    fn name(&self) -> &'static str {
        match self {
            Operation::AddView { .. } => "add_view",
            Operation::RenameView { .. } => "rename_view",
            Operation::DeleteView { .. } => "delete_view",
            Operation::AddNode { .. } => "add_node",
            Operation::UpdateNode { .. } => "update_node",
            Operation::DeleteNode { .. } => "delete_node",
            Operation::Connect { .. } => "connect",
            Operation::Disconnect { .. } => "disconnect",
            Operation::SetPresentation { .. } => "set_presentation",
        }
    }
}

struct Editor {
    project: Project,
    applied: Applied,
    now: String,
}

type OpResult = Result<(), String>;

impl Editor {
    fn finish(mut self) -> (Project, Applied) {
        clear_dangling_links(&mut self.project);
        self.project.updated_at = self.now.clone();
        (self.project, self.applied)
    }

    fn resolve(&self, id: &str) -> Result<String, String> {
        if id.starts_with('$') {
            self.applied.refs.get(id).cloned().ok_or_else(|| {
                format!("unknown ref \"{id}\" (refs must be defined earlier in the same batch)")
            })
        } else {
            Ok(id.to_string())
        }
    }

    fn define_ref(&mut self, r: &Option<String>, id: &str) -> OpResult {
        if let Some(r) = r {
            if !r.starts_with('$') {
                return Err(format!("ref \"{r}\" must start with \"$\""));
            }
            if self.applied.refs.contains_key(r) {
                return Err(format!("ref \"{r}\" is already defined in this batch"));
            }
            self.applied.refs.insert(r.clone(), id.to_string());
        }
        Ok(())
    }

    /// `{ presentationId, frameId }` in the front end's format.
    /// `current` is the presentation being edited, which may not dive into itself.
    fn resolve_link(&self, link: &LinkSpec, current: Option<&str>) -> Result<Value, String> {
        let pid = self.resolve(&link.presentation)?;
        if current == Some(pid.as_str()) {
            return Err("linkTo: a presentation cannot dive into itself".into());
        }
        let pres = self
            .project
            .presentations
            .iter()
            .find(|p| p.id == pid)
            .ok_or_else(|| {
                format!("linkTo: presentation \"{pid}\" not found (create it earlier in the batch)")
            })?;
        let frame_id =
            match &link.frame {
                Some(f) => {
                    let fid = self.resolve(f)?;
                    if !pres.frames.iter().any(|x| x.id == fid) {
                        return Err(format!(
                            "linkTo: frame \"{fid}\" is not in presentation \"{}\"",
                            pres.name
                        ));
                    }
                    fid
                }
                None => pres.frames.first().map(|f| f.id.clone()).ok_or_else(|| {
                    format!("linkTo: presentation \"{}\" has no frames", pres.name)
                })?,
            };
        Ok(json!({ "presentationId": pid, "frameId": frame_id }))
    }

    fn find_view(&self, id: &str) -> Result<usize, String> {
        let id = self.resolve(id)?;
        self.project
            .views
            .iter()
            .position(|v| v.id == id)
            .ok_or_else(|| format!("view \"{id}\" not found"))
    }

    fn find_node(&self, id: &str) -> Result<(usize, usize), String> {
        let id = self.resolve(id)?;
        for (vi, view) in self.project.views.iter().enumerate() {
            if let Some(ni) = view.nodes.iter().position(|n| n.id == id) {
                return Ok((vi, ni));
            }
        }
        Err(format!("node \"{id}\" not found"))
    }

    fn touch_view(&mut self, vi: usize) {
        let view = &mut self.project.views[vi];
        view.updated_at = self.now.clone();
        let id = view.id.clone();
        self.applied.view_ids.retain(|v| *v != id);
        self.applied.view_ids.insert(0, id);
    }

    fn touch_node(&mut self, id: &str) {
        if !self.applied.node_ids.iter().any(|n| n == id) {
            self.applied.node_ids.push(id.to_string());
        }
    }

    /// Checks the branch rule for a new edge leaving `source` (view `vi`, node `ni`).
    fn check_branch(&self, vi: usize, ni: usize, branch: Option<Branch>) -> OpResult {
        let view = &self.project.views[vi];
        let source = &view.nodes[ni];
        match (source.kind, branch) {
            (NodeKind::Decision, None) => Err(format!(
                "\"{}\" is a decision; give branch \"yes\" or \"no\"",
                source.text
            )),
            (NodeKind::Decision, Some(b)) => {
                if view
                    .edges
                    .iter()
                    .any(|e| e.source == source.id && e.branch == Some(b))
                {
                    Err(format!(
                        "decision \"{}\" already has a \"{}\" branch",
                        source.text,
                        branch_name(b)
                    ))
                } else {
                    Ok(())
                }
            }
            (NodeKind::Idea, Some(_)) => Err(format!(
                "\"{}\" is an idea; branch is only allowed from decisions",
                source.text
            )),
            (NodeKind::Idea, None) => Ok(()),
        }
    }

    fn apply_one(&mut self, op: &Operation) -> OpResult {
        match op {
            Operation::AddView { r#ref, name } => {
                let id = new_id("view");
                self.define_ref(r#ref, &id)?;
                self.project.views.push(View {
                    id: id.clone(),
                    name: name.clone(),
                    created_at: self.now.clone(),
                    updated_at: self.now.clone(),
                    nodes: vec![],
                    edges: vec![],
                    extra: Default::default(),
                });
                let vi = self.project.views.len() - 1;
                self.touch_view(vi);
            }
            Operation::RenameView { view, name } => {
                let vi = self.find_view(view)?;
                self.project.views[vi].name = name.clone();
                self.touch_view(vi);
            }
            Operation::DeleteView { view } => {
                let vi = self.find_view(view)?;
                if self.project.views.len() == 1 {
                    return Err("the last view of a project cannot be deleted".into());
                }
                let removed = self.project.views.remove(vi);
                let node_ids: Vec<String> = removed.nodes.iter().map(|n| n.id.clone()).collect();
                self.applied.view_ids.retain(|v| *v != removed.id);
                self.applied.node_ids.retain(|n| !node_ids.contains(n));
                for pres in &mut self.project.presentations {
                    pres.frames.retain(|f| f.view_id != removed.id);
                }
                // A dangling open view would leave the editor on nothing.
                if self.project.active_view_id.as_deref() == Some(removed.id.as_str()) {
                    self.project.active_view_id = self.project.views.first().map(|v| v.id.clone());
                }
            }
            Operation::AddNode {
                r#ref,
                view,
                kind,
                text,
                notes,
                status,
                parent,
                branch,
            } => {
                let vi = self.find_view(view)?;
                let parent_pos = match parent {
                    Some(p) => {
                        let (pvi, pni) = self.find_node(p)?;
                        if pvi != vi {
                            return Err(format!(
                                "parent \"{p}\" is in another view; parent and child must be in the same view"
                            ));
                        }
                        self.check_branch(vi, pni, *branch)?;
                        Some(pni)
                    }
                    None if branch.is_some() => {
                        return Err("branch needs a parent".into());
                    }
                    None => None,
                };
                let id = new_id("node");
                self.define_ref(r#ref, &id)?;
                let (width, height) = node_dimensions(*kind, text);
                let view_ref = &self.project.views[vi];
                let (x, y, edge) = match parent_pos {
                    Some(pni) => {
                        let parent_node = &view_ref.nodes[pni];
                        let (x, y, sp, tp) =
                            place_child(view_ref, parent_node, *branch, (width, height));
                        let edge = Edge {
                            id: new_id("edge"),
                            source: parent_node.id.clone(),
                            target: id.clone(),
                            source_port: Some(sp),
                            target_port: Some(tp),
                            bidirectional: None,
                            branch: *branch,
                            extra: Default::default(),
                        };
                        (x, y, Some(edge))
                    }
                    None => {
                        let (x, y) = place_root(view_ref);
                        (x, y, None)
                    }
                };
                let view_mut = &mut self.project.views[vi];
                view_mut.nodes.push(Node {
                    id: id.clone(),
                    kind: *kind,
                    text: text.clone(),
                    notes: Some(notes.clone().unwrap_or_default()),
                    x,
                    y,
                    width,
                    height,
                    status: *status,
                    extra: Default::default(),
                });
                view_mut.edges.extend(edge);
                self.touch_view(vi);
                self.touch_node(&id);
            }
            Operation::UpdateNode {
                node,
                text,
                notes,
                status,
                kind,
            } => {
                let (vi, ni) = self.find_node(node)?;
                let view = &mut self.project.views[vi];
                let n = &mut view.nodes[ni];
                let mut content_changed = false;
                if let Some(t) = text
                    && *t != n.text
                {
                    n.text = t.clone();
                    content_changed = true;
                }
                if let Some(t) = notes
                    && Some(t) != n.notes.as_ref()
                {
                    n.notes = Some(t.clone());
                    content_changed = true;
                }
                let old_kind = n.kind;
                if let Some(k) = kind {
                    n.kind = *k;
                }
                match status {
                    Some(s) => n.status = *s,
                    None if content_changed && n.status == Some(NodeStatus::Implemented) => {
                        n.status = None
                    }
                    None => {}
                }
                let (w, h) = node_dimensions(n.kind, &n.text);
                n.width = w;
                n.height = h;
                let id = n.id.clone();
                let new_kind = n.kind;
                if new_kind != old_kind {
                    retag_branches(view, &id, new_kind);
                }
                self.touch_view(vi);
                self.touch_node(&id);
            }
            Operation::DeleteNode { node } => {
                let (vi, ni) = self.find_node(node)?;
                let view = &mut self.project.views[vi];
                let removed = view.nodes.remove(ni);
                view.edges
                    .retain(|e| e.source != removed.id && e.target != removed.id);
                for pres in &mut self.project.presentations {
                    pres.frames.retain(|f| f.node_id != removed.id);
                }
                self.applied.node_ids.retain(|n| *n != removed.id);
                self.touch_view(vi);
            }
            Operation::Connect {
                source,
                target,
                branch,
                bidirectional,
            } => {
                let (svi, sni) = self.find_node(source)?;
                let (tvi, tni) = self.find_node(target)?;
                if svi != tvi {
                    return Err("source and target must be in the same view".into());
                }
                let view = &self.project.views[svi];
                let source_id = view.nodes[sni].id.clone();
                let target_id = view.nodes[tni].id.clone();
                if source_id == target_id {
                    return Err("a node cannot be connected to itself".into());
                }
                if view
                    .edges
                    .iter()
                    .any(|e| e.source == source_id && e.target == target_id)
                {
                    return Err("these nodes are already connected".into());
                }
                self.check_branch(svi, sni, *branch)?;
                // Decision branches use the editor's ports (yes → right, no → bottom); plain edges
                // leave ports unset so the editor picks the best sides from the positions.
                let (sp, tp) = match branch {
                    Some(Branch::Yes) => (Some(PortSide::Right), Some(PortSide::Left)),
                    Some(Branch::No) => (Some(PortSide::Bottom), Some(PortSide::Top)),
                    None => (None, None),
                };
                self.project.views[svi].edges.push(Edge {
                    id: new_id("edge"),
                    source: source_id,
                    target: target_id,
                    source_port: sp,
                    target_port: tp,
                    bidirectional: bidirectional.filter(|b| *b),
                    branch: *branch,
                    extra: Default::default(),
                });
                self.touch_view(svi);
            }
            Operation::Disconnect { edge } => {
                let found = self.project.views.iter().enumerate().find_map(|(vi, v)| {
                    v.edges
                        .iter()
                        .position(|e| e.id == *edge)
                        .map(|ei| (vi, ei))
                });
                let (vi, ei) = found.ok_or_else(|| format!("edge \"{edge}\" not found"))?;
                self.project.views[vi].edges.remove(ei);
                self.touch_view(vi);
            }
            Operation::SetPresentation {
                r#ref,
                presentation,
                name,
                frames,
            } => {
                let existing = match presentation {
                    Some(pid) => {
                        let pid = self.resolve(pid)?;
                        Some(
                            self.project
                                .presentations
                                .iter()
                                .position(|p| p.id == pid)
                                .ok_or_else(|| format!("presentation \"{pid}\" not found"))?,
                        )
                    }
                    None => None,
                };
                // Frames of nodes that stay keep their id (links into them survive) and their dive.
                let current = existing.map(|pi| self.project.presentations[pi].id.clone());
                let current = current.as_deref();
                let mut reusable: Vec<Frame> = existing
                    .map(|pi| self.project.presentations[pi].frames.clone())
                    .unwrap_or_default();

                let mut new_frames = Vec::with_capacity(frames.len());
                for spec in frames {
                    let (node, frame_ref, link) = match spec {
                        FrameSpec::Node(n) => (n, None, None),
                        FrameSpec::Detailed(d) => (
                            &d.node,
                            d.r#ref.as_ref(),
                            d.link_to.as_ref().map(Option::as_ref),
                        ),
                    };
                    let (vi, ni) = self.find_node(node)?;
                    let view_id = self.project.views[vi].id.clone();
                    let node_id = self.project.views[vi].nodes[ni].id.clone();
                    let mut frame = match reusable
                        .iter()
                        .position(|f| f.node_id == node_id && f.view_id == view_id)
                    {
                        Some(i) => reusable.remove(i),
                        None => Frame {
                            id: new_id("frame"),
                            view_id,
                            node_id,
                            link_to: None,
                            extra: Default::default(),
                        },
                    };
                    match link {
                        Some(Some(link)) => frame.link_to = Some(self.resolve_link(link, current)?),
                        Some(None) => frame.link_to = None,
                        None => {}
                    }
                    if let Some(r) = frame_ref {
                        self.define_ref(&Some(r.clone()), &frame.id)?;
                    }
                    new_frames.push(frame);
                }
                match existing {
                    Some(pi) => {
                        let pres = &mut self.project.presentations[pi];
                        pres.name = name.clone();
                        pres.frames = new_frames;
                        pres.updated_at = self.now.clone();
                        let id = pres.id.clone();
                        self.define_ref(r#ref, &id)?;
                    }
                    None => {
                        let id = new_id("pres");
                        self.define_ref(r#ref, &id)?;
                        self.project.presentations.push(Presentation {
                            id,
                            name: name.clone(),
                            created_at: self.now.clone(),
                            updated_at: self.now.clone(),
                            frames: new_frames,
                            extra: Default::default(),
                        });
                    }
                }
            }
        }
        Ok(())
    }
}

/// Clears dives whose target frame no longer exists (the editor's `cleanupDanglingFrameLinks`).
fn clear_dangling_links(project: &mut Project) {
    let frame_ids: std::collections::HashSet<String> = project
        .presentations
        .iter()
        .flat_map(|p| p.frames.iter().map(|f| f.id.clone()))
        .collect();
    for frame in project
        .presentations
        .iter_mut()
        .flat_map(|p| p.frames.iter_mut())
    {
        let target = frame
            .link_to
            .as_ref()
            .and_then(|l| l.get("frameId"))
            .and_then(Value::as_str);
        if frame.link_to.is_some() && !target.is_some_and(|t| frame_ids.contains(t)) {
            frame.link_to = None;
        }
    }
}

/// Mirrors `toggleNodeKind` in the editor: outgoing edges get branches when a node becomes a
/// decision and lose them when it becomes an idea.
fn retag_branches(view: &mut View, node_id: &str, kind: NodeKind) {
    let mut assigned_yes = false;
    for edge in view.edges.iter_mut().filter(|e| e.source == node_id) {
        edge.branch = match kind {
            NodeKind::Idea => None,
            NodeKind::Decision => match edge.source_port {
                Some(PortSide::Right) => {
                    assigned_yes = true;
                    Some(Branch::Yes)
                }
                Some(PortSide::Bottom) | Some(PortSide::Left) => Some(Branch::No),
                _ => {
                    let b = if assigned_yes {
                        Branch::No
                    } else {
                        Branch::Yes
                    };
                    assigned_yes = true;
                    Some(b)
                }
            },
        };
    }
}

fn branch_name(b: Branch) -> &'static str {
    match b {
        Branch::Yes => "yes",
        Branch::No => "no",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project() -> Project {
        serde_json::from_value(json!({
            "id": "p1", "name": "Spec", "createdAt": "", "updatedAt": "", "activeViewId": "v1",
            "views": [
                { "id": "v1", "name": "Main", "nodes": [], "edges": [] },
                { "id": "v2", "name": "Other", "nodes": [], "edges": [] }
            ],
            "presentations": []
        }))
        .unwrap()
    }

    fn ops(v: Value) -> Vec<Operation> {
        serde_json::from_value(v).unwrap()
    }

    fn run(p: &Project, v: Value) -> Result<(Project, Applied), OpError> {
        apply(p, &ops(v))
    }

    fn node<'a>(p: &'a Project, id: &str) -> &'a crate::spec::model::Node {
        p.views
            .iter()
            .flat_map(|v| &v.nodes)
            .find(|n| n.id == id)
            .unwrap()
    }

    #[test]
    fn builds_a_tree_with_refs_in_one_batch() {
        let (p, applied) = run(
            &project(),
            json!([
                { "op": "add_node", "ref": "$member", "view": "v1", "kind": "decision", "text": "Is a member?" },
                { "op": "add_node", "ref": "$yes", "view": "v1", "kind": "idea", "text": "Show dashboard",
                  "parent": "$member", "branch": "yes", "notes": "Within 1s" },
                { "op": "add_node", "ref": "$no", "view": "v1", "kind": "idea", "text": "Show signup",
                  "parent": "$member", "branch": "no", "status": "open" }
            ]),
        )
        .unwrap();
        let view = &p.views[0];
        assert_eq!(view.nodes.len(), 3);
        assert_eq!(view.edges.len(), 2);
        let member = &applied.refs["$member"];
        let yes = &applied.refs["$yes"];
        let no = &applied.refs["$no"];
        let yes_edge = view.edges.iter().find(|e| &e.target == yes).unwrap();
        assert_eq!(&yes_edge.source, member);
        assert_eq!(yes_edge.branch, Some(Branch::Yes));
        assert_eq!(yes_edge.source_port, Some(PortSide::Right));
        let no_edge = view.edges.iter().find(|e| &e.target == no).unwrap();
        assert_eq!(no_edge.branch, Some(Branch::No));
        assert_eq!(no_edge.source_port, Some(PortSide::Bottom));
        assert!(node(&p, yes).x > node(&p, member).x);
        assert!(node(&p, no).y > node(&p, member).y);
        assert_eq!(node(&p, yes).notes.as_deref(), Some("Within 1s"));
        assert_eq!(node(&p, no).status, Some(NodeStatus::Open));
        assert_eq!(applied.view_ids, vec!["v1".to_string()]);
        assert_eq!(
            applied.node_ids,
            vec![member.clone(), yes.clone(), no.clone()]
        );
        assert!(node(&p, member).width >= 168.0);
    }

    #[test]
    fn batch_is_all_or_nothing() {
        let original = project();
        let err = run(
            &original,
            json!([
                { "op": "add_node", "view": "v1", "kind": "idea", "text": "A" },
                { "op": "add_node", "view": "v1", "kind": "idea", "text": "B" },
                { "op": "add_node", "view": "missing", "kind": "idea", "text": "C" }
            ]),
        )
        .unwrap_err();
        assert_eq!(err.index, 2);
        assert!(
            err.message.contains("operation 2 (add_node)"),
            "{}",
            err.message
        );
        assert!(original.views[0].nodes.is_empty());
    }

    #[test]
    fn decision_children_need_a_free_branch() {
        let base = run(
            &project(),
            json!([{ "op": "add_node", "ref": "$d", "view": "v1", "kind": "decision", "text": "D?" }]),
        )
        .unwrap();
        let d = base.1.refs["$d"].clone();
        let missing = run(
            &base.0,
            json!([{ "op": "add_node", "view": "v1", "kind": "idea", "text": "X", "parent": d }]),
        )
        .unwrap_err();
        assert!(missing.message.contains("branch"), "{}", missing.message);

        let taken = run(
            &base.0,
            json!([
                { "op": "add_node", "view": "v1", "kind": "idea", "text": "X", "parent": d, "branch": "yes" },
                { "op": "add_node", "view": "v1", "kind": "idea", "text": "Y", "parent": d, "branch": "yes" }
            ]),
        )
        .unwrap_err();
        assert_eq!(taken.index, 1);
        assert!(taken.message.contains("yes"), "{}", taken.message);
    }

    #[test]
    fn idea_children_reject_branch() {
        let err = run(
            &project(),
            json!([
                { "op": "add_node", "ref": "$i", "view": "v1", "kind": "idea", "text": "I" },
                { "op": "add_node", "view": "v1", "kind": "idea", "text": "X", "parent": "$i", "branch": "no" }
            ]),
        )
        .unwrap_err();
        assert_eq!(err.index, 1);
        assert!(err.message.contains("branch"), "{}", err.message);
    }

    #[test]
    fn cross_view_connect_is_rejected() {
        let err = run(
            &project(),
            json!([
                { "op": "add_node", "ref": "$a", "view": "v1", "kind": "idea", "text": "A" },
                { "op": "add_node", "ref": "$b", "view": "v2", "kind": "idea", "text": "B" },
                { "op": "connect", "source": "$a", "target": "$b" }
            ]),
        )
        .unwrap_err();
        assert_eq!(err.index, 2);
        assert!(err.message.contains("same view"), "{}", err.message);

        let parent_err = run(
            &project(),
            json!([
                { "op": "add_node", "ref": "$a", "view": "v1", "kind": "idea", "text": "A" },
                { "op": "add_node", "view": "v2", "kind": "idea", "text": "B", "parent": "$a" }
            ]),
        )
        .unwrap_err();
        assert!(
            parent_err.message.contains("same view"),
            "{}",
            parent_err.message
        );
    }

    #[test]
    fn delete_node_cascades_edges_and_frames() {
        let (p, a) = run(
            &project(),
            json!([
                { "op": "add_node", "ref": "$a", "view": "v1", "kind": "idea", "text": "A" },
                { "op": "add_node", "ref": "$b", "view": "v1", "kind": "idea", "text": "B", "parent": "$a" },
                { "op": "set_presentation", "name": "Review", "frames": ["$a", "$b"] }
            ]),
        )
        .unwrap();
        let b = a.refs["$b"].clone();
        let (p, applied) = run(&p, json!([{ "op": "delete_node", "node": b }])).unwrap();
        assert_eq!(p.views[0].nodes.len(), 1);
        assert!(p.views[0].edges.is_empty());
        assert_eq!(p.presentations[0].frames.len(), 1);
        assert!(applied.node_ids.is_empty());
    }

    #[test]
    fn last_view_cannot_be_deleted() {
        let (p, _) = run(&project(), json!([{ "op": "delete_view", "view": "v2" }])).unwrap();
        assert_eq!(p.views.len(), 1);
        let err = run(&p, json!([{ "op": "delete_view", "view": "v1" }])).unwrap_err();
        assert!(err.message.contains("last view"), "{}", err.message);
    }

    #[test]
    fn editing_implemented_node_clears_status() {
        let (p, a) = run(
            &project(),
            json!([{ "op": "add_node", "ref": "$a", "view": "v1", "kind": "idea", "text": "A" }]),
        )
        .unwrap();
        let id = a.refs["$a"].clone();
        let (p, _) =
            set_status(&p, std::slice::from_ref(&id), Some(NodeStatus::Implemented)).unwrap();
        assert_eq!(node(&p, &id).status, Some(NodeStatus::Implemented));
        let (p2, _) = run(
            &p,
            json!([{ "op": "update_node", "node": id, "text": "A, changed" }]),
        )
        .unwrap();
        assert_eq!(node(&p2, &id).status, None);
        let (p3, _) = run(
            &p,
            json!([{ "op": "update_node", "node": id, "notes": "more" }]),
        )
        .unwrap();
        assert_eq!(node(&p3, &id).status, None);
    }

    #[test]
    fn explicit_status_in_same_update_wins() {
        let (p, a) = run(
            &project(),
            json!([{ "op": "add_node", "ref": "$a", "view": "v1", "kind": "idea", "text": "A", "status": "implemented" }]),
        )
        .unwrap();
        let id = a.refs["$a"].clone();
        let (p2, _) = run(
            &p,
            json!([{ "op": "update_node", "node": id, "text": "B", "status": "implemented" }]),
        )
        .unwrap();
        assert_eq!(node(&p2, &id).status, Some(NodeStatus::Implemented));
        let (p3, _) = run(
            &p,
            json!([{ "op": "update_node", "node": id, "status": null }]),
        )
        .unwrap();
        assert_eq!(node(&p3, &id).status, None);
        let (p4, _) = run(
            &p,
            json!([{ "op": "update_node", "node": id, "kind": "decision" }]),
        )
        .unwrap();
        assert_eq!(node(&p4, &id).status, Some(NodeStatus::Implemented));
    }

    #[test]
    fn set_presentation_creates_then_replaces() {
        let (p, a) = run(
            &project(),
            json!([
                { "op": "add_node", "ref": "$a", "view": "v1", "kind": "idea", "text": "A" },
                { "op": "add_node", "ref": "$b", "view": "v2", "kind": "idea", "text": "B" },
                { "op": "set_presentation", "ref": "$review", "name": "Review", "frames": ["$a", "$b"] }
            ]),
        )
        .unwrap();
        let pres = a.refs["$review"].clone();
        assert_eq!(p.presentations.len(), 1);
        assert_eq!(p.presentations[0].frames[1].view_id, "v2");
        let b = a.refs["$b"].clone();
        let (p, _) = run(
            &p,
            json!([{ "op": "set_presentation", "presentation": pres, "name": "Final", "frames": [b] }]),
        )
        .unwrap();
        assert_eq!(p.presentations.len(), 1);
        assert_eq!(p.presentations[0].name, "Final");
        assert_eq!(p.presentations[0].frames.len(), 1);
    }

    #[test]
    fn unknown_ref_is_an_error() {
        let err = run(
            &project(),
            json!([{ "op": "add_node", "view": "v1", "kind": "idea", "text": "A", "parent": "$nope" }]),
        )
        .unwrap_err();
        assert!(err.message.contains("$nope"), "{}", err.message);
    }

    #[test]
    fn active_view_is_never_changed() {
        let (p, _) = run(
            &project(),
            json!([
                { "op": "add_view", "ref": "$v", "name": "New" },
                { "op": "add_node", "view": "$v", "kind": "idea", "text": "A" }
            ]),
        )
        .unwrap();
        assert_eq!(p.active_view_id.as_deref(), Some("v1"));
        assert_eq!(p.views.len(), 3);
    }

    #[test]
    fn random_agent_trees_never_overlap() {
        // Deterministic LCG so failures reproduce.
        let mut seed: u64 = 0x5eed;
        let mut next = |n: u64| {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (seed >> 33) % n
        };
        for tree in 0..300 {
            let mut ops_json = vec![
                json!({ "op": "add_node", "ref": "$0", "view": "v1", "kind": "decision", "text": "Root?" }),
            ];
            let mut kinds = vec!["decision"];
            let mut used: Vec<Vec<&str>> = vec![vec![]];
            for i in 1..13 {
                let parent = next(i as u64) as usize;
                let kind = if next(3) == 0 { "decision" } else { "idea" };
                let text = "x".repeat(10 + next(80) as usize);
                let mut op = json!({ "op": "add_node", "ref": format!("${i}"), "view": "v1",
                                     "kind": kind, "text": text, "parent": format!("${parent}") });
                if kinds[parent] == "decision" {
                    let free: Vec<&str> = ["yes", "no"]
                        .into_iter()
                        .filter(|b| !used[parent].contains(b))
                        .collect();
                    if free.is_empty() {
                        op.as_object_mut().unwrap().remove("parent");
                    } else {
                        let b = free[next(free.len() as u64) as usize];
                        used[parent].push(b);
                        op["branch"] = json!(b);
                    }
                }
                ops_json.push(op);
                kinds.push(kind);
                used.push(vec![]);
            }
            let (p, _) = run(&project(), Value::Array(ops_json)).unwrap();
            let nodes = &p.views[0].nodes;
            for (i, a) in nodes.iter().enumerate() {
                for b in &nodes[i + 1..] {
                    let overlap = (a.x - b.x).abs() < (a.width + b.width) / 2.0
                        && (a.y - b.y).abs() < (a.height + b.height) / 2.0;
                    assert!(
                        !overlap,
                        "tree {tree}: {} at ({}, {}) overlaps {} at ({}, {})",
                        a.id, a.x, a.y, b.id, b.x, b.y
                    );
                }
            }
        }
    }

    /// Main deck [a, b] whose frame on b dives into the sub deck [c]; a third deck links to b's frame.
    fn linked_decks() -> (Project, Applied) {
        run(
            &project(),
            json!([
                { "op": "add_node", "ref": "$a", "view": "v1", "kind": "idea", "text": "A" },
                { "op": "add_node", "ref": "$b", "view": "v1", "kind": "idea", "text": "B" },
                { "op": "add_node", "ref": "$c", "view": "v2", "kind": "idea", "text": "C" },
                { "op": "set_presentation", "ref": "$sub", "name": "Detail", "frames": [{ "node": "$c", "ref": "$fc" }] },
                { "op": "set_presentation", "ref": "$main", "name": "Main", "frames": [
                    "$a", { "node": "$b", "ref": "$fb", "linkTo": { "presentation": "$sub" } } ] },
                { "op": "set_presentation", "ref": "$other", "name": "Other", "frames": [
                    { "node": "$a", "linkTo": { "presentation": "$main", "frame": "$fb" } } ] }
            ]),
        )
        .unwrap()
    }

    fn link(p: &Project, pres: &str, index: usize) -> Option<Value> {
        p.presentations
            .iter()
            .find(|x| x.id == pres)
            .unwrap()
            .frames[index]
            .link_to
            .clone()
    }

    #[test]
    fn set_presentation_accepts_links_to_other_presentations() {
        let (p, a) = linked_decks();
        assert_eq!(
            link(&p, &a.refs["$main"], 1),
            Some(json!({ "presentationId": a.refs["$sub"], "frameId": a.refs["$fc"] }))
        );
        assert_eq!(
            link(&p, &a.refs["$other"], 0),
            Some(json!({ "presentationId": a.refs["$main"], "frameId": a.refs["$fb"] }))
        );
        let err = run(
            &p,
            json!([{ "op": "set_presentation", "name": "X", "frames": [
                { "node": a.refs["$a"], "linkTo": { "presentation": "nope" } } ] }]),
        )
        .unwrap_err();
        assert!(err.message.contains("nope"), "{}", err.message);
    }

    #[test]
    fn delete_node_clears_links_to_its_frames() {
        let (p, a) = linked_decks();
        let (p, _) = run(&p, json!([{ "op": "delete_node", "node": a.refs["$b"] }])).unwrap();
        assert_eq!(link(&p, &a.refs["$other"], 0), None);
    }

    #[test]
    fn delete_view_clears_links_to_its_frames() {
        let (p, a) = linked_decks();
        let (p, _) = run(&p, json!([{ "op": "delete_view", "view": "v2" }])).unwrap();
        assert_eq!(link(&p, &a.refs["$main"], 1), None);
    }

    #[test]
    fn replacing_a_presentation_keeps_frames_of_kept_nodes() {
        let (p, a) = linked_decks();
        let main = a.refs["$main"].clone();
        // Keep b (its frame id, so the link from "Other" survives, and its own dive), drop a.
        let (p, _) = run(
            &p,
            json!([{ "op": "set_presentation", "presentation": main, "name": "Main v2", "frames": [a.refs["$b"]] }]),
        )
        .unwrap();
        let frames = &p
            .presentations
            .iter()
            .find(|x| x.id == main)
            .unwrap()
            .frames;
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0].id, a.refs["$fb"]);
        assert!(link(&p, &main, 0).is_some(), "the dive into Detail is kept");
        assert!(
            link(&p, &a.refs["$other"], 0).is_some(),
            "links into the kept frame survive"
        );

        // Dropping b too clears the link that pointed at its frame.
        let (p, _) = run(
            &p,
            json!([{ "op": "set_presentation", "presentation": main, "name": "Main v3", "frames": [a.refs["$a"]] }]),
        )
        .unwrap();
        assert_eq!(link(&p, &a.refs["$other"], 0), None);
    }

    #[test]
    fn link_to_null_removes_a_dive_and_omitting_it_keeps_it() {
        let (p, a) = linked_decks();
        let main = a.refs["$main"].clone();
        let b = a.refs["$b"].clone();
        let (kept, _) = run(
            &p,
            json!([{ "op": "set_presentation", "presentation": main, "name": "Main", "frames": [{ "node": b }] }]),
        )
        .unwrap();
        assert!(link(&kept, &main, 0).is_some());
        let (cleared, _) = run(
            &p,
            json!([{ "op": "set_presentation", "presentation": main, "name": "Main", "frames": [{ "node": b, "linkTo": null }] }]),
        )
        .unwrap();
        assert_eq!(link(&cleared, &main, 0), None);
        let frames = &cleared
            .presentations
            .iter()
            .find(|x| x.id == main)
            .unwrap()
            .frames;
        assert_eq!(frames[0].id, a.refs["$fb"], "the frame itself is kept");
    }

    #[test]
    fn a_presentation_cannot_dive_into_itself() {
        let (p, a) = linked_decks();
        let main = a.refs["$main"].clone();
        let err = run(
            &p,
            json!([{ "op": "set_presentation", "presentation": main, "name": "Main", "frames": [
                { "node": a.refs["$a"], "linkTo": { "presentation": main } } ] }]),
        )
        .unwrap_err();
        assert!(err.message.contains("itself"), "{}", err.message);
    }

    #[test]
    fn connect_without_branch_leaves_ports_to_the_editor() {
        let (p, _) = run(
            &project(),
            json!([
                { "op": "add_node", "ref": "$a", "view": "v1", "kind": "idea", "text": "A" },
                { "op": "add_node", "ref": "$b", "view": "v1", "kind": "idea", "text": "B", "parent": "$a" },
                { "op": "connect", "source": "$b", "target": "$a" }
            ]),
        )
        .unwrap();
        let back = p.views[0]
            .edges
            .iter()
            .find(|e| e.target != e.source && e.branch.is_none() && e.source_port.is_none());
        assert!(back.is_some(), "{:?}", p.views[0].edges);
        let back = back.unwrap();
        assert_eq!(back.target_port, None);
    }

    #[test]
    fn connect_and_disconnect() {
        let (p, a) = run(
            &project(),
            json!([
                { "op": "add_node", "ref": "$a", "view": "v1", "kind": "idea", "text": "A" },
                { "op": "add_node", "ref": "$b", "view": "v1", "kind": "idea", "text": "B" },
                { "op": "connect", "source": "$a", "target": "$b", "bidirectional": true }
            ]),
        )
        .unwrap();
        let edge = &p.views[0].edges[0];
        assert_eq!(edge.bidirectional, Some(true));
        assert_eq!(edge.source, a.refs["$a"]);
        let dup = run(
            &p,
            json!([{ "op": "connect", "source": a.refs["$a"], "target": a.refs["$b"] }]),
        )
        .unwrap_err();
        assert!(dup.message.contains("already"), "{}", dup.message);
        let (p, _) = run(&p, json!([{ "op": "disconnect", "edge": edge.id }])).unwrap();
        assert!(p.views[0].edges.is_empty());
    }
}
