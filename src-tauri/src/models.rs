use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Workspace {
    pub id: String,
    pub name: String,
    pub folders: Vec<String>,
    pub last_opened_file: Option<String>,
    /// Documents open in tabs, in tab order.
    pub open_files: Vec<String>,
    /// Documents open in the right tab group; empty when there is one group.
    /// `open_files` and `last_opened_file` then describe the left group.
    pub right_files: Vec<String>,
    /// The document shown in the right group.
    pub beside_file: Option<String>,
    /// "right" when the right group had the focus.
    pub active_side: String,
    pub expanded: Vec<String>,
    /// For a learning topic: its topic folder (one of `folders`). Everything
    /// else about the topic is in the folder's files.
    pub topic: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AppConfig {
    pub workspaces: Vec<Workspace>,
    pub active_workspace_id: Option<String>,
    pub sidebar_collapsed: bool,
    /// "light", "dark", or anything else (including empty) to follow the system.
    pub theme: String,
    /// "wide" or "full"; anything else (including empty) is the normal text width.
    pub content_width: String,
    /// Share of the width the left document gets when two are side by side;
    /// 0 (not set) means half.
    pub split_ratio: f64,
    /// Whether the terminal small window is expanded.
    pub terminal_open: bool,
    /// Its size when expanded; none means the default size.
    pub terminal_size: Option<TerminalSize>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct TerminalSize {
    pub width: u32,
    pub height: u32,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentStatus {
    pub enabled: bool,
    /// "claude" or "generic"; empty when not enabled.
    pub mode: String,
    /// Generic only: the command that starts the agent.
    pub command: String,
    pub dir: String,
    /// Folders the agent is given access to (those that exist).
    pub folders: Vec<String>,
    pub missing_folders: Vec<String>,
    /// The agent program found on this machine, if any.
    pub agent_program: Option<String>,
    /// An earlier conversation of this workspace's agent can be continued.
    pub has_conversation: bool,
    /// The workspace is a learning topic: the agent follows the learning
    /// loop and may search and read the web without asking.
    pub learning: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub id: String,
    pub workspace_id: String,
    /// "agent", "shell" or "custom".
    pub kind: String,
    pub cwd: String,
    /// True only for "agent": the workspace's access limits are applied.
    pub restricted: bool,
    pub running: bool,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum NodeKind {
    Dir,
    File,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct TreeNode {
    pub name: String,
    pub path: String,
    pub kind: NodeKind,
    pub children: Vec<TreeNode>,
    pub missing: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct FileData {
    pub content: String,
    pub mtime: u64,
}

#[derive(Serialize, Clone, Debug)]
pub struct WriteResult {
    pub mtime: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct AppError {
    pub kind: &'static str,
    pub message: String,
}

impl AppError {
    pub fn new(kind: &'static str, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
        }
    }
    pub fn not_found(m: impl Into<String>) -> Self {
        Self::new("not_found", m)
    }
    pub fn invalid(m: impl Into<String>) -> Self {
        Self::new("invalid", m)
    }
    pub fn forbidden(m: impl Into<String>) -> Self {
        Self::new("forbidden", m)
    }
    pub fn conflict(m: impl Into<String>) -> Self {
        Self::new("conflict", m)
    }
    pub fn io(e: impl std::fmt::Display) -> Self {
        Self::new("io", e.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;
