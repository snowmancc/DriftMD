import { ask } from "@tauri-apps/plugin-dialog";
import { useState } from "react";
import { api, errorMessage } from "../lib/api";
import { blueprintPath, existingBlueprint, makeBlueprint, openWhenCreated } from "../lib/blueprintFiles";
import { actions, noteKind, type Message } from "../lib/learning";
import { activeWorkspace, useStore } from "../state/store";
import { useTerminal } from "../state/terminal";
import { useTopic } from "../state/topic";
import { today } from "../lib/topic";
import { defaultVideoFolder, useVideoDialog } from "./VideoDialog";
import { TOPIC_GRAPH } from "../lib/views";

/** Send one of the learning loop's messages to the active topic's agent, starting it if needed. */
export function sendToAgent(message: Message): void {
  const id = useStore.getState().config.activeWorkspaceId;
  if (!id) return;
  useTerminal.getState().submit(id, message.text, message.name, { send: true, start: true });
}

/** Whether the active workspace's agent is in the middle of answering. */
export function useAgentAnswering(): boolean {
  const id = useStore((s) => s.config.activeWorkspaceId);
  return useTerminal((s) => {
    if (!id) return false;
    const session = s.sessions[id];
    return Boolean(s.busy[id] || (session?.running && session.kind === "agent" && s.responding[id]));
  });
}

/**
 * Learning actions for a note of the active topic, for right-click menus:
 * concept notes can be quizzed on or researched, source notes turned into
 * concept notes. Nothing for other documents.
 */
export function LearningItems({ path, close }: { path: string; close: () => void }) {
  const folder = useTopic((s) => s.folder);
  const mode = useTopic((s) => s.mode);
  const answering = useAgentAnswering();
  const topic = useStore((s) => activeWorkspace(s.config)?.topic ?? null);
  const kind = noteKind(path, folder ?? topic);
  if (kind !== "concept" && kind !== "source") return null;
  const run = (message: Message) => () => {
    close();
    sendToAgent(message);
  };
  const hint = answering ? "agent 正在回應，請等它說完" : undefined;
  return (
    <>
      <div className="menu-sep" role="separator" />
      {kind === "concept" ? (
        <>
          <button role="menuitem" disabled={answering} title={hint} onClick={run(actions.quizConcept(path))}>
            考我這個概念
          </button>
          <button role="menuitem" disabled={answering} title={hint} onClick={run(actions.research(path))}>
            深入研究
          </button>
          <BlueprintItem concept={path} close={close} />
        </>
      ) : (
        <button role="menuitem" disabled={answering} title={hint} onClick={run(actions.digestSource(path, mode))}>
          整理成概念筆記
        </button>
      )}
    </>
  );
}

/**
 * The topic's map is gone (deleted or renamed): say so, and offer to write a
 * blank one. The mode is chosen again; the notes are not touched.
 */
