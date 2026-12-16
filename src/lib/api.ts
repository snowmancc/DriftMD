import { Channel, invoke } from "@tauri-apps/api/core";

export interface Workspace {
  id: string;
  name: string;
  folders: string[];
  lastOpenedFile: string | null;
  /** Documents open in tabs, in tab order. */
  openFiles: string[];
  /**
   * Documents open in the right tab group; empty when there is one group.
   * `openFiles` and `lastOpenedFile` then describe the left group.
   */
  rightFiles: string[];
  /** The document shown in the right group. */
  besideFile: string | null;
  /** "right" when the right group had the focus. */
  activeSide: string;
  expanded: string[];
  /** For a learning topic: its topic folder. Null for an ordinary workspace. */
  topic?: string | null;
}

/** What is asked when a learning topic is created. */
export interface NewTopic {
  name: string;
  /** Make a new folder named after the topic in here… */
  parent: string | null;
  /** …or use this existing folder. */
  folder: string | null;
  goal: string;
  mode: string;
  targetDate: string;
  scope: string;
  /** Today, YYYY-MM-DD. */
  created: string;
}

export interface AppConfig {
  workspaces: Workspace[];
  activeWorkspaceId: string | null;
  sidebarCollapsed: boolean;
  /** "light" or "dark"; anything else follows the system. */
  theme: string;
  /** Share of the width the left document gets when two are side by side; 0 means half. */
  splitRatio: number;
  /** "wide" or "full"; anything else is the normal text width. */
  contentWidth: string;
  /** Whether the terminal small window is expanded. */
  terminalOpen: boolean;
  /** Its size when expanded; null means the default size. */
  terminalSize: TerminalSize | null;
}

export interface TerminalSize {
  width: number;
  height: number;
}

/** "claude": Claude Code with enforced limits. "generic": any agent, told its limits in AGENTS.md. */
export type AgentMode = "claude" | "generic";

export interface AgentStatus {
  enabled: boolean;
  /** What the environment is set up for; empty when not enabled. */
  mode: AgentMode | "";
  /** Generic only: the command that starts the agent (empty: started by hand). */
  command: string;
  /** The agent's own directory, inside DriftMD's settings folder. */
  dir: string;
  /** Folders the agent is given access to. */
  folders: string[];
  /** Folders of the workspace that are not on disk. */
  missingFolders: string[];
  /** The agent program found on this machine; null when not installed. */
  agentProgram: string | null;
  /** An earlier conversation of this workspace's agent can be continued. */
  hasConversation: boolean;
  /** A learning topic: the agent follows the learning loop and may search and read the web without asking. */
  learning?: boolean;
}

export type SessionKind = "agent" | "shell" | "custom";

export interface SessionInfo {
  id: string;
  workspaceId: string;
  kind: SessionKind;
  cwd: string;
  /** True only for a Claude Code agent: the workspace's access limits are enforced. */
  restricted: boolean;
  running: boolean;
}

export interface TreeNode {
  name: string;
  path: string;
  kind: "dir" | "file";
  children: TreeNode[];
  missing: boolean;
}

export interface FileData {
  content: string;
  mtime: number;
}

/** A document whose links (or, in a learning topic, concept names) were updated. */
export interface Updated {
  path: string;
  /** How many link addresses changed in it. */
  links: number;
  /** How many concept names in its properties changed. */
  names: number;
}

/** What a rename or an applied plan did. */
export interface Changed {
  /** For a rename: where the document or folder is now. */
  path: string;
  /** What moved where, in order: [from, to]. */
  moves: [string, string][];
  updated: Updated[];
  /** Documents that needed updating but could not be written. */
  failed: string[];
  /** For taking it back; null when there is nothing to take back. */
  changeId: string | null;
}

/** What taking the last change back did. */
export interface Undone {
  moves: [string, string][];
  updated: Updated[];
  failed: string[];
  /** What could not be put back, and why. */
  problems: string[];
}

/** What deleting a folder would affect. */
export interface FolderReport {
  documents: number;
  /** Files in it that are not Markdown (pictures, PDFs and so on). */
  others: number;
  /** Documents outside the folder that link into it. */
  incoming: string[];
}

export type PlanOp = "mkdir" | "move" | "rename" | "delete";

