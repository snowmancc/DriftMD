import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { DiffView } from "./components/DiffView";
import { EditorPane } from "./components/EditorPane";
import { FileTree } from "./components/FileTree";
import { NewWorkspaceDialog } from "./components/NewWorkspaceDialog";
import { TabBar } from "./components/TabBar";
import { ViewPane } from "./components/ViewPane";
import { VideoDialog } from "./components/VideoDialog";
import { isView, OVERVIEW, TOPIC_GRAPH } from "./lib/views";
import { TerminalDock } from "./components/TerminalDock";
import { WorkspaceSwitcher } from "./components/WorkspaceSwitcher";
import { nextWidthSetting, WIDTH_LABEL, widthSetting } from "./lib/contentWidth";
import { basename, countFiles } from "./lib/paths";
import { allTabs, activeId, clampSplit, findTab, focusedTab, isSplit } from "./lib/split";
import { nextThemeSetting, resolveTheme, THEME_LABEL, themeSetting } from "./lib/theme";
import { activeWorkspace, useStore } from "./state/store";
import { TopicWatcher } from "./state/topic";
import { remindToIntegrate } from "./components/Learning";
import { ChangeNotice } from "./components/ChangeNotice";
import { PlanDialog } from "./components/PlanDialog";
import "./App.css";

async function pickFolder(): Promise<void> {
  const picked = await open({ directory: true, multiple: true, title: "選擇要加入的資料夾" });
  if (!picked) return;
  for (const path of Array.isArray(picked) ? picked : [picked]) {
    await useStore.getState().addFolder(path);
  }
}

function Welcome() {
  const createWorkspace = useStore((s) => s.createWorkspace);
  const [name, setName] = useState("");
  const [topic, setTopic] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void createWorkspace(name);
  };
  return (
    <div className="empty-state">
      <h1>建立你的第一個 workspace</h1>
      <p>Workspace 是一組資料夾。裡面的 Markdown 文件會列在左側，點一下就能閱讀與編輯。</p>
      <form className="welcome-form" onSubmit={submit}>
        <input
          autoFocus
          placeholder="例如：工作筆記"
          aria-label="Workspace 名稱"
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
        />
        <button type="submit" className="primary" disabled={!name.trim()}>
          建立
        </button>
      </form>
      <p>
        想圍繞一個主題和 agent 一起學？
        <button className="link-button" onClick={() => setTopic(true)}>
          建立學習主題…
        </button>
      </p>
      {topic && <NewWorkspaceDialog initialKind="topic" close={() => setTopic(false)} />}
    </div>
  );
}

const THEME_ICON = { system: "◐", light: "☀", dark: "☾" } as const;

function ThemeButton() {
  const setting = themeSetting(useStore((s) => s.config.theme));
  const setTheme = useStore((s) => s.setTheme);
  const next = nextThemeSetting(setting);
  return (
    <button
      className="theme-button"
      onClick={() => setTheme(next)}
      title={`外觀：${THEME_LABEL[setting]}（按一下改為${THEME_LABEL[next]}）`}
      aria-label={`外觀：${THEME_LABEL[setting]}`}
    >
      <span aria-hidden="true">{THEME_ICON[setting]}</span>
      {THEME_LABEL[setting]}
    </button>
  );
}

function WidthButton() {
  const setting = widthSetting(useStore((s) => s.config.contentWidth));
  const setContentWidth = useStore((s) => s.setContentWidth);
  const next = nextWidthSetting(setting);
  return (
    <button
      className="width-button"
      onClick={() => setContentWidth(next)}
      title={`內文寬度：${WIDTH_LABEL[setting]}（按一下改為${WIDTH_LABEL[next]}）`}
      aria-label={`內文寬度：${WIDTH_LABEL[setting]}`}
    >
      <span aria-hidden="true">↔</span>
      {WIDTH_LABEL[setting]}
    </button>
  );
}

