/**
 * Development only: an in-memory stand-in for the Rust backend so the UI can
 * be opened in a plain browser (`npm run dev`, then http://localhost:1420).
 * Never loaded inside the real app or in production builds.
 */
import { emit } from "@tauri-apps/api/event";
import { mockConvertFileSrc, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type { AgentStatus, AppConfig, SessionInfo, TreeNode, Workspace } from "../lib/api";
import { linkTo } from "../lib/links";
import { basename, isInside, movedPath, pathKey, resolveLocalImage, samePath } from "../lib/paths";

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
/** When each file was last written, in real time (ms), for checks that compare with the clock. */
const wallTimes = new Map<string, number>();

/** Answers for the next folder pickers, in order, before the usual ones. */
const nextPicks: string[] = [];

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
/** The text of every native dialog shown, for checking what was asked. */
const dialogs: string[] = [];
/** Files that are not Markdown in a folder (by lowercase path), which the tree does not show. */
const mockOtherFiles = new Map<string, number>();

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
    learning: Boolean(ws.topic),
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

/**
 * A simple stand-in for the backend's link update after `from` was renamed
 * to `to`: inline links whose target moved get the new relative address.
 */
function relinkMock(from: string, to: string): { updated: { path: string; links: number; names: number }[]; failed: string[] } {
  const updated: { path: string; links: number; names: number }[] = [];
  for (const [path, file] of files) {
    const before = movedPath(path, to, from) ?? path;
    let changed = 0;
    const relinkPart = (part: string) =>
      part.replace(/\]\(([^)\s]+)\)/g, (whole, address: string) => {
        if (/^[a-z][a-z0-9+.-]+:/i.test(address) || address.startsWith("#")) return whole;
        const hash = address.indexOf("#");
        const anchor = hash < 0 ? "" : address.slice(hash);
        const target = resolveLocalImage(address, before);
        const moved = target && movedPath(target, from, to);
        if (!moved) return whole;
        let next = linkTo(moved, path);
        if (address.startsWith("./") && !next.startsWith("..")) next = `./${next}`;
        if (decodeURIComponent(next + anchor) === decodeURIComponent(address)) return whole;
        changed += 1;
        return `](${next}${anchor})`;
      });
    // Code spans are left alone.
    const content = file.content
      .split(/(`[^`\n]*`)/)
      .map((part) => (part.startsWith("`") ? part : relinkPart(part)))
      .join("");
    if (changed > 0) {
      lastEdits.set(path, { before: file.content, after: content });
      files.set(path, { content, mtime: ++clock });
      updated.push({ path, links: changed, names: 0 });
    }
  }
  for (const { path } of updated) void emit("file-changed", { path });
  return { updated, failed: [] };
}

/** The last rename, for taking it back: what moved, and documents it rewrote. */
let lastChange: { id: string; from: string; to: string } | null = null;
const lastEdits = new Map<string, { before: string; after: string }>();
let nextChange = 1;

/** Start recording a rename; returns its id. */
function beginChange(from: string, to: string): string {
  lastEdits.clear();
  lastChange = { id: String(nextChange++), from, to };
  return lastChange.id;
}

function forgetChange(): void {
  lastChange = null;
  lastEdits.clear();
}

/** Move every file and empty folder inside `from` to `to`. */
function moveAll(from: string, to: string): void {
  for (const key of [...files.keys()]) {
    const moved = movedPath(key, from, to);
    if (moved) {
      const file = files.get(key)!;
      files.delete(key);
      files.set(moved, file);
    }
  }
  for (const dir of [...emptyDirs]) {
    const moved = movedPath(dir, from, to);
    if (moved) {
      emptyDirs.delete(dir);
      emptyDirs.add(moved);
    }
  }
}