export function MissingMap() {
  const map = useTopic((s) => s.map);
  const refresh = useTopic((s) => s.refresh);
  const [mode, setMode] = useState<"精熟" | "探索" | null>(null);
  const [busy, setBusy] = useState(false);
  const make = async () => {
    const id = useStore.getState().config.activeWorkspaceId;
    if (!id || !mode) return;
    setBusy(true);
    try {
      await api.recreateTopicMap(id, mode, today());
      await useStore.getState().reloadTree();
      await refresh();
    } catch (e) {
      useStore.getState().setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="missing-map">
      <h2>找不到主題地圖</h2>
      <p>
        主題資料夾裡沒有 <code>主題地圖.md</code>（{map}），可能被刪除或改名了。主題總覽與全貌圖靠它的概念索引、待解問題與模式運作。
      </p>
      <p>
        如果是改了名，把它改回「主題地圖」即可；否則可以重新建立一份空白的主題地圖。其他筆記不會被改動，學習目標要再寫一次，概念索引可以請 agent 依現有的概念筆記補上。
      </p>
      <div className="missing-map-mode" role="radiogroup" aria-label="新主題地圖的學習模式">
        <span>學習模式：</span>
        {(["精熟", "探索"] as const).map((m) => (
          <button key={m} role="radio" aria-checked={mode === m} className={mode === m ? "is-on" : undefined} onClick={() => setMode(m)}>
            {m}
          </button>
        ))}
      </div>
      <button className="primary" disabled={!mode || busy} onClick={() => void make()}>
        重新建立主題地圖
      </button>
    </div>
  );
}

/** Switch the active topic between 精熟 and 探索. */
export function ModeSwitch() {
  const mode = useTopic((s) => s.mode);
  const missing = useTopic((s) => s.missing);
  const setMode = useTopic((s) => s.setMode);
  return (
    <span className="learning-mode" role="radiogroup" aria-label="學習模式">
      {(["精熟", "探索"] as const).map((m) => (
        <button
          key={m}
          role="radio"
          aria-checked={mode === m}
          className={mode === m ? "is-on" : undefined}
          disabled={missing}
          title={missing ? "找不到主題地圖" : `切換為${m}模式（只改主題地圖上的模式）`}
          onClick={() => void setMode(m)}
        >
          {m}
        </button>
      ))}
    </span>
  );
}

/**
 * Open a concept's blueprint, or make one: exploring, the agent drafts it
 * (and it opens once written); mastery, an empty one opens for the user.
 */
export async function openOrMakeBlueprint(concept: string): Promise<void> {
  const { folder, mode } = useTopic.getState();
  if (!folder) return;
  const existing = existingBlueprint(folder, concept);
  if (existing) {
    await useStore.getState().openFile(existing);
    return;
  }
  if (mode === "探索") {
    const target = blueprintPath(folder, concept);
    sendToAgent(actions.draftBlueprint(concept, target));
    openWhenCreated(target);
    return;
  }
  try {
    await makeBlueprint(folder, concept);
  } catch (e) {
    useStore.getState().setError(errorMessage(e));
  }
}

/** 「建立藍圖」 or 「開啟藍圖」 for a concept note. */
export function BlueprintItem({ concept, close }: { concept: string; close: () => void }) {
  const folder = useTopic((s) => s.folder);
  const mode = useTopic((s) => s.mode);
  useStore((s) => s.tree);
  const answering = useAgentAnswering();
  if (!folder) return null;
  const existing = existingBlueprint(folder, concept);
  const drafting = !existing && mode === "探索";
  return (
    <button
      role="menuitem"
      disabled={drafting && answering}
      title={existing ? undefined : drafting ? "agent 起草整份藍圖，寫好後自動開啟" : "建立一份空的藍圖，由你自己寫步驟"}
      onClick={() => {
        close();
        void openOrMakeBlueprint(concept);
      }}
    >
      {existing ? "開啟藍圖" : "建立藍圖"}
    </button>
  );
}

/** The learning loop's actions above the agent's terminal, for a learning topic. */
export function LearningBar() {
  const folder = useTopic((s) => s.folder);
  const mode = useTopic((s) => s.mode);
  const answering = useAgentAnswering();
  if (!folder) return null;
  const hint = answering ? "agent 正在回應，請等它說完" : undefined;
  const button = (label: string, message: Message, title: string) => (
    <button disabled={answering} title={hint ?? title} onClick={() => sendToAgent(message)}>
      {label}
    </button>
  );
  return (
    <div className="learning-bar" role="toolbar" aria-label="學習動作">
      <ModeSwitch />
      {button("開始一輪", actions.startRound(), "agent 讀主題地圖與學習日誌，提出這一輪要做什麼")}
      {mode === "精熟" && button("考考我", actions.quizMe(), "agent 從最需要檢驗的概念出題")}
      {mode === "探索" && button("幫我蒐集", actions.gather(), "agent 提出下一個研究計畫")}
      {button("收尾整合", actions.integrate(), "agent 更新主題地圖並寫學習日誌")}
      <button title="把整個主題畫成概念樹與關係圖" onClick={() => void useStore.getState().openFile(TOPIC_GRAPH)}>
        全貌圖
      </button>
      <button
        title="貼上 YouTube 影片網址，轉成一份來源筆記（會連到 YouTube）"
        onClick={() => {
          const dir = defaultVideoFolder();
          if (dir) useVideoDialog.getState().open(dir);
        }}
      >
        影片轉筆記
      </button>
    </div>
  );
}

/** When the user last chose to skip integrating, by workspace (ms). */
const skipped = new Map<string, number>();

/**
 * Whether the active topic's notes changed after its agent was started in
 * this run of DriftMD, after the last journal entry and after the user last
 * skipped integrating: a round that has not been integrated yet.
 */
async function needsIntegration(): Promise<boolean> {
  const { config } = useStore.getState();
  const ws = activeWorkspace(config);
  if (!ws?.topic) return false;
  const since = useTerminal.getState().agentSince[ws.id];
  if (!since) return false;
  const changes = await api.topicChanges(ws.topic).catch(() => null);
  if (!changes) return false;
  return changes.latestNote > Math.max(since, changes.latestJournal, skipped.get(ws.id) ?? 0);
}

/**
 * Before leaving a stretch of learning (shrinking the agent's window,
 * switching workspace, closing DriftMD): offer to integrate it first.
 * Resolves true to go on with what the user was doing, false when they
 * chose to integrate now instead.
 */
export async function remindToIntegrate(): Promise<boolean> {
  if (!(await needsIntegration())) return true;
  const id = useStore.getState().config.activeWorkspaceId!;
  const integrate = await ask(
    "這次的學習還沒整合，要現在整合嗎？\n\n整合會請 agent 更新主題地圖（概念索引、成熟度、待解問題），並寫一則學習日誌。",
    { title: "收尾整合", kind: "info", okLabel: "整合", cancelLabel: "略過" },
  ).catch(() => false);
  if (!integrate) {
    skipped.set(id, Date.now());
    return true;
  }
  skipped.set(id, Date.now());
  sendToAgent(actions.integrate());
  return false;
}