/**
 * The tab groups: one, or two side by side with a draggable divider. Tab bars
 * and documents are all direct children, placed by the grid, so a document
 * keeps its editor when its tab moves to the other group.
 */
function Groups({ split, children }: { split: boolean; children: ReactNode }) {
  const dropSide = useStore((s) => s.dropSide);
  const saved = clampSplit(useStore((s) => s.config.splitRatio));
  const setSplitRatio = useStore((s) => s.setSplitRatio);
  const ref = useRef<HTMLDivElement>(null);
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const ratio = dragRatio ?? saved;

  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault();
    let latest = ratio;
    const move = (ev: PointerEvent) => {
      const box = ref.current?.getBoundingClientRect();
      if (!box || box.width === 0) return;
      latest = clampSplit((ev.clientX - box.left) / box.width);
      setDragRatio(latest);
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      setDragRatio(null);
      setSplitRatio(latest);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
  };

  return (
    <div
      ref={ref}
      className={`groups${split ? " is-split" : ""}${dragRatio !== null ? " is-resizing" : ""}`}
      style={{ "--split": ratio } as CSSProperties}
    >
      {children}
      {split && (
        <div
          className="pane-divider"
          role="separator"
          aria-orientation="vertical"
          aria-label="調整左右兩組的寬度"
          aria-valuenow={Math.round(ratio * 100)}
          aria-valuemin={20}
          aria-valuemax={80}
          tabIndex={0}
          title="拖曳調整寬度，按兩下平分"
          onPointerDown={startDrag}
          onDoubleClick={() => setSplitRatio(0.5)}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") setSplitRatio(ratio - 0.02);
            else if (e.key === "ArrowRight") setSplitRatio(ratio + 0.02);
          }}
        />
      )}
      {dropSide && <div className={`drop-hint is-${split ? dropSide : "half"}`} aria-hidden="true" />}
    </div>
  );
}

function Sidebar() {
  const config = useStore((s) => s.config);
  const tree = useStore((s) => s.tree);
  const treeLoading = useStore((s) => s.treeLoading);
  const ws = activeWorkspace(config);

  return (
    <aside className="sidebar">
      <WorkspaceSwitcher />
      {ws?.topic && (
        <nav className="topic-links" aria-label="學習主題">
          <button onClick={() => void useStore.getState().openFile(OVERVIEW)}>主題總覽</button>
          <button onClick={() => void useStore.getState().openFile(TOPIC_GRAPH)}>全貌圖</button>
        </nav>
      )}
      <div className="sidebar-body">
        {ws && ws.folders.length === 0 && (
          <p className="sidebar-hint">這個 workspace 還沒有資料夾。</p>
        )}
        {ws && ws.folders.length > 0 && tree.length === 0 && treeLoading && (
          <p className="sidebar-hint">掃描中…</p>
        )}
        <FileTree />
      </div>
      {ws && (
        <footer className="sidebar-footer">
          <button onClick={() => void pickFolder()}>＋ 加入資料夾</button>
          {tree.length > 0 && (
            <span className="muted" title={`${countFiles(tree)} 份文件`}>
              {countFiles(tree)} 份
            </span>
          )}
          <WidthButton />
          <ThemeButton />
        </footer>
      )}
    </aside>
  );
}