export interface PlanItem {
  /** One of PlanOp, or what the agent wrote when it is none of them. */
  op: string;
  /** The folder made, or the item moved, renamed or deleted. */
  path: string;
  /** Where it goes, for a move or a rename. */
  to: string | null;
  reason: string;
  isDir: boolean;
  /** Changes the fixed layout of the learning topic. */
  layout: boolean;
  /** Earlier items this one cannot be done without. */
  needs: number[];
  /** Why it can never be done as written. */
  invalid: string | null;
}

/** A reorganization plan handed in by the agent. */
export interface Plan {
  /** Changes whenever the agent rewrites the plan. */
  stamp: string;
  summary: string;
  items: PlanItem[];
  /** Why the file could not be read as a plan. */
  error: string | null;
}

/** What applying the selected items would do. */
export interface PlanPreview {
  /** For each item: why it cannot be done now, or null. */
  problems: (string | null)[];
  updated: Updated[];
  /** Delete items (by index) and the documents whose links to them would break. */
  broken: [number, string[]][];
}

export interface PlanApplied extends Changed {
  done: number[];
  skipped: [number, string][];
  deleted: string[];
}

export interface VideoTrack {
  language: string;
  name: string;
  /** Made by YouTube's speech recognition. */
  auto: boolean;
}

export interface Video {
  id: string;
  url: string;
  title: string;
  channel: string;
  lengthSeconds: number;
  /** Why it cannot be used; null when it can. */
  problem: string | null;
  track: VideoTrack | null;
  tracks: VideoTrack[];
}

export type ErrorKind = "not_found" | "invalid" | "forbidden" | "conflict" | "io";

export interface AppError {
  kind: ErrorKind;
  message: string;
}

export function isAppError(e: unknown): e is AppError {
  return typeof e === "object" && e !== null && "kind" in e && "message" in e;
}

export function errorMessage(e: unknown): string {
  if (isAppError(e)) return e.message;
  if (e instanceof Error) return e.message;
  return String(e);
}

