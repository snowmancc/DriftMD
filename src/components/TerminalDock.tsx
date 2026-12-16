import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { listen } from "@tauri-apps/api/event";
import { ask, open } from "@tauri-apps/plugin-dialog";
import type { AgentMode, AgentStatus, SessionInfo, TerminalSize } from "../lib/api";
import { focusTerminal, mountTerminal } from "../lib/terminals";
import { clampSize, DEFAULT_SIZE } from "../lib/terminalSize";
import { activeWorkspace, useStore } from "../state/store";
import { useTerminal } from "../state/terminal";
import { LearningBar, remindToIntegrate } from "./Learning";
import { defaultVideoFolder, useVideoDialog } from "./VideoDialog";


function TerminalView({ workspaceId }: { workspaceId: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    return mountTerminal(workspaceId, ref.current);
  }, [workspaceId]);
  return <div className="terminal-view" ref={ref} />;
}

function AgentSetup({
  status,
  workspaceName,
  busy,
  choosing,
  onChoose,
  onStart,
  onShell,
  onCustom,
  onRecheck,
}: {
  status: AgentStatus | undefined;
  workspaceName: string;
  busy: boolean;
  /** The user asked to change what kind of agent the environment is for. */
  choosing: boolean;
  onChoose: (choosing: boolean) => void;
  /**
   * Start the agent; `resume` continues its most recent conversation, and
   * `setup` first sets the environment up for the chosen kind.
   */
  onStart: (resume: boolean, setup?: { mode: AgentMode; command: string }) => void;
  onShell: () => void;
  onCustom: () => void;
  onRecheck: () => void;
}) {
  const [pickedMode, setPickedMode] = useState<AgentMode | null>(null);
  const [pickedCommand, setPickedCommand] = useState<string | null>(null);
  // Each time the choice is opened it starts from what is set up now.
  useEffect(() => {
    setPickedMode(null);
    setPickedCommand(null);
  }, [choosing, status?.dir]);

  if (!status) return <div className="agent-setup muted">讀取中…</div>;
  /** Whether the kind of agent is being chosen: first use, or a change. */
  const picking = !status.enabled || choosing;
  const mode: AgentMode = picking ? (pickedMode ?? (status.mode || "claude")) : status.mode || "claude";
  const command = picking ? (pickedCommand ?? status.command) : status.command;
  const generic = mode === "generic";
  const missingProgram = !generic && status.agentProgram === null;
  const setup = picking ? { mode, command: generic ? command.trim() : "" } : undefined;
  const canContinue = !picking && !generic && status.hasConversation;

  return (
    <div className="agent-setup">
      <h2>
        {!status.enabled
          ? `為「${workspaceName}」啟用 agent`
          : choosing
            ? `更換「${workspaceName}」的 agent`
            : `啟動「${workspaceName}」的 agent`}
      </h2>
      {picking && (
        <div className="agent-modes" role="radiogroup" aria-label="agent 類型">
          <label className={`agent-mode${!generic ? " is-picked" : ""}`}>
            <input
              type="radio"
              name="agent-mode"
              checked={!generic}
              onChange={() => setPickedMode("claude")}
            />
            <span>
              <strong>Claude Code</strong>
              <span className="muted">說明寫在 CLAUDE.md，存取範圍由 Claude Code 的權限設定強制執行。</span>
            </span>
          </label>
          <label className={`agent-mode${generic ? " is-picked" : ""}`}>
            <input
              type="radio"
              name="agent-mode"
              checked={generic}
              onChange={() => setPickedMode("generic")}
            />
            <span>
              <strong>通用 agent</strong>
              <span className="muted">
                說明與存取範圍都寫在 AGENTS.md，適用於會讀取 AGENTS.md 的 agent 程式。範圍不強制，由 agent 自行遵守。
              </span>
            </span>
          </label>
        </div>
      )}
      {picking && (
        <>
          <p>按下後，DriftMD 會：</p>
          <ol>
            <li>
              在自己的設定資料夾{status.enabled ? "更新" : "建立"}這個 workspace 專屬的 agent 目錄：
              <code className="path">{status.dir}</code>
            </li>
            <li>
              {generic
                ? "在該目錄寫入給 agent 的說明（AGENTS.md），其中列出它可以存取的目錄與檔案。"
                : "在該目錄寫入給 agent 的說明（CLAUDE.md）與權限設定。"}
            </li>
            <li>
              {generic
                ? "在這個小視窗、以該目錄為工作目錄，執行下面的啟動指令。"
                : "在這個小視窗啟動你安裝的 Claude Code。"}
            </li>
          </ol>
          <p>你的文件資料夾內不會新增任何檔案。</p>
        </>
      )}
      {generic && picking && (
        <label className="agent-command">
          <span>啟動指令</span>
          <input
            type="text"
            value={command}
            spellCheck={false}
            placeholder="例如 codex、gemini、opencode"
            aria-describedby="agent-command-hint"
            onChange={(e) => setPickedCommand(e.target.value)}
          />
          <span className="muted" id="agent-command-hint">
            留空則只開啟命令列，由你自己輸入指令啟動 agent。
          </span>
        </label>
      )}
      {generic && !picking && (
        <p>
          啟動指令：
          {status.command ? <code className="path">{status.command}</code> : "（未設定，會開啟命令列由你自行啟動）"}
        </p>
      )}
      <p>{generic ? "AGENTS.md 會告訴 agent 只能存取這些資料夾：" : "agent 只能讀寫這些資料夾："}</p>
      {status.folders.length > 0 ? (
        <ul className="folder-list">
          {status.folders.map((f) => (
            <li key={f}>
              <code className="path">{f}</code>
            </li>
          ))}
        </ul>
      ) : (
        <p className="notice">這個 workspace 還沒有可用的資料夾，agent 啟動後沒有任何文件可以處理。</p>
      )}
      {status.missingFolders.length > 0 && (
        <p className="notice">
          找不到的資料夾不會交給 agent：{status.missingFolders.join("、")}
        </p>
      )}
      {generic ? (
        <>
          <p className="notice">
            這些範圍與限制只寫在 AGENTS.md 裡，由 agent 自行遵守，DriftMD 不會強制。agent
            實際上能存取你的帳號能存取的任何位置，請只搭配你信任的 agent 使用。
          </p>
          <ul className="limits">
            <li>AGENTS.md 要求 agent 不存取上列以外的位置，刪除、改名或大幅改寫前先徵得你同意。</li>
            <li>agent 程式若有自己的核准或沙箱設定，建議保持開啟。</li>
            <li>agent 是否讀取 AGENTS.md 取決於該程式；不會讀取的程式不適用這個模式。</li>
          </ul>
        </>
      ) : (
        <ul className="limits">
          <li>不能存取上列以外的任何位置。</li>
          <li>不能執行系統指令，也不能修改自己的說明與權限設定。</li>
          {status.learning ? (
            <li>
              <strong>這是學習主題：agent 會自行搜尋與讀取網頁，不逐次詢問。</strong>
              蒐集到的資料會寫成註明出處的來源筆記，讓你審閱。
            </li>
          ) : (
            <li>查詢網路資料依 Claude Code 自己的規則：常見的文件網站直接讀取，其他網站與搜尋第一次會問你。</li>
          )}
          <li>修改文件前，Claude Code 會先問你{status.learning ? "（探索模式下，你核准研究計畫後新增筆記不再逐份詢問）" : ""}。</li>
        </ul>
      )}
      {status.learning && (
        <p className="muted">
          agent 會依學習迴圈工作：先讀主題地圖與學習日誌，再依目前的模式（精熟／探索）帶你走一輪。
          {generic && "通用 agent 是否照做，取決於它是否讀取並遵守 AGENTS.md。"}
        </p>
      )}
      {!generic && picking && (
        <p className="muted">第一次啟動時，Claude Code 可能會詢問是否信任這個目錄，那是它自己的一次性確認。</p>
      )}
      {missingProgram && (
        <p className="notice" role="alert">
          找不到 Claude Code。請先安裝並登入（說明：https://claude.com/claude-code），再按「重新檢查」。
        </p>
      )}
      <p className="muted">一般命令列與其他目錄不套用 workspace 的存取限制。</p>
      <div className="agent-actions">
        {missingProgram ? (
          <button className="primary" onClick={onRecheck}>
            重新檢查
          </button>
        ) : (
          <>
            {canContinue && (
              <button className="primary" disabled={busy} onClick={() => onStart(true)}>
                繼續上次對話
              </button>
            )}
            <button
              className={canContinue ? undefined : "primary"}
              disabled={busy}
              onClick={() => onStart(false, setup)}
            >
              {!status.enabled ? "啟用 agent" : choosing ? "套用並啟動" : canContinue ? "新對話" : "啟動 agent"}
            </button>
          </>
        )}
        {choosing && (
          <button disabled={busy} onClick={() => onChoose(false)}>
            取消
          </button>
        )}
        {status.enabled && !choosing && (
          <button disabled={busy} onClick={() => onChoose(true)}>
            更換 agent 類型…
          </button>
        )}
        <button disabled={busy} onClick={onShell}>
          一般命令列
        </button>
        <button disabled={busy} onClick={onCustom}>
          在其他目錄開啟…
        </button>
      </div>
    </div>
  );
}