export default function App() {
  const ready = useStore((s) => s.ready);
  const config = useStore((s) => s.config);
  const activePath = useStore((s) => s.activePath);
  const layout = useStore((s) => s.layout);
  const comparing = useStore((s) => s.comparing);
  const twoGroups = isSplit(layout);
  // Comparing needs two groups; without them it is simply over.
  useEffect(() => {
    if (!twoGroups && comparing) useStore.getState().setComparing(false);
  }, [twoGroups, comparing]);
  const error = useStore((s) => s.error);
  const setError = useStore((s) => s.setError);
  const toggleSidebar = useStore((s) => s.toggleSidebar);

  useEffect(() => {
    const store = useStore.getState();
    void store.init();

    const unlistenTree = listen("tree-changed", () => void useStore.getState().reloadTree());
    const unlistenOpen = listen<{ path: string }>("open-file", (event) => {
      void useStore.getState().openExternal(event.payload.path);
    });
    // Save pending edits before the window goes away.
    // A save that fails or never finishes must not leave the window impossible
    // to close: after a short wait, say what is unsaved and let the user decide.
    const unlistenClose = getCurrentWindow().onCloseRequested(async (event) => {
      // A stretch of learning not integrated yet: the agent ends with the window.
      if (!(await remindToIntegrate())) {
        event.preventDefault();
        return;
      }
      const finished = await Promise.race([
        useStore.getState().flushAll().then(
          () => true,
          () => false,
        ),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5000)),
      ]);
      const closing = useStore.getState();
      const unsaved = [
        ...new Set(
          Object.entries(closing.docStatus)
            .filter(([, status]) => status !== "saved")
            .map(([id]) => findTab(closing.layout, id)?.tab.path)
            .filter((path): path is string => path !== undefined)
            .map((path) => basename(path)),
        ),
      ];
      if (finished && unsaved.length === 0) return;
      const names = unsaved.length > 0 ? unsaved.join("\n") : "（儲存沒有完成）";
      const leave = await ask(`以下文件的變更尚未儲存：\n${names}\n\n仍要關閉嗎？`, {
        title: "尚未儲存",
        kind: "warning",
        okLabel: "仍要關閉",
        cancelLabel: "取消",
      }).catch(() => true);
      if (!leave) event.preventDefault();
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      const state = useStore.getState();
      if (e.key === "`" && !e.shiftKey) {
        e.preventDefault();
        if (!state.config.terminalOpen) state.setTerminal(true);
        else void remindToIntegrate().then((go) => go && useStore.getState().setTerminal(false));
        return;
      }
      // Inside the terminal these keys belong to the program running there.
      if (e.target instanceof Element && e.target.closest(".terminal-dock")) return;
      if (key === "b" && e.shiftKey) {
        e.preventDefault();
        state.toggleSidebar();
      } else if (key === "s") {
        e.preventDefault();
        void state.flushAll();
      } else if (key === "w") {
        e.preventDefault();
        const current = focusedTab(state.layout);
        if (current) void state.closeTab(current.id);
      } else if (e.shiftKey && (e.key === "PageUp" || e.key === "PageDown")) {
        // Move the current tab one place left or right.
        e.preventDefault();
        const current = focusedTab(state.layout);
        const at = current ? findTab(state.layout, current.id) : null;
        if (at) state.moveTab(at.tab.id, at.side, at.index + (e.key === "PageUp" ? -1 : 1));
      } else if (e.key === "\\") {
        // A second group showing the current document too, or back to one group.
        e.preventDefault();
        const current = focusedTab(state.layout);
        if (isSplit(state.layout)) void state.joinGroups();
        else if (current) state.openBeside(current.id);
      } else if (key === "d" && e.shiftKey) {
        e.preventDefault();
        if (isSplit(state.layout)) state.setComparing(!state.comparing);
      } else if (e.key === "Tab") {
        e.preventDefault();
        state.cycleTab(e.shiftKey ? -1 : 1);
      }
    };
    // While Ctrl is held, links show that they can be followed.
    const markCtrl = (e: KeyboardEvent) =>
      document.documentElement.classList.toggle("ctrl-down", e.ctrlKey || e.metaKey);
    const clearCtrl = () => document.documentElement.classList.remove("ctrl-down");
    window.addEventListener("keydown", markCtrl);
    window.addEventListener("keyup", markCtrl);
    window.addEventListener("blur", clearCtrl);
    // Capture phase: the editor would otherwise use Ctrl+Tab itself.
    window.addEventListener("keydown", onKeyDown, true);

    return () => {
      void unlistenTree.then((off) => off());
      void unlistenOpen.then((off) => off());
      void unlistenClose.then((off) => off());
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keydown", markCtrl);
      window.removeEventListener("keyup", markCtrl);
      window.removeEventListener("blur", clearCtrl);
    };
  }, []);

  useEffect(() => {
    void getCurrentWindow()
      .setTitle(activePath ? `${basename(activePath)} — DriftMD` : "DriftMD")
      .catch(() => {});
  }, [activePath]);

  // Apply the light/dark setting, following the system when asked to.
  const theme = themeSetting(config.theme);
  useEffect(() => {
    if (!ready) return;
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      document.documentElement.dataset.theme = resolveTheme(theme, system.matches);
    };
    apply();
    // Title bar and native dialogs follow too; null hands control back to the system.
    void getCurrentWindow()
      .setTheme(theme === "system" ? null : theme)
      .catch(() => {});
    system.addEventListener("change", apply);
    return () => system.removeEventListener("change", apply);
  }, [theme, ready]);

  const contentWidth = widthSetting(config.contentWidth);
  useEffect(() => {
    document.documentElement.dataset.width = contentWidth;
  }, [contentWidth]);

  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(null), 6000);
    return () => clearTimeout(timer);
  }, [error, setError]);

  if (!ready) return null;

  const hasWorkspace = config.workspaces.length > 0;
  const showSidebar = hasWorkspace && !config.sidebarCollapsed;
  const ws = activeWorkspace(config);
  const hasTabs = allTabs(layout).length > 0;
  const split = isSplit(layout);

  return (
    <div className="app">
      {showSidebar && <Sidebar />}
      <main className="main">
        {hasWorkspace && (
          <button
            className="sidebar-toggle"
            onClick={toggleSidebar}
            title={`${config.sidebarCollapsed ? "顯示" : "隱藏"}側欄 (Ctrl+Shift+B)`}
            aria-label={config.sidebarCollapsed ? "顯示側欄" : "隱藏側欄"}
          >
            {config.sidebarCollapsed ? "»" : "«"}
          </button>
        )}
        {hasTabs && (
          <Groups split={split}>
            <TabBar side="left" />
            {split && <TabBar side="right" />}
            {(["left", "right"] as const).flatMap((side) =>
              (side === "left" ? layout.left : layout.right).map((tab) => {
                const shown = tab.id === activeId(layout, side);
                if (isView(tab.path)) {
                  return (
                    <ViewPane
                      key={tab.id}
                      tab={tab}
                      shown={shown}
                      side={side}
                      focused={shown && layout.focus === side}
                    />
                  );
                }
                return (
                  // A tab keeps its editor when it moves, and when its document is renamed.
                  <EditorPane
                    key={tab.id}
                    tab={tab}
                    shown={shown}
                    side={side}
                    focused={shown && layout.focus === side}
                  />
                );
              }),
            )}
            {split && comparing && <DiffView />}
          </Groups>
        )}
        {hasTabs ? null : !hasWorkspace ? (
          <Welcome />
        ) : ws && ws.folders.length === 0 ? (
          <div className="empty-state">
            <h1>加入資料夾</h1>
            <p>把放筆記的資料夾加入「{ws.name}」，裡面的 Markdown 文件就會出現在左側。</p>
            <button className="primary" onClick={() => void pickFolder()}>
              加入資料夾
            </button>
          </div>
        ) : (
          <div className="empty-state">
            <p className="muted">從左側選一份文件開始閱讀。</p>
          </div>
        )}
      </main>
      {hasWorkspace && <TerminalDock />}
      <TopicWatcher />
      <VideoDialog />
      {hasWorkspace && <PlanDialog />}
      <div className="toasts">
        <ChangeNotice />
        {error && (
          <div className="toast" role="alert">
            <span>{error}</span>
            <button aria-label="關閉" onClick={() => setError(null)}>
              ×
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