export const api = {
  getConfig: () => invoke<AppConfig>("get_config"),
  createWorkspace: (name: string) => invoke<AppConfig>("create_workspace", { name }),
  /** Creates a learning topic workspace; returns the config and the topic's map. */
  createTopic: (topic: NewTopic) => invoke<{ config: AppConfig; map: string }>("create_topic", { ...topic }),
  renameWorkspace: (id: string, name: string) =>
    invoke<AppConfig>("rename_workspace", { id, name }),
  deleteWorkspace: (id: string) => invoke<AppConfig>("delete_workspace", { id }),
  setActiveWorkspace: (id: string) => invoke<AppConfig>("set_active_workspace", { id }),
  addFolder: (id: string, path: string) => invoke<AppConfig>("add_folder", { id, path }),
  removeFolder: (id: string, path: string) => invoke<AppConfig>("remove_folder", { id, path }),
  saveUiState: (
    id: string,
    lastOpenedFile: string | null,
    openFiles: string[],
    expanded: string[],
    rightFiles: string[],
    besideFile: string | null,
    activeSide: string,
  ) =>
    invoke<void>("save_ui_state", {
      id,
      lastOpenedFile,
      openFiles,
      expanded,
      rightFiles,
      besideFile,
      activeSide,
    }),
  setSplitRatio: (ratio: number) => invoke<void>("set_split_ratio", { ratio }),
  setSidebarCollapsed: (collapsed: boolean) =>
    invoke<void>("set_sidebar_collapsed", { collapsed }),
  setTheme: (theme: string) => invoke<void>("set_theme", { theme }),
  setContentWidth: (width: string) => invoke<void>("set_content_width", { width }),
  scanTree: (id: string) => invoke<TreeNode[]>("scan_tree", { id }),
  readFile: (path: string) => invoke<FileData>("read_file", { path }),
  /** `expectedMtime: null` overwrites whatever is on disk. */
  writeFile: (path: string, content: string, expectedMtime: number | null) =>
    invoke<{ mtime: number }>("write_file", { path, content, expectedMtime }),
  /** Creates an empty document in a workspace folder and returns its path. */
  createFile: (dir: string, name: string) => invoke<string>("create_file", { dir, name }),
  createFolder: (dir: string, name: string) => invoke<string>("create_folder", { dir, name }),
  /** Renames a document within its folder, then updates the links (and concept names) to it. */
  renameFile: (path: string, name: string) => invoke<Changed>("rename_file", { path, name }),
  /** Renames a folder inside a workspace folder, then updates the links into it. */
  renameFolder: (path: string, name: string) => invoke<Changed>("rename_folder", { path, name }),
  /** Writes a blank map for a learning topic whose map is gone; returns its path. */
  recreateTopicMap: (workspaceId: string, mode: string, created: string) =>
    invoke<string>("recreate_topic_map", { workspaceId, mode, created }),
  /** Takes back the last rename or applied plan, if `id` is still the last one. */
  undoChange: (id: string) => invoke<Undone>("undo_change", { id }),
  /** What deleting a folder would affect. */
  folderReport: (path: string) => invoke<FolderReport>("folder_report", { path }),
  /** Changes when the agent hands in a plan; null when none is waiting. */
  planStamp: (workspaceId: string) => invoke<string | null>("plan_stamp", { workspaceId }),
  planRead: (workspaceId: string) => invoke<Plan | null>("plan_read", { workspaceId }),
  planPreview: (workspaceId: string, selected: boolean[]) =>
    invoke<PlanPreview>("plan_preview", { workspaceId, selected }),
  planApply: (workspaceId: string, stamp: string, selected: boolean[]) =>
    invoke<PlanApplied>("plan_apply", { workspaceId, stamp, selected }),
  planDismiss: (workspaceId: string) => invoke<void>("plan_dismiss", { workspaceId }),
  /** When a topic folder's notes and its journal last changed (ms; 0 when none). */
  topicChanges: (folder: string) =>
    invoke<{ latestNote: number; latestJournal: number }>("topic_changes", { folder }),
  /** The video's id, and notes of the workspace already made from it. Refuses playlists. */
  youtubeExisting: (workspaceId: string, url: string) =>
    invoke<{ id: string; existing: string[] }>("youtube_existing", { workspaceId, url }),
  /** Reads the video from YouTube; when usable, writes its note in `dir`. */
  youtubePrepare: (url: string, dir: string, today: string) =>
    invoke<{ video: Video; note: string | null }>("youtube_prepare", { url, dir, today }),
  /** Moves a folder inside a workspace folder, with all it holds, to the recycle bin. */
  deleteFolder: (path: string) => invoke<void>("delete_folder", { path }),
  /** Moves a document to the recycle bin. */
  deleteFile: (path: string) => invoke<void>("delete_file", { path }),
  /** Opens an http(s) address in the system's browser. */
  openUrl: (url: string) => invoke<void>("open_url", { url }),
  /** Show a workspace folder or file in the system's file manager. */
  revealPath: (path: string) => invoke<void>("reveal_path", { path }),
  getStartupFile: () => invoke<string | null>("get_startup_file"),
  setTerminalState: (open: boolean, size: TerminalSize | null) =>
    invoke<void>("set_terminal_state", { open, size }),
  agentStatus: (workspaceId: string) => invoke<AgentStatus>("agent_status", { workspaceId }),
  /**
   * Creates the environment or brings it up to date. `setup` changes what it
   * is for; without it an existing setup is kept.
   */
  agentEnable: (workspaceId: string, setup?: { mode: AgentMode; command: string }) =>
    invoke<AgentStatus>("agent_enable", { workspaceId, mode: setup?.mode ?? null, command: setup?.command ?? null }),
  agentReset: (workspaceId: string) => invoke<AgentStatus>("agent_reset", { workspaceId }),
  /**
   * Starts a session, or re-attaches to the one the workspace already has
   * (its earlier output is then replayed to `onOutput`).
   */
  sessionStart: (
    workspaceId: string,
    kind: SessionKind,
    cwd: string | null,
    /** Agent only: continue the most recent conversation instead of a new one. */
    resume: boolean,
    cols: number,
    rows: number,
    onOutput: (data: Uint8Array) => void,
  ) => {
    const channel = new Channel<ArrayBuffer | number[]>();
    channel.onmessage = (data) => onOutput(new Uint8Array(data));
    return invoke<SessionInfo>("session_start", { workspaceId, kind, cwd, resume, cols, rows, onOutput: channel });
  },
  sessionWrite: (id: string, data: string) => invoke<void>("session_write", { id, data }),
  sessionResize: (id: string, cols: number, rows: number) =>
    invoke<void>("session_resize", { id, cols, rows }),
  sessionKill: (id: string) => invoke<void>("session_kill", { id }),
  sessionList: () => invoke<SessionInfo[]>("session_list"),
};
