//! AI 能力：provider（传输）与 tasks（业务 prompt）。

mod provider;
mod tasks;

pub use tasks::{
    draft_conflict_hunk, explain_conflict, generate_commit_message, suggest_conflict_hunk,
    test_connection, truncate_for_ai, ConflictAiMeta,
};
