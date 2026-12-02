//! Node sizing and automatic placement, ported from the editor so agents never pick coordinates.

use super::model::{Branch, Node, NodeKind, PortSide, View};

/// Port of `computeNodeDimensions` (`web/src/engine/nodeLayout.ts`). Returns `(width, height)`.
///
/// Lengths are UTF-16 code units and rounding is `Math.round`, to match the editor exactly.
pub fn node_dimensions(kind: NodeKind, text: &str) -> (f64, f64) {
    let trimmed = text.trim();
    let clean = if trimmed.is_empty() {
        match kind {
            NodeKind::Idea => "New idea",
            NodeKind::Decision => "Decision?",
        }
    } else {
        trimmed
    };
    let chars = js_len(clean);
    let line_count = |chars_per_line: f64| -> f64 {
        let total: f64 = clean
            .split('\n')
            .map(|line| (js_len(line) / chars_per_line).ceil().max(1.0))
            .sum();
        total.clamp(1.0, 3.0)
    };

    match kind {
        NodeKind::Idea => {
            let width = (120.0 + chars.min(42.0) * 3.8).clamp(176.0, 280.0);
            let per_line = ((width - 28.0) / 7.5).floor().max(16.0);
            let height = (44.0 + line_count(per_line) * 20.0).max(74.0);
            (js_round(width), js_round(height))
        }
        NodeKind::Decision => {
            let width = (136.0 + chars.min(36.0) * 3.4).clamp(168.0, 256.0);
            let per_line = ((width * 0.56) / 7.5).floor().max(11.0);
            let height = (78.0 + line_count(per_line) * 22.0).max(112.0);
            (js_round(width), js_round(height))
        }
    }
}

fn js_len(s: &str) -> f64 {
    s.encode_utf16().count() as f64
}

fn js_round(v: f64) -> f64 {
    (v + 0.5).floor()
}

/// Where a new child of `parent` goes, following `branchNodeInDirection` in the editor: ideas
/// and `yes` branches go right, `no` branches go down. `size` is the child's `(width, height)`.
/// Unlike the editor, the nudge checks real rectangle overlap (agent texts are long, so nodes are
/// big). Returns `(x, y, source_port, target_port)`.
pub fn place_child(
    view: &View,
    parent: &Node,
    branch: Option<Branch>,
    size: (f64, f64),
) -> (f64, f64, PortSide, PortSide) {
    let step_x = (parent.width + 110.0).max(270.0);
    let step_y = (parent.height + 95.0).max(185.0);
    let horizontal = branch != Some(Branch::No);
    let (mut x, mut y, source_port, target_port) = if horizontal {
        (parent.x + step_x, parent.y, PortSide::Right, PortSide::Left)
    } else {
        (parent.x, parent.y + step_y, PortSide::Bottom, PortSide::Top)
    };

    let (w, h) = size;
    let mut guard = 0;
    while guard < MAX_NUDGES
        && view.nodes.iter().any(|n| {
            (n.x - x).abs() < (n.width + w) / 2.0 + GAP
                && (n.y - y).abs() < (n.height + h) / 2.0 + GAP
        })
    {
        if horizontal {
            y += 125.0;
        } else {
            x += 220.0;
        }
        guard += 1;
    }
    (x, y, source_port, target_port)
}

/// Minimum free space kept between auto-placed nodes.
const GAP: f64 = 20.0;
/// Enough tries to clear a crowded column; the editor's 8 assumes small, short nodes.
const MAX_NUDGES: usize = 200;

/// Where a node without a parent goes: below everything else in the view, aligned left.
pub fn place_root(view: &View) -> (f64, f64) {
    if view.nodes.is_empty() {
        return (0.0, 0.0);
    }
    let x = view.nodes.iter().map(|n| n.x).fold(f64::INFINITY, f64::min);
    let bottom = view
        .nodes
        .iter()
        .map(|n| n.y + n.height)
        .fold(f64::NEG_INFINITY, f64::max);
    (x, bottom + 120.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;
    use serde_json::Map;

    #[derive(Deserialize)]
    struct Case {
        kind: NodeKind,
        text: String,
        width: f64,
        height: f64,
    }

    fn node(id: &str, kind: NodeKind, x: f64, y: f64) -> Node {
        let (width, height) = node_dimensions(kind, id);
        Node {
            id: id.into(),
            kind,
            text: id.into(),
            notes: None,
            x,
            y,
            width,
            height,
            status: None,
            extra: Map::new(),
        }
    }

    fn view(nodes: Vec<Node>) -> View {
        View {
            id: "v1".into(),
            name: "Main".into(),
            created_at: String::new(),
            updated_at: String::new(),
            nodes,
            edges: vec![],
            extra: Map::new(),
        }
    }

    #[test]
    fn dimensions_match_front_fixture() {
        let cases: Vec<Case> =
            serde_json::from_str(include_str!("../../tests/fixtures/node_dimensions.json"))
                .unwrap();
        assert!(!cases.is_empty());
        for c in cases {
            assert_eq!(
                node_dimensions(c.kind, &c.text),
                (c.width, c.height),
                "{:?} {:?}",
                c.kind,
                c.text
            );
        }
    }

    #[test]
    fn child_goes_right_for_ideas_and_yes_and_bottom_for_no() {
        let parent = node("p", NodeKind::Decision, 0.0, 0.0);
        let v = view(vec![parent.clone()]);
        let step_x = (parent.width + 110.0).max(270.0);
        let step_y = (parent.height + 95.0).max(185.0);
        assert_eq!(
            place_child(&v, &parent, Some(Branch::Yes), (176.0, 74.0)),
            (step_x, 0.0, PortSide::Right, PortSide::Left)
        );
        assert_eq!(
            place_child(&v, &parent, Some(Branch::No), (176.0, 74.0)),
            (0.0, step_y, PortSide::Bottom, PortSide::Top)
        );
        let idea = node("i", NodeKind::Idea, 0.0, 0.0);
        let idea_step = (idea.width + 110.0).max(270.0);
        let (x, y, sp, tp) = place_child(&view(vec![idea.clone()]), &idea, None, (176.0, 74.0));
        assert_eq!(
            (x, y, sp, tp),
            (idea_step, 0.0, PortSide::Right, PortSide::Left)
        );
    }

    #[test]
    fn child_is_nudged_off_an_existing_node() {
        let parent = node("p", NodeKind::Idea, 0.0, 0.0);
        let step = (parent.width + 110.0).max(270.0);
        let occupied = node("o", NodeKind::Idea, step, 0.0);
        let v = view(vec![parent.clone(), occupied]);
        let (x, y, _, _) = place_child(&v, &parent, None, (176.0, 74.0));
        assert_eq!((x, y), (step, 125.0));
    }

    #[test]
    fn root_goes_below_the_lowest_node() {
        assert_eq!(place_root(&view(vec![])), (0.0, 0.0));
        let a = node("a", NodeKind::Idea, 40.0, 0.0);
        let b = node("b", NodeKind::Idea, -60.0, 300.0);
        let bottom = b.y + b.height;
        assert_eq!(place_root(&view(vec![a, b])), (-60.0, bottom + 120.0));
    }
}
