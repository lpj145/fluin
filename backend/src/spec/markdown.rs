//! Markdown rendering of a spec, for agents that implement it. The map stays the source of
//! truth; this is generated on demand and never parsed back.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::fmt::Write;

use super::model::{Branch, Node, NodeKind, NodeStatus, Project, View};

/// Renders the whole project, or only `view` (a view id). Errors on an unknown view.
///
/// Per view, the graph is walked depth-first from its roots (nodes without incoming edges),
/// decisions list their `Yes →` branch before `No →`, and a node reached a second time is
/// printed as a `↪ back to` reference instead of being repeated.
pub fn render(project: &Project, view: Option<&str>) -> Result<String, String> {
    let views = scoped_views(project, view)?;
    let mut out = String::new();
    let _ = writeln!(out, "# {}\n", one_line(&project.name));

    let (nodes, open, implemented) = count(views.iter().copied());
    let _ = writeln!(
        out,
        "Nodes: {nodes} · Open: {open} · Implemented: {implemented}\n"
    );
    let open_list = open_nodes(project, view);
    if !open_list.is_empty() {
        out.push_str("**Open (blocks implementing this scope):**\n");
        for (view_name, id, text) in &open_list {
            let _ = writeln!(
                out,
                "- {} — view \"{}\" `id:{id}`",
                one_line(text),
                view_name
            );
        }
        out.push('\n');
    }

    for v in &views {
        render_view(&mut out, v);
    }

    let view_ids: HashSet<&str> = views.iter().map(|v| v.id.as_str()).collect();
    let texts: HashMap<(&str, &str), &str> = views
        .iter()
        .flat_map(|v| {
            v.nodes
                .iter()
                .map(move |n| ((v.id.as_str(), n.id.as_str()), n.text.as_str()))
        })
        .collect();
    let mut lines = Vec::new();
    for pres in &project.presentations {
        let frames: Vec<String> = pres
            .frames
            .iter()
            .filter(|f| view_ids.contains(f.view_id.as_str()))
            .filter_map(|f| texts.get(&(f.view_id.as_str(), f.node_id.as_str())))
            .map(|t| one_line(t))
            .collect();
        if !frames.is_empty() {
            lines.push(format!(
                "**{}**: {}",
                one_line(&pres.name),
                frames.join(" → ")
            ));
        }
    }
    if !lines.is_empty() {
        out.push_str("## Presentations\n\n");
        for (i, line) in lines.iter().enumerate() {
            let _ = writeln!(out, "{}. {line}", i + 1);
        }
    }
    Ok(out.trim_end().to_string() + "\n")
}

/// Open nodes in scope as `(view name, node id, text)`.
pub fn open_nodes(project: &Project, view: Option<&str>) -> Vec<(String, String, String)> {
    let Ok(views) = scoped_views(project, view) else {
        return vec![];
    };
    views
        .iter()
        .flat_map(|v| {
            v.nodes
                .iter()
                .filter(|n| n.status == Some(NodeStatus::Open))
                .map(|n| (v.name.clone(), n.id.clone(), n.text.clone()))
        })
        .collect()
}

/// `(nodes, open, implemented)` over the whole project.
pub fn counts(project: &Project) -> (usize, usize, usize) {
    count(project.views.iter())
}

fn count<'a>(views: impl Iterator<Item = &'a View>) -> (usize, usize, usize) {
    let mut totals = (0, 0, 0);
    for n in views.flat_map(|v| &v.nodes) {
        totals.0 += 1;
        match n.status {
            Some(NodeStatus::Open) => totals.1 += 1,
            Some(NodeStatus::Implemented) => totals.2 += 1,
            None => {}
        }
    }
    totals
}

fn scoped_views<'a>(project: &'a Project, view: Option<&str>) -> Result<Vec<&'a View>, String> {
    match view {
        None => Ok(project.views.iter().collect()),
        Some(id) => project
            .views
            .iter()
            .find(|v| v.id == id)
            .map(|v| vec![v])
            .ok_or_else(|| format!("view \"{id}\" not found")),
    }
}