function sessionLabel(session: SessionInfo): string {
  return session.kind === "agent" ? "Agent" : "命令列";
}

export function TerminalDock() {
  const config = useStore((s) => s.config);
  const setTerminal = useStore((s) => s.setTerminal);
  const ws = activeWorkspace(config);
  const id = ws?.id ?? null;
  const status = useTerminal((s) => (id ? s.status[id] : undefined));
  const session = useTerminal((s) => (id ? s.sessions[id] : undefined));
  const stale = useTerminal((s) => (id ? Boolean(s.stale[id]) : false));
  const busy = useTerminal((s) => (id ? Boolean(s.busy[id]) : false));
  const exitCode = useTerminal((s) => (session ? s.exitCodes[session.id] : undefined));
  const anyRunning = useTerminal((s) => Object.values(s.sessions).some((x) => x.running));
  const pending = useTerminal((s) => (id ? s.pending[id] : undefined));
  const [menuOpen, setMenuOpen] = useState(false);
  /** Choosing what kind of agent an already enabled environment is for. */
  const [choosing, setChoosing] = useState(false);
  const [viewport, setViewport] = useState({ width: window.innerWidth, height: window.innerHeight });
  const [dragSize, setDragSize] = useState<TerminalSize | null>(null);

  const open_ = config.terminalOpen;
  const folderKey = ws?.folders.join("|") ?? "";

  useEffect(() => {
    void useTerminal.getState().restore();
    const offExit = listen<{ id: string; code: number | null }>("session-exit", (e) =>
      useTerminal.getState().sessionExited(e.payload.id, e.payload.code),
    );
    const offEnv = listen<{ workspaceId: string }>("agent-env-changed", (e) =>
      useTerminal.getState().envChanged(e.payload.workspaceId),
    );
    const onResize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => {
      void offExit.then((off) => off());
      void offEnv.then((off) => off());
      window.removeEventListener("resize", onResize);
    };
  }, []);

  // The start screen describes the workspace as it is now.
  useEffect(() => {
    if (id && open_) void useTerminal.getState().loadStatus(id);
  }, [id, open_, folderKey, ws?.name]);

  useEffect(() => {
    setMenuOpen(false);
    setChoosing(false);
  }, [id, open_]);

  // A deleted workspace takes its terminal view with it.
  const workspaceIds = config.workspaces.map((w) => w.id).join("|");
  useEffect(() => {
    const alive = new Set(workspaceIds.split("|"));
    const known = useTerminal.getState();
    for (const key of new Set([...Object.keys(known.sessions), ...Object.keys(known.status)])) {
      if (!alive.has(key)) known.forget(key);
    }
  }, [workspaceIds]);

  if (!ws || !id) return null;

  if (!open_) {
    return (
      <button
        className="terminal-pill"
        onClick={() => setTerminal(true)}
        title="展開終端機小視窗 (Ctrl+`)"
        aria-label="展開終端機小視窗"
      >
        <span className={session?.running ? "dot running" : "dot"} aria-hidden="true" />
        {session?.running ? sessionLabel(session) : "Agent"}
        {!session?.running && anyRunning && <span className="muted">（其他 workspace 執行中）</span>}
      </button>
    );
  }

  const size = clampSize(dragSize ?? config.terminalSize ?? DEFAULT_SIZE, viewport);
  const terminal = useTerminal.getState();

  const startResize = (e: ReactPointerEvent<HTMLDivElement>, horizontal: boolean, vertical: boolean) => {
    e.preventDefault();
    const start = { x: e.clientX, y: e.clientY, ...size };
    let latest = size;
    const move = (ev: PointerEvent) => {
      // The window is anchored bottom-right, so dragging up/left enlarges it.
      latest = clampSize(
        {
          width: horizontal ? start.width + (start.x - ev.clientX) : start.width,
          height: vertical ? start.height + (start.y - ev.clientY) : start.height,
        },
        { width: window.innerWidth, height: window.innerHeight },
      );
      setDragSize(latest);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setDragSize(null);
      setTerminal(true, latest);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  /** Ending a running session is the user's call. */
  const confirmReplace = async (): Promise<boolean> => {
    if (!session?.running) return true;
    return ask("目前的工作階段會結束，要繼續嗎？", {
      title: "結束工作階段",
      kind: "warning",
      okLabel: "結束並繼續",
      cancelLabel: "取消",
    }).catch(() => false);
  };

  const startShell = async () => {
    setMenuOpen(false);
    if (await confirmReplace()) await terminal.start(id, "shell");
  };
  const startCustom = async () => {
    setMenuOpen(false);
    const picked = await open({ directory: true, multiple: false, title: "選擇要開啟命令列的目錄" });
    const dir = Array.isArray(picked) ? picked[0] : picked;
    if (!dir) return;
    if (await confirmReplace()) await terminal.start(id, "custom", dir);
  };
  const canContinue = Boolean(status?.enabled && status.hasConversation);
  const startAgent = async (resume: boolean) => {
    setMenuOpen(false);
    if (await confirmReplace()) await terminal.start(id, "agent", undefined, resume);
  };
  const chooseAgent = async () => {
    setMenuOpen(false);
    if (!(await confirmReplace())) return;
    await terminal.stop(id);
    terminal.dismiss(id);
    setChoosing(true);
  };
  const generic = status?.mode === "generic";
  const copyPending = async () => {
    if (!pending) return;
    try {
      await navigator.clipboard.writeText(pending.text);
      terminal.cancelPending(id);
      useStore.getState().setError(`已把「${pending.name}」複製到剪貼簿，可以貼到 agent 的輸入列。`);
    } catch {
      useStore.getState().setError("無法複製到剪貼簿。");
    }
  };
  const agentRunning = Boolean(session?.running && session.kind === "agent");
  const resetEnv = async () => {
    setMenuOpen(false);
    const ok = await ask(
      "會結束目前的 agent，並重新建立這個 workspace 的 agent 環境。你在說明文件（CLAUDE.md、AGENTS.md）寫的補充指示也會清除。要繼續嗎？",
      { title: "重設 agent 環境", kind: "warning", okLabel: "重設", cancelLabel: "取消" },
    ).catch(() => false);
    if (ok) await terminal.reset(id);
  };

  return (
    <section
      className="terminal-dock"
      style={{ width: size.width, height: size.height }}
      aria-label="終端機小視窗"
    >
      <div className="resize-handle top" onPointerDown={(e) => startResize(e, false, true)} />
      <div className="resize-handle left" onPointerDown={(e) => startResize(e, true, false)} />
      <div className="resize-handle corner" onPointerDown={(e) => startResize(e, true, true)} />
      <header className="terminal-header">
        <span className={session?.running ? "dot running" : "dot"} aria-hidden="true" />
        <span className="terminal-title" title={session?.cwd ?? status?.dir}>
          {session ? sessionLabel(session) : "Agent"} · {ws.name}
        </span>
        {session?.kind === "agent" && status?.learning && (
          <span className="badge web" title="學習主題的 agent 可以直接搜尋與讀取網頁，不逐次詢問">
            會自行查網路
          </span>
        )}
        {session && (
          <span
            className={session.restricted ? "badge restricted" : "badge open"}
            title={session.cwd}
          >
            {session.restricted
              ? "限 workspace 資料夾"
              : session.kind === "agent"
                ? "範圍僅寫在 AGENTS.md，未強制"
                : "未套用 workspace 的存取限制"}
          </span>
        )}
        <span className="spacer" />
        {session?.running && (
          <button className="ghost" disabled={busy} onClick={() => void terminal.stop(id)}>
            結束
          </button>
        )}
        <div className="menu-anchor">
          <button
            className="ghost"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label="其他開啟方式"
            title="其他開啟方式"
            onClick={() => setMenuOpen(!menuOpen)}
          >
            ⋯
          </button>
          {menuOpen && (
            <div className="context-menu dock-menu" role="menu">
              {canContinue && (
                <button role="menuitem" onClick={() => void startAgent(true)}>
                  繼續上次對話
                </button>
              )}
              <button role="menuitem" onClick={() => void startAgent(false)}>
                {canContinue ? "新對話" : "啟動 agent"}
              </button>
              <button
                role="menuitem"
                title="會連到 YouTube 取得影片資訊與字幕"
                onClick={() => {
                  setMenuOpen(false);
                  const dir = defaultVideoFolder();
                  if (dir) useVideoDialog.getState().open(dir);
                }}
              >
                影片轉筆記…
              </button>
              <button role="menuitem" onClick={() => void startShell()}>
                一般命令列
              </button>
              <button role="menuitem" onClick={() => void startCustom()}>
                在其他目錄開啟…
              </button>
              {status?.enabled && (
                <button role="menuitem" onClick={() => void chooseAgent()}>
                  更換 agent 類型…
                </button>
              )}
              {status?.enabled && (
                <button role="menuitem" className="menu-danger" onClick={() => void resetEnv()}>
                  重設 agent 環境
                </button>
              )}
            </div>
          )}
        </div>
        <button
          className="ghost"
          onClick={async () => {
            if (await remindToIntegrate()) setTerminal(false);
          }}
          title="縮小 (Ctrl+`)"
          aria-label="縮小終端機小視窗"
        >
          ▁
        </button>
      </header>
      <LearningBar />
      {session && (
        <div className="terminal-cwd" title={session.cwd}>
          {session.cwd}
        </div>
      )}
      {stale && session?.running && (
        <div className="terminal-banner" role="status">
          <span>workspace 的資料夾或名稱已變更，重新啟動 agent 後才會生效。</span>
          <button disabled={busy} onClick={() => void terminal.start(id, "agent", undefined, !generic)}>
            {generic ? "重新啟動" : "重新啟動並繼續對話"}
          </button>
        </div>
      )}
      {pending && (
        <div className="terminal-banner" role="status">
          <span>
            {agentRunning
              ? `agent 可以輸入時，會把「${pending.name}」貼到輸入列。`
              : `啟動 agent 後，會把「${pending.name}」貼到輸入列。`}
          </span>
          <button onClick={() => void copyPending()}>改為複製</button>
          <button onClick={() => terminal.cancelPending(id)}>取消</button>
        </div>
      )}
      {session && !session.running && (
        <div className="terminal-banner" role="status">
          <span>程式已結束{exitCode != null ? `（代碼 ${exitCode}）` : ""}。</span>
          <button
            disabled={busy}
            onClick={() => void terminal.start(id, session.kind, session.cwd, session.kind === "agent")}
          >
            {session.kind === "agent" && canContinue ? "繼續對話" : "重新啟動"}
          </button>
          <button onClick={() => terminal.dismiss(id)}>關閉</button>
        </div>
      )}
      <div className="terminal-body" onMouseDown={() => session && focusTerminal(id)}>
        {session ? (
          <TerminalView key={id} workspaceId={id} />
        ) : (
          <AgentSetup
            status={status}
            workspaceName={ws.name}
            busy={busy}
            choosing={choosing}
            onChoose={setChoosing}
            onStart={(resume, setup) => {
              setChoosing(false);
              void terminal.start(id, "agent", undefined, resume, setup);
            }}
            onShell={() => void startShell()}
            onCustom={() => void startCustom()}
            onRecheck={() => void terminal.loadStatus(id)}
          />
        )}
      </div>
    </section>
  );
}