/** The id in a YouTube address, refusing what the backend refuses. */
function mockVideoId(url: string): string {
  if (/youtube\.com\/playlist/.test(url)) {
    throw new MockError("invalid", "這是播放清單的網址。目前一次只支援一支影片，請貼上單一影片的網址。");
  }
  const match = /(?:[?&]v=|youtu\.be\/|\/shorts\/)([\w-]{11})/.exec(url);
  if (!match) throw new MockError("invalid", "無法辨識這個網址。請貼上 YouTube 影片的網址，例如 https://www.youtube.com/watch?v=…");
  return match[1];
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
  recreate_topic_map: (a) => {
    const ws = workspace(String(a.workspaceId));
    if (!ws.topic) throw new MockError("invalid", "這個 workspace 不是學習主題");
    const map = `${ws.topic}\\主題地圖.md`;
    if (findKey(map)) throw new MockError("invalid", "主題地圖已經存在");
    const content = [
      "---", "類型: 學習主題", `主題: ${ws.name}`, "學習目標:", `模式: ${String(a.mode)}`, `建立日期: ${String(a.created)}`, "---", "",
      `# ${ws.name}`, "", "## 學習目標", "", "（還沒寫下學習目標。用一句話寫在這裡，也寫進檔案開頭的「學習目標」。）", "",
      "## 概念索引", "", "## 待解問題", "",
    ].join("\n");
    files.set(map, { content, mtime: ++clock });
    void emit("tree-changed");
    return map;
  },
  create_topic: (a) => {
    const name = String(a.name).trim();
    if (!name) throw new MockError("invalid", "請輸入主題名稱");
    if (!String(a.goal).trim()) throw new MockError("invalid", "請用一句話寫下學習目標");
    const mode = String(a.mode);
    if (mode !== "精熟" && mode !== "探索") throw new MockError("invalid", "學習模式只能是「精熟」或「探索」");
    let dir: string;
    if (a.parent) {
      dir = `${String(a.parent)}\\${name}`;
      const taken = [...files.keys()].some((f) => isInside(f, dir)) || [...emptyDirs].some((d) => isInside(d, dir));
      if (taken) throw new MockError("invalid", `「${name}」已經存在。要沿用它，請改選「使用既有的資料夾」`);
    } else if (a.folder) {
      dir = String(a.folder);
    } else throw new MockError("invalid", "請選擇主題資料夾的位置");
    for (const sub of ["來源", "概念", "學習日誌", "藍圖"]) {
      const path = `${dir}\\${sub}`;
      if (![...files.keys()].some((f) => isInside(f, path))) emptyDirs.add(path);
    }
    const map = `${dir}\\主題地圖.md`;
    if (!findKey(map)) {
      const mastery = mode === "精熟";
      const date = mastery && String(a.targetDate) ? String(a.targetDate) : "";
      const scope = mastery ? String(a.scope).trim() : "";
      const content = [
        "---",
        "類型: 學習主題",
        `主題: ${name}`,
        `學習目標: ${String(a.goal).trim()}`,
        `模式: ${mode}`,
        ...(date ? [`目標日期: ${date}`] : []),
        `建立日期: ${String(a.created)}`,
        "---",
        "",
        `# ${name}`,
        "",
        "## 學習目標",
        "",
        String(a.goal).trim(),
        "",
        "- 目前模式：寫在檔案開頭的「模式」（精熟／探索），可以隨時切換。",
        ...(date ? [`- 目標日期：${date}`] : []),
        ...(scope ? ["", "## 範圍", "", scope] : []),
        "",
        "## 概念索引",
        "",
        "這裡列出所有概念筆記的連結，依子主題分組（每個分組一個「###」小標題）。",
        "",
        "## 待解問題",
        "",
        "這裡列出還沒弄懂、還沒研究的問題（核取清單），解決後打勾並連到答案所在的筆記。",
        "",
      ].join("\n");
      files.set(map, { content, mtime: ++clock });
    }
    const id = `ws-${nextId++}`;
    config.workspaces.push({ id, name, folders: [dir], lastOpenedFile: null, openFiles: [], rightFiles: [], besideFile: null, activeSide: "", expanded: [], topic: dir });
    config.activeWorkspaceId = id;
    return { config: structuredClone(config), map };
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
    // Without its topic folder, a learning topic is an ordinary workspace again.
    if (ws.topic && pathKey(ws.topic) === pathKey(String(a.path))) delete ws.topic;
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
    wallTimes.set(key, Date.now());
    return { mtime };
  },
  create_file: (a) => {
    forgetChange();
    // A fixed folder of a topic that went missing comes back.
    const dir = String(a.dir);
    const topicOf = config.workspaces.find((w) => w.topic && samePath(dir.replace(/[\\/][^\\/]+$/, ""), w.topic));
    if (topicOf && ["來源", "概念", "學習日誌", "藍圖"].includes(basename(dir))) emptyDirs.delete(dir);
    const name = String(a.name).trim();
    if (!name) throw new MockError("invalid", "請輸入檔名");
    if (/[\\/:*?"<>|]/.test(name)) throw new MockError("invalid", '檔名不可包含 \\ / : * ? " < > |');
    const path = String(a.dir) + "\\" + (/\.(md|markdown)$/i.test(name) ? name : name + ".md");
    if (findKey(path)) throw new MockError("invalid", `「${basename(path)}」已經存在`);
    files.set(path, { content: "", mtime: ++clock });
    return path;
  },
  create_folder: (a) => {
    forgetChange();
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
    if (target === key) return { path: key, moves: [], updated: [], failed: [], changeId: null };
    const taken = findKey(target);
    if (taken && taken !== key) throw new MockError("invalid", `「${basename(target)}」已經存在`);
    const file = files.get(key)!;
    files.delete(key);
    files.set(target, file);
    const changeId = beginChange(key, target);
    return { path: target, moves: [[key, target]], changeId, ...relinkMock(key, target) };
  },
  rename_folder: (a) => {
    const path = String(a.path);
    const name = String(a.name).trim();
    if (!name) throw new MockError("invalid", "請輸入檔名");
    if (/[\\/:*?"<>|]/.test(name)) throw new MockError("invalid", '檔名不可包含 \\ / : * ? " < > |');
    if (config.workspaces.some((w) => w.folders.some((f) => samePath(f, path)))) {
      throw new MockError("forbidden", "加入 workspace 的資料夾本身不能在這裡改名或刪除");
    }
    const target = path.slice(0, path.length - basename(path).length) + name;
    if (target === path) return { path, moves: [], updated: [], failed: [], changeId: null };
    const caseOnly = target.toLowerCase() === path.toLowerCase();
    const taken =
      findKey(target) !== undefined ||
      [...emptyDirs].some((d) => samePath(d, target)) ||
      [...files.keys()].some((f) => isInside(f, target));
    if (taken && !caseOnly) throw new MockError("invalid", `「${name}」已經存在`);
    moveAll(path, target);
    const changeId = beginChange(path, target);
    return { path: target, moves: [[path, target]], changeId, ...relinkMock(path, target) };
  },
  undo_change: (a) => {
    if (!lastChange || lastChange.id !== String(a.id)) {
      throw new MockError("invalid", "這個變更已經不能復原：之後又做了其他檔案操作");
    }
    const { from, to } = lastChange;
    const edits = new Map(lastEdits);
    forgetChange();
    moveAll(to, from);
    const updated: { path: string; links: number; names: number }[] = [];
    for (const [path, edit] of edits) {
      const now = movedPath(path, to, from) ?? path;
      const file = files.get(now);
      if (file && file.content === edit.after) {
        files.set(now, { content: edit.before, mtime: ++clock });
        updated.push({ path: now, links: 1, names: 0 });
        void emit("file-changed", { path: now });
      }
    }
    return { moves: [[to, from]], updated, failed: [], problems: [] };
  },
  folder_report: (a) => {
    const dir = String(a.path);
    const inside = [...files.keys()].filter((f) => isInside(f, dir));
    const incoming = [...files.entries()]
      .filter(([path, f]) => !isInside(path, dir) && /\]\(([^)\s]+)\)/.test(f.content))
      .filter(([path, f]) =>
        [...f.content.matchAll(/\]\(([^)\s#]+)/g)].some((m) => {
          const target = resolveLocalImage(m[1], path);
          return target !== null && isInside(target, dir);
        }),
      )
      .map(([path]) => path);
    return { documents: inside.length, others: mockOtherFiles.get(dir.toLowerCase()) ?? 0, incoming };
  },
  plan_stamp: () => null,
  plan_read: () => null,
  plan_dismiss: () => null,
  topic_changes: (a) => {
    const folder = String(a.folder);
    const journal = `${folder}\\學習日誌`;
    let latestNote = 0;
    let latestJournal = 0;
    for (const path of files.keys()) {
      if (!isInside(path, folder)) continue;
      const time = wallTimes.get(path) ?? 1;
      if (isInside(path, journal)) latestJournal = Math.max(latestJournal, time);
      else latestNote = Math.max(latestNote, time);
    }
    return { latestNote, latestJournal };
  },
  youtube_existing: (a) => {
    const id = mockVideoId(String(a.url));
    const ws = workspace(String(a.workspaceId));
    const existing = [...files.entries()]
      .filter(([path, f]) => ws.folders.some((root) => isInside(path, root)) && /^---[\s\S]*?\n出處: .*/.test(f.content) && f.content.split("\n---")[0].includes(id))
      .map(([path]) => path);
    return { id, existing };
  },
  youtube_prepare: (a) => {
    const id = mockVideoId(String(a.url));
    if (id === "offline0000") throw new MockError("io", "無法連線到 YouTube：找不到伺服器，請確認網路連線");
    const base = { id, url: `https://www.youtube.com/watch?v=${id}`, tracks: [] as unknown[] };
    if (id === "nocaption00") {
      return { video: { ...base, title: "沒有字幕的影片", channel: "某頻道", lengthSeconds: 300, problem: "這支影片沒有任何字幕（包括自動字幕）", track: null }, note: null };
    }
    const track = { language: "en", name: "English", auto: false };
    const title = "Caching: How it Works?";
    let note = `${String(a.dir)}\\Caching How it Works.md`;
    for (let n = 2; findKey(note); n++) note = `${String(a.dir)}\\Caching How it Works (${n}).md`;
    const stamp = (s: number) => `[${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}](https://www.youtube.com/watch?v=${id}&t=${s}s)`;
    const content = [
      "---", "類型: 影片", `出處: https://www.youtube.com/watch?v=${id}`, `標題: ${title}`, "頻道: Tech Talks", "長度: 40:00",
      "字幕語言: en", "字幕種類: 上傳", `取得日期: ${String(a.today)}`, "---", "", `# ${title}`, "",
      `Tech Talks・40:00・[在 YouTube 觀看](https://www.youtube.com/watch?v=${id})`, "",
      "## 摘要", "", "（agent 整理中…）", "", "## 重點", "", "（agent 整理中…）", "", "## 影片提到的資源", "", "（agent 整理中…）", "",
      "## 逐字稿", "", "以下是影片的字幕原文（English，上傳者提供），未經改寫或翻譯。", "",
      `${stamp(0)} Welcome to this talk about caching.`, "", `${stamp(1122)} A cache keeps data close to where it is used.`, "",
    ].join("\n");
    files.set(note, { content, mtime: ++clock });
    wallTimes.set(note, Date.now());
    return { video: { ...base, title, channel: "Tech Talks", lengthSeconds: 2400, problem: null, track }, note };
  },
  delete_folder: (a) => {
    forgetChange();
    const path = String(a.path);
    if (config.workspaces.some((w) => w.folders.some((f) => samePath(f, path)))) {
      throw new MockError("forbidden", "加入 workspace 的資料夾本身不能在這裡改名或刪除");
    }
    for (const key of [...files.keys()]) if (isInside(key, path)) files.delete(key);
    for (const dir of [...emptyDirs]) if (isInside(dir, path)) emptyDirs.delete(dir);
    return null;
  },
  delete_file: (a) => {
    forgetChange();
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
    if (nextPicks.length > 0) return [nextPicks.shift()];
    const ws = config.workspaces.find((w) => w.id === config.activeWorkspaceId);
    const next = foldersToOffer.find((f) => !ws?.folders.includes(f));
    return next ? [next] : null;
  },
  // Always answers with the confirming button's label.
  "plugin:dialog|message": (a) => {
    dialogs.push(String(a.message ?? ""));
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
      nextPicks,
      otherFiles: mockOtherFiles,
      dialogs,
      externalEdit(path: string, content: string) {
        const key = findKey(path) ?? path;
        const created = !files.has(key);
        files.set(key, { content, mtime: ++clock });
        wallTimes.set(key, Date.now());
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