fn render_view(out: &mut String, view: &View) {
    let _ = writeln!(out, "## {}\n", one_line(&view.name));
    if view.nodes.is_empty() {
        out.push_str("_(empty)_\n\n");
        return;
    }
    let by_id: HashMap<&str, &Node> = view.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    let pos = |id: &str| {
        by_id
            .get(id)
            .map(|n| (n.y, n.x))
            .unwrap_or((f64::MAX, f64::MAX))
    };
    let by_pos = |a: &&Node, b: &&Node| {
        (a.y, a.x)
            .partial_cmp(&(b.y, b.x))
            .unwrap_or(Ordering::Equal)
    };

    let has_edge: HashSet<&str> = view
        .edges
        .iter()
        .flat_map(|e| [e.source.as_str(), e.target.as_str()])
        .collect();
    let has_incoming: HashSet<&str> = view
        .edges
        .iter()
        .filter(|e| e.bidirectional != Some(true))
        .map(|e| e.target.as_str())
        .collect();

    let mut connected: Vec<&Node> = view
        .nodes
        .iter()
        .filter(|n| has_edge.contains(n.id.as_str()))
        .collect();
    connected.sort_by(by_pos);

    let mut walker = Walker {
        view,
        by_id: &by_id,
        visited: HashSet::new(),
        out,
        pos: &pos,
    };
    // Roots first, then whatever is only reachable through cycles, top-left first.
    let roots: Vec<&Node> = connected
        .iter()
        .copied()
        .filter(|n| !has_incoming.contains(n.id.as_str()))
        .collect();
    for start in roots.into_iter().chain(connected.iter().copied()) {
        if !walker.visited.contains(start.id.as_str()) {
            walker.walk(start, 0, "", None);
        }
    }

    let mut loose: Vec<&Node> = view
        .nodes
        .iter()
        .filter(|n| !has_edge.contains(n.id.as_str()))
        .collect();
    loose.sort_by(by_pos);
    if !loose.is_empty() {
        if !connected.is_empty() {
            walker.out.push_str("\n### Unconnected\n\n");
        }
        for n in loose {
            walker.walk(n, 0, "", None);
        }
    }
    walker.out.push('\n');
}

struct Walker<'a, 'o, F: Fn(&str) -> (f64, f64)> {
    view: &'a View,
    by_id: &'a HashMap<&'a str, &'a Node>,
    visited: HashSet<&'a str>,
    out: &'o mut String,
    pos: &'a F,
}

