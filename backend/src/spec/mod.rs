//! Spec editing for agents: a typed view of the project document, automatic layout,
//! batch operations and Markdown rendering. Everything here is pure (no I/O) except `service`.

pub mod layout;
pub mod markdown;
pub mod model;
pub mod ops;
pub mod service;
