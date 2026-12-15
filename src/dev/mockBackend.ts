/**
 * Development only: an in-memory stand-in for the Rust backend so the UI can
 * be opened in a plain browser (`npm run dev`, then http://localhost:1420).
 * Never loaded inside the real app or in production builds.
 */
import { emit } from "@tauri-apps/api/event";
import { mockConvertFileSrc, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type { AgentStatus, AppConfig, SessionInfo, TreeNode, Workspace } from "../lib/api";
import { basename, isInside, pathKey, samePath } from "../lib/paths";

interface MockFile {
  content: string;
  mtime: number;
}

const SAMPLE = `# 歡迎使用 DriftMD

這是**渲染後**的畫面，可以*直接*點進來編輯，不需要切換模式。

## 清單

- 第一項
- 第二項
  - 巢狀項目

1. 步驟一
2. 步驟二

- [x] 已完成
- [ ] 待辦

## 表格

| 名稱 | 說明 |
| --- | --- |
| Workspace | 一組資料夾 |
| 文件 | Markdown 檔 |

## 程式碼

\`\`\`ts
const greeting: string = "hello";
console.log(greeting);
\`\`\`

> 引用文字，含 \`行內程式碼\` 與 [連結](https://example.com)。

---

結尾段落。
`;

const files = new Map<string, MockFile>([
  ["C:\\notes\\welcome.md", { content: SAMPLE, mtime: 1000 }],
  ["C:\\notes\\todo.md", { content: "# 待辦\n\n- [ ] 買牛奶\n", mtime: 1000 }],
  [
    "C:\\notes\\projects\\alpha\\plan.md",
    { content: "---\r\ntitle: Alpha\r\ntags: [plan]\r\n---\r\n\r\n# Alpha 計畫\r\n\r\n內容。\r\n", mtime: 1000 },
  ],
  ["C:\\notes\\projects\\beta.md", { content: "# Beta\n", mtime: 1000 }],
  ["C:\\notes\\Archive\\2025.md", { content: "# 2025\n", mtime: 1000 }],
  ["D:\\work\\meeting.md", { content: "# 會議記錄\n\n今天討論了三件事。\n", mtime: 1000 }],
  ["D:\\work\\specs\\api.md", { content: "# API\n", mtime: 1000 }],
]);

let config: AppConfig = {
  workspaces: [],
  activeWorkspaceId: null,
  sidebarCollapsed: false,
  theme: "",
  splitRatio: 0,
  contentWidth: "",
  terminalOpen: false,
  terminalSize: null,
};
let nextId = 1;
let clock = 2000;
const foldersToOffer = ["C:\\notes", "D:\\work", "E:\\missing"];

class MockError {
  constructor(
    public kind: string,
    public message: string,
  ) {}
}

function workspace(id: string): Workspace {
  const ws = config.workspaces.find((w) => w.id === id);
  if (!ws) throw new MockError("not_found", "找不到 workspace");
  return ws;
}

const emptyDirs = new Set<string>();

function buildTree(root: string): TreeNode {
  const node: TreeNode = { name: basename(root), path: root, kind: "dir", children: [], missing: true };
  for (const path of files.keys()) {
    if (!isInside(path, root)) continue;
    node.missing = false;
    const rest = path.slice(root.length + 1).split("\\");
    let current = node;
    rest.forEach((part, i) => {
      const full = root + "\\" + rest.slice(0, i + 1).join("\\");
      let child = current.children.find((c) => c.path === full);
      if (!child) {
        const isFile = i === rest.length - 1;
        child = { name: part, path: full, kind: isFile ? "file" : "dir", children: [], missing: false };
        current.children.push(child);
      }
      current = child;
    });
  }
  // Folders made in the app that hold nothing yet.
  for (const dir of emptyDirs) {
    if (!isInside(dir, root)) continue;
    const rest = dir.slice(root.length + 1).split("\\");
    let current = node;
    rest.forEach((part, i) => {
      const full = root + "\\" + rest.slice(0, i + 1).join("\\");
      let child = current.children.find((c) => c.path === full);
      if (!child) {
        child = { name: part, path: full, kind: "dir", children: [], missing: false };
        current.children.push(child);
      }
      current = child;
    });
  }
  const sort = (n: TreeNode) => {
    n.children.sort(
      (a, b) =>
        Number(a.kind === "file") - Number(b.kind === "file") ||
        // Like the real backend: case does not matter, and digits count as numbers.
        a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
    );
    n.children.forEach(sort);
  };
  sort(node);
  return node;
}

function findKey(path: string): string | undefined {
  return [...files.keys()].find((k) => samePath(k, path));
}

type Args = Record<string, unknown>;

// ---- Agent environment and terminal sessions (stand-ins) ----

const mockAgent = { missing: false };
/** Web addresses handed to the "system browser". */
const openedUrls: string[] = [];
const revealed: string[] = [];
const agentEnabled = new Set<string>();
/** What each enabled environment is set up for; Claude Code when absent. */
const agentSetup = new Map<string, { mode: "claude" | "generic"; command: string }>();
const setupOf = (id: string) => agentSetup.get(id) ?? { mode: "claude" as const, command: "" };
/** Workspaces whose agent has had a conversation. */
const agentTalked = new Set<string>();
/** What each enabled environment was last generated from. */
const agentEnv = new Map<string, { name: string; folders: string[] }>();
interface MockSession {
  info: SessionInfo;
  out: (text: string) => void;
  shown: string;
  line: string;
}
const sessions = new Map<string, MockSession>();
let nextSession = 1;

function agentStatusOf(id: string): AgentStatus {
  const ws = workspace(id);
  return {
    enabled: agentEnabled.has(id),
    mode: agentEnabled.has(id) ? setupOf(id).mode : "",
    command: agentEnabled.has(id) ? setupOf(id).command : "",
    dir: "C:\\Users\\me\\AppData\\Roaming\\dev.driftmd.editor\\agents\\" + id,
    folders: ws.folders.filter((f) => !f.startsWith("E:")),
    missingFolders: ws.folders.filter((f) => f.startsWith("E:")),
    hasConversation: agentTalked.has(id) && setupOf(id).mode === "claude",
    agentProgram: mockAgent.missing ? null : "C:\\mock\\claude.exe",
  };
}

function syncAgentEnv(id: string, announce = true): void {
  if (!agentEnabled.has(id)) return;
  const st = agentStatusOf(id);
  agentEnv.set(id, { name: workspace(id).name, folders: st.folders });
  if (announce) void emit("agent-env-changed", { workspaceId: id });
}

function endSession(s: MockSession, code: number): void {
  if (!s.info.running) return;
  s.info.running = false;
  void emit("session-exit", { id: s.info.id, code });
}

function dropSessions(workspaceId: string): void {
  for (const [id, s] of sessions) {
    if (s.info.workspaceId !== workspaceId) continue;
    endSession(s, 1);
    sessions.delete(id);
  }
}

const handlers: Record<string, (a: Args) => unknown> = {
  get_config: () => structuredClone(config),
  create_workspace: (a) => {
    const name = String(a.name).trim();
    if (!name) throw new MockError("invalid", "Workspace 名稱不可為空");
    const id = `ws-${nextId++}`;
    config.workspaces.push({ id, name, folders: [], lastOpenedFile: null, openFiles: [], rightFiles: [], besideFile: null, activeSide: "", expanded: [] });
    config.activeWorkspaceId = id;
    return structuredClone(config);
  },
  rename_workspace: (a) => {
    workspace(String(a.id)).name = String(a.name).trim();
    syncAgentEnv(String(a.id));
    return structuredClone(config);
  },
  delete_workspace: (a) => {
    dropSessions(String(a.id));
    agentEnabled.delete(String(a.id));
    agentSetup.delete(String(a.id));
    agentTalked.delete(String(a.id));
    agentEnv.delete(String(a.id));
    config.workspaces = config.workspaces.filter((w) => w.id !== a.id);
    if (config.activeWorkspaceId === a.id) {
      config.activeWorkspaceId = config.workspaces[0]?.id ?? null;
    }
    return structuredClone(config);
  },
  set_active_workspace: (a) => {
    config.activeWorkspaceId = workspace(String(a.id)).id;
    return structuredClone(config);
  },
  add_folder: (a) => {
    const ws = workspace(String(a.id));
    const path = String(a.path);
    if (ws.folders.some((f) => pathKey(f) === pathKey(path))) {
      throw new MockError("invalid", "此資料夾已在 workspace 中");
    }
    ws.folders.push(path);
    syncAgentEnv(ws.id);
    return structuredClone(config);
  },
  remove_folder: (a) => {
    const ws = workspace(String(a.id));
    ws.folders = ws.folders.filter((f) => pathKey(f) !== pathKey(String(a.path)));
    syncAgentEnv(ws.id);
    return structuredClone(config);
  },
  save_ui_state: (a) => {
    const ws = workspace(String(a.id));
    ws.lastOpenedFile = (a.lastOpenedFile as string | null) ?? null;
    ws.openFiles = (a.openFiles as string[]) ?? [];
    ws.expanded = a.expanded as string[];
    ws.rightFiles = (a.rightFiles as string[]) ?? [];
    ws.besideFile = (a.besideFile as string | null) ?? null;
    ws.activeSide = String(a.activeSide ?? "");
    return null;
  },
  set_sidebar_collapsed: (a) => {
    config.sidebarCollapsed = Boolean(a.collapsed);
    return null;
  },
  set_split_ratio: (a) => {
    config.splitRatio = Math.min(0.8, Math.max(0.2, Number(a.ratio)));
    return null;
  },
  set_content_width: (a) => {
    config.contentWidth = String(a.width);
    return null;
  },
  set_theme: (a) => {
    config.theme = String(a.theme);
    return null;
  },
  scan_tree: (a) => workspace(String(a.id)).folders.map(buildTree),
  read_file: (a) => {
    const key = findKey(String(a.path));
    if (!key) throw new MockError("not_found", "檔案不存在");
    return { ...files.get(key)! };
  },
  write_file: (a) => {
    const path = String(a.path);
    const key = findKey(path) ?? path;
    const existing = files.get(key);
    const expected = a.expectedMtime as number | null;
    if (expected !== null && existing && existing.mtime !== expected) {
      throw new MockError("conflict", "檔案已被其他程式修改");
    }
    const mtime = ++clock;
    files.set(key, { content: String(a.content), mtime });
    return { mtime };
  },
  create_file: (a) => {
    const name = String(a.name).trim();
    if (!name) throw new MockError("invalid", "請輸入檔名");
    if (/[\\/:*?"<>|]/.test(name)) throw new MockError("invalid", '檔名不可包含 \\ / : * ? " < > |');
    const path = String(a.dir) + "\\" + (/\.(md|markdown)$/i.test(name) ? name : name + ".md");
    if (findKey(path)) throw new MockError("invalid", `「${basename(path)}」已經存在`);
    files.set(path, { content: "", mtime: ++clock });
    return path;
  },
  create_folder: (a) => {
    const name = String(a.name).trim();
    if (!name) throw new MockError("invalid", "請輸入檔名");
    if (/[\\/:*?"<>|]/.test(name)) throw new MockError("invalid", '檔名不可包含 \\ / : * ? " < > |');
    const path = String(a.dir) + "\\" + name;
    const lower = path.toLowerCase();
    const taken =
      findKey(path) !== undefined ||
      [...emptyDirs].some((d) => d.toLowerCase() === lower) ||
      [...files.keys()].some((f) => f.toLowerCase().startsWith(lower + "\\"));
    if (taken) throw new MockError("invalid", `「${name}」已經存在`);
    emptyDirs.add(path);
    return path;
  },
  rename_file: (a) => {
    const key = findKey(String(a.path));
    if (!key) throw new MockError("not_found", "檔案不存在");
    const name = String(a.name).trim();
    if (!name) throw new MockError("invalid", "請輸入檔名");
    if (/[\\/:*?"<>|]/.test(name)) throw new MockError("invalid", '檔名不可包含 \\ / : * ? " < > |');
    const ext = /\.(md|markdown)$/i.exec(key)?.[0] ?? ".md";
    const target =
      key.slice(0, key.length - basename(key).length) + (/\.(md|markdown)$/i.test(name) ? name : name + ext);
    if (target === key) return key;
    const taken = findKey(target);
    if (taken && taken !== key) throw new MockError("invalid", `「${basename(target)}」已經存在`);
    const file = files.get(key)!;
    files.delete(key);
    files.set(target, file);
    return target;
  },
  delete_file: (a) => {
    const key = findKey(String(a.path));
    if (!key) throw new MockError("not_found", "檔案不存在");
    files.delete(key);
    return null;
  },
  get_startup_file: () => null,
  open_url: (a) => {
    if (!/^https?:\/\//i.test(String(a.url))) throw new MockError("invalid", "只能開啟 http 或 https 的網址");
    openedUrls.push(String(a.url));
    return null;
  },
  reveal_path: (a) => {
    revealed.push(String(a.path));
    return null;
  },
  set_terminal_state: (a) => {
    config.terminalOpen = Boolean(a.open);
    if (a.size) config.terminalSize = a.size as AppConfig["terminalSize"];
    return null;
  },
  agent_status: (a) => agentStatusOf(String(a.workspaceId)),
  agent_enable: (a) => {
    const id = String(a.workspaceId);
    workspace(id);
    const setup = { ...setupOf(id) };
    if (a.mode != null) {
      if (a.mode !== "claude" && a.mode !== "generic") throw new MockError("invalid", "未知的 agent 類型");
      setup.mode = a.mode;
    }
    if (a.command != null) setup.command = String(a.command).trim();
    if (setup.mode === "claude") {
      setup.command = "";
      if (mockAgent.missing) {
        throw new MockError("not_found", "找不到 Claude Code。請先安裝並登入後再啟用 agent。");
      }
    }
    agentSetup.set(id, setup);
    agentEnabled.add(id);
    syncAgentEnv(id, false);
    return agentStatusOf(id);
  },
  agent_reset: (a) => {
    const id = String(a.workspaceId);
    dropSessions(id);
    agentEnabled.add(id);
    syncAgentEnv(id, false);
    return agentStatusOf(id);
  },
  session_start: (a) => {
    const workspaceId = String(a.workspaceId);
    const channel = a.onOutput as { onmessage: (data: number[]) => void };
    const out = (text: string) => channel.onmessage([...new TextEncoder().encode(text)]);
    const running = [...sessions.values()].find(
      (s) => s.info.workspaceId === workspaceId && s.info.running,
    );
    if (running) {
      // Re-attached: replay what was shown, then carry on with the new view.
      running.out = out;
      out(running.shown);
      return { ...running.info };
    }
    const kind = String(a.kind) as SessionInfo["kind"];
    const setup = setupOf(workspaceId);
    const generic = kind === "agent" && setup.mode === "generic";
    if (kind === "agent" && !generic && mockAgent.missing) {
      throw new MockError("not_found", "找不到 Claude Code。請先安裝並登入後再啟用 agent。");
    }
    const status = agentStatusOf(workspaceId);
    if (kind === "agent") {
      agentEnabled.add(workspaceId);
      syncAgentEnv(workspaceId, false);
    }
    const cwd = kind === "custom" ? String(a.cwd) : status.dir;
    for (const [id, s] of sessions) if (s.info.workspaceId === workspaceId) sessions.delete(id);
    const session: MockSession = {
      info: { id: `s-${nextSession++}`, workspaceId, kind, cwd, restricted: kind === "agent" && !generic, running: true },
      out,
      shown: "",
      line: "",
    };
    sessions.set(session.info.id, session);
    const say = (text: string) => {
      session.shown += text;
      session.out(text);
    };
    Object.assign(session, { say });
    const folders = agentEnv.get(workspaceId)?.folders ?? [];
    const mode = kind === "agent" && Boolean(a.resume) && agentTalked.has(workspaceId) ? "continued" : "new";
    if (kind === "agent" && !generic) agentTalked.add(workspaceId);
    queueMicrotask(() =>
      say(
        generic
          ? `[mock generic agent] command=${setup.command || "(none)"}\r\nfolders=${folders.join(";")}\r\n> `
          : kind === "agent"
          ? // Like Claude Code, the agent takes pasted text in one piece.
            `\x1b[?2004h[mock agent ${mode}] workspace=${workspace(workspaceId).name}\r\nfolders=${folders.join(";")}\r\n> `
          : `[mock shell] ${cwd}\r\nPS> `,
      ),
    );
    return { ...session.info };
  },
  session_write: (a) => {
    const s = sessions.get(String(a.id)) as (MockSession & { say?: (t: string) => void }) | undefined;
    if (!s || !s.info.running) return null;
    const data = String(a.data);
    const paste = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(data);
    if (paste) {
      // A paste stays in the input line, line breaks and all, until Enter.
      s.line += paste[1];
      s.say?.(`[pasted ${paste[1].split("\r").length} lines]`);
      return null;
    }
    for (const ch of data) {
      if (ch === "\r") {
        const line = s.line;
        s.line = "";
        if (line.trim() === "exit") {
          s.say?.("\r\n");
          endSession(s, 0);
          return null;
        }
        s.say?.(`\r\nyou said: ${line.replace(/\r/g, " ⏎ ")}\r\n> `);
      } else {
        s.line += ch;
        s.say?.(ch);
      }
    }
    return null;
  },
  session_resize: () => null,
  session_kill: (a) => {
    const s = sessions.get(String(a.id));
    if (s) endSession(s, 1);
    return null;
  },
  session_list: () => [...sessions.values()].map((s) => ({ ...s.info })),
  "plugin:dialog|open": () => {
    const ws = config.workspaces.find((w) => w.id === config.activeWorkspaceId);
    const next = foldersToOffer.find((f) => !ws?.folders.includes(f));
    return next ? [next] : null;
  },
  // Always answers with the confirming button's label.
  "plugin:dialog|message": (a) => {
    const labels = JSON.stringify(a.buttons ?? "").match(/"([^"]+)"/g) ?? [];
    const custom = labels.map((l) => l.slice(1, -1)).filter((l) => !/^(ok|cancel|OkCancelCustom|OkCustom|YesNo|OkCancel|Ok)$/.test(l));
    return custom[0] ?? "Yes";
  },
};

export function installMockBackend(): void {
  mockWindows("main");
  mockConvertFileSrc("windows");
  mockIPC(
    (cmd, payload) => {
      const handler = handlers[cmd];
      if (!handler) return null;
      try {
        return handler((payload ?? {}) as Args);
      } catch (e) {
        if (e instanceof MockError) throw { kind: e.kind, message: e.message };
        throw e;
      }
    },
    { shouldMockEvents: true },
  );

  // Hooks for trying out external-change behaviour from the browser console.
  Object.assign(window, {
    __mock: {
      files,
      sample: SAMPLE,
      agent: mockAgent,
      openedUrls,
      revealed,
      agentEnv,
      agentSetup,
      externalEdit(path: string, content: string) {
        const key = findKey(path) ?? path;
        const created = !files.has(key);
        files.set(key, { content, mtime: ++clock });
        if (created) void emit("tree-changed");
        void emit("file-changed", { path: key });
      },
      externalDelete(path: string) {
        const key = findKey(path);
        if (key) files.delete(key);
        void emit("tree-changed");
      },
    },
  });
}