impl<'a, F: Fn(&str) -> (f64, f64)> Walker<'a, '_, F> {
    fn walk(&mut self, node: &'a Node, depth: usize, prefix: &str, via: Option<&str>) {
        let indent = "  ".repeat(depth);
        let id = node.id.as_str();
        if !self.visited.insert(id) {
            let _ = writeln!(
                self.out,
                "{indent}- {prefix}↪ back to \"{}\" `id:{id}`",
                one_line(&node.text)
            );
            return;
        }
        let label = if node.text.trim().is_empty() {
            "(untitled)".to_string()
        } else {
            one_line(&node.text)
        };
        let label = match node.kind {
            NodeKind::Decision => format!("**{label}**"),
            NodeKind::Idea => label,
        };
        let status = match node.status {
            Some(NodeStatus::Open) => " [open]",
            Some(NodeStatus::Implemented) => " [implemented]",
            None => "",
        };
        let _ = writeln!(self.out, "{indent}- {prefix}{label} `id:{id}`{status}");
        if let Some(notes) = node.notes.as_deref().filter(|n| !n.trim().is_empty()) {
            let note_indent = "  ".repeat(depth + 1);
            for line in notes.trim().lines() {
                let _ = writeln!(self.out, "{note_indent}> {line}");
            }
        }

        // Outgoing edges, plus bidirectional edges stored the other way round (A ↔ B is listed
        // from whichever end is reached first). The edge we arrived through is skipped.
        let other_end = |e: &'a crate::spec::model::Edge| -> Option<&'a str> {
            if e.source == id {
                Some(e.target.as_str())
            } else if e.target == id && e.bidirectional == Some(true) {
                Some(e.source.as_str())
            } else {
                None
            }
        };
        let mut edges: Vec<(&'a crate::spec::model::Edge, &'a str)> = self
            .view
            .edges
            .iter()
            .filter(|e| Some(e.id.as_str()) != via)
            .filter_map(|e| other_end(e).map(|child| (e, child)))
            .collect();
        edges.sort_by(|(a, a_child), (b, b_child)| {
            let rank = |e: &crate::spec::model::Edge| match e.branch {
                Some(Branch::Yes) => 0,
                Some(Branch::No) => 1,
                None => 2,
            };
            rank(a).cmp(&rank(b)).then_with(|| {
                (self.pos)(a_child)
                    .partial_cmp(&(self.pos)(b_child))
                    .unwrap_or(Ordering::Equal)
            })
        });
        for (edge, child_id) in edges {
            let Some(child) = self.by_id.get(child_id).copied() else {
                continue;
            };
            let child_prefix = match (edge.branch, edge.bidirectional) {
                (Some(Branch::Yes), _) => "**Yes →** ",
                (Some(Branch::No), _) => "**No →** ",
                (None, Some(true)) => "↔ ",
                (None, _) => "",
            };
            let via_edge = Some(edge.id.as_str());
            self.walk(child, depth + 1, child_prefix, via_edge);
        }
    }
}

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn n(id: &str, kind: &str, text: &str, x: f64, y: f64) -> Value {
        json!({ "id": id, "kind": kind, "text": text, "notes": "", "x": x, "y": y, "width": 176, "height": 74 })
    }

    fn e(source: &str, target: &str, branch: Option<&str>) -> Value {
        let mut v =
            json!({ "id": format!("{source}-{target}"), "source": source, "target": target });
        if let Some(b) = branch {
            v["branch"] = json!(b);
        }
        v
    }

    fn project(views: Value, presentations: Value) -> Project {
        serde_json::from_value(json!({
            "id": "p1", "name": "Checkout", "createdAt": "", "updatedAt": "", "activeViewId": "v1",
            "views": views, "presentations": presentations
        }))
        .unwrap()
    }

    fn decision_project() -> Project {
        let mut open = n("signup", "idea", "Show signup", 0.0, 200.0);
        open["status"] = json!("open");
        let mut done = n("dash", "idea", "Show dashboard", 300.0, 0.0);
        done["status"] = json!("implemented");
        done["notes"] = json!("Loads in 1s\nShows the plan");
        project(
            json!([{ "id": "v1", "name": "Main",
                "nodes": [n("member", "decision", "Is a member?", 0.0, 0.0), done, open,
                          n("lonely", "idea", "Loose idea", 900.0, 900.0)],
                "edges": [e("member", "signup", Some("no")), e("member", "dash", Some("yes"))] }]),
            json!([]),
        )
    }

    #[test]
    fn renders_decision_branches_in_yes_no_order() {
        let md = render(&decision_project(), None).unwrap();
        assert!(md.starts_with("# Checkout\n"), "{md}");
        assert!(md.contains("## Main"), "{md}");
        assert!(md.contains("- **Is a member?** `id:member`"), "{md}");
        let yes = md
            .find("**Yes →** Show dashboard `id:dash` [implemented]")
            .expect(&md);
        let no = md
            .find("**No →** Show signup `id:signup` [open]")
            .expect(&md);
        assert!(yes < no, "{md}");
        assert!(
            md.contains("### Unconnected\n\n- Loose idea `id:lonely`"),
            "{md}"
        );
    }

    #[test]
    fn notes_are_quoted() {
        let md = render(&decision_project(), None).unwrap();
        assert!(
            md.contains("    > Loads in 1s\n    > Shows the plan\n"),
            "{md}"
        );
    }

    #[test]
    fn lists_open_nodes_in_summary() {
        let p = decision_project();
        let md = render(&p, None).unwrap();
        assert!(md.contains("Nodes: 4 · Open: 1 · Implemented: 1"), "{md}");
        assert!(
            md.contains("**Open (blocks implementing this scope):**\n- Show signup — view \"Main\" `id:signup`"),
            "{md}"
        );
        assert_eq!(counts(&p), (4, 1, 1));
        assert_eq!(
            open_nodes(&p, None),
            vec![(
                "Main".to_string(),
                "signup".to_string(),
                "Show signup".to_string()
            )]
        );
    }

    #[test]
    fn prints_each_node_once_in_cycles_and_joins() {
        let p = project(
            json!([{ "id": "v1", "name": "Loop",
                "nodes": [n("a", "idea", "A", 0.0, 0.0), n("b", "idea", "B", 300.0, 0.0),
                          n("c", "idea", "C", 300.0, 300.0), n("d", "idea", "D", 600.0, 0.0)],
                "edges": [e("a", "b", None), e("b", "a", None), e("a", "c", None),
                          e("b", "d", None), e("c", "d", None)] }]),
            json!([]),
        );
        let md = render(&p, None).unwrap();
        for id in ["a", "b", "c", "d"] {
            assert_eq!(
                md.matches(&format!("- {} `id:{id}`", id.to_uppercase()))
                    .count(),
                1,
                "{md}"
            );
        }
        assert!(md.contains("↪ back to \"A\" `id:a`"), "{md}");
        assert!(md.contains("↪ back to \"D\" `id:d`"), "{md}");
    }

    #[test]
    fn view_scope_limits_output() {
        let p = project(
            json!([
                { "id": "v1", "name": "Main", "nodes": [n("a", "idea", "A", 0.0, 0.0)], "edges": [] },
                { "id": "v2", "name": "Billing", "nodes": [n("b", "idea", "B", 0.0, 0.0)], "edges": [] }
            ]),
            json!([{ "id": "pr", "name": "Review", "frames": [
                { "id": "f1", "viewId": "v1", "nodeId": "a" }, { "id": "f2", "viewId": "v2", "nodeId": "b" } ] }]),
        );
        let all = render(&p, None).unwrap();
        assert!(
            all.contains("## Presentations\n\n1. **Review**: A → B"),
            "{all}"
        );
        let md = render(&p, Some("v2")).unwrap();
        assert!(md.contains("## Billing"), "{md}");
        assert!(!md.contains("## Main"), "{md}");
        assert!(md.contains("1. **Review**: B\n"), "{md}");
        assert!(md.contains("Nodes: 1 · Open: 0 · Implemented: 0"), "{md}");
    }

    #[test]
    fn bidirectional_edges_are_marked() {
        let mut edge = e("a", "b", None);
        edge["bidirectional"] = json!(true);
        let p = project(
            json!([{ "id": "v1", "name": "Main",
                "nodes": [n("a", "idea", "A", 0.0, 0.0), n("b", "idea", "B", 300.0, 0.0)], "edges": [edge] }]),
            json!([]),
        );
        let md = render(&p, None).unwrap();
        assert!(md.contains("  - ↔ B `id:b`"), "{md}");
    }

    #[test]
    fn bidirectional_edges_are_listed_from_either_end() {
        // B sits above A, so B is walked first even though the edge is stored as A ↔ B.
        let mut edge = e("a", "b", None);
        edge["bidirectional"] = json!(true);
        let p = project(
            json!([{ "id": "v1", "name": "Main",
                "nodes": [n("a", "idea", "A", 0.0, 300.0), n("b", "idea", "B", 0.0, 0.0)], "edges": [edge] }]),
            json!([]),
        );
        let md = render(&p, None).unwrap();
        assert!(md.contains("- B `id:b`\n  - ↔ A `id:a`\n"), "{md}");
        assert!(!md.contains("↪"), "{md}");
    }

    #[test]
    fn unknown_view_is_an_error() {
        assert!(render(&decision_project(), Some("nope")).is_err());
    }
}
