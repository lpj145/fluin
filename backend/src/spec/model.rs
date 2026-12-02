//! Typed mirror of the front-end project format (`web/src/types/project.ts`).
//!
//! Every struct keeps unknown fields in `extra`, so a read-modify-write from the backend never
//! drops data written by a newer front end.

use rmcp::schemars::{self, JsonSchema};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub active_view_id: Option<String>,
    pub views: Vec<View>,
    #[serde(default)]
    pub presentations: Vec<Presentation>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub nodes: Vec<Node>,
    #[serde(default)]
    pub edges: Vec<Edge>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub id: String,
    pub kind: NodeKind,
    #[serde(default)]
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default)]
    pub width: f64,
    #[serde(default)]
    pub height: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<NodeStatus>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Edge {
    pub id: String,
    pub source: String,
    pub target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_port: Option<PortSide>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_port: Option<PortSide>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bidirectional: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<Branch>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Presentation {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub frames: Vec<Frame>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    pub id: String,
    pub view_id: String,
    pub node_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link_to: Option<Value>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum NodeKind {
    Idea,
    Decision,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum NodeStatus {
    Open,
    Implemented,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum Branch {
    Yes,
    No,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PortSide {
    Top,
    Right,
    Bottom,
    Left,
}

/// Same shape as the front end's `createId`: `{prefix}-{millis base36}-{4 random base36 chars}`.
pub fn new_id(prefix: &str) -> String {
    use rand::RngExt;
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut millis = chrono::Utc::now().timestamp_millis().max(0) as u64;
    let mut time = Vec::new();
    loop {
        time.push(DIGITS[(millis % 36) as usize]);
        millis /= 36;
        if millis == 0 {
            break;
        }
    }
    time.reverse();
    let mut rng = rand::rng();
    let suffix: String = (0..4)
        .map(|_| DIGITS[rng.random_range(0..36)] as char)
        .collect();
    format!(
        "{prefix}-{}-{suffix}",
        String::from_utf8(time).unwrap_or_default()
    )
}

/// UTC timestamp formatted like JavaScript's `Date.prototype.toISOString()`.
pub fn now_iso() -> String {
    chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn project_round_trips_unknown_fields() {
        let raw = json!({
            "id": "p1", "name": "P", "createdAt": "", "updatedAt": "", "activeViewId": "v1",
            "futureTopLevel": { "a": 1 },
            "views": [{
                "id": "v1", "name": "Main", "createdAt": "", "updatedAt": "",
                "nodes": [{ "id": "n1", "kind": "idea", "text": "A", "notes": "",
                            "x": 0, "y": 0, "width": 176, "height": 74, "color": "red" }],
                "edges": []
            }],
            "presentations": []
        });
        let project: Project = serde_json::from_value(raw.clone()).unwrap();
        let back = serde_json::to_value(&project).unwrap();
        assert_eq!(back["futureTopLevel"], json!({ "a": 1 }));
        assert_eq!(back["views"][0]["nodes"][0]["color"], "red");
        assert_eq!(back["views"][0]["nodes"][0]["width"], 176.0);
    }

    #[test]
    fn ids_and_timestamps_look_like_the_front_end() {
        let id = new_id("node");
        let parts: Vec<&str> = id.split('-').collect();
        assert_eq!(parts.len(), 3, "{id}");
        assert_eq!(parts[0], "node");
        assert_eq!(parts[2].len(), 4);
        assert_ne!(new_id("node"), new_id("node"));
        let ts = now_iso();
        assert_eq!(ts.len(), 24, "{ts}");
        assert!(ts.ends_with('Z'));
    }
}
