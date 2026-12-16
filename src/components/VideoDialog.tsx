import { useEffect, useMemo, useState, type FormEvent } from "react";
import { create } from "zustand";
import { api, errorMessage, type TreeNode } from "../lib/api";
import { basename, isInside, joinPath } from "../lib/paths";
import { SOURCES, today } from "../lib/topic";
import { videoNoteMessage, videoUnusableMessage } from "../lib/video";
import { activeWorkspace, useStore } from "../state/store";
import { sendToAgent } from "./Learning";

/** Which folder the video dialog is open for, if it is open. */
export const useVideoDialog = create<{ dir: string | null; open(dir: string): void; close(): void }>((set) => ({
  dir: null,
  open: (dir) => set({ dir }),
  close: () => set({ dir: null }),
}));

/** Every folder of the tree, outermost first. */
function folders(nodes: TreeNode[]): string[] {
  const out: string[] = [];
  const walk = (list: TreeNode[]) => {
    for (const node of list) {
      if (node.kind === "dir" && !node.missing) {
        out.push(node.path);
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return out;
}

type Step =
  | { kind: "url" }
  | { kind: "exists"; existing: string[] }
  | { kind: "working" }
  | { kind: "error"; message: string };

/**
 * Turning a YouTube video into a note: the address and where the note goes,
 * then DriftMD reads the video and writes the note, and the agent writes the
 * summary into it.
 */
export function VideoDialog() {
  const dir = useVideoDialog((s) => s.dir);
  const close = useVideoDialog((s) => s.close);
  const tree = useStore((s) => s.tree);
  const config = useStore((s) => s.config);
  const [url, setUrl] = useState("");
  const [target, setTarget] = useState("");
  const [step, setStep] = useState<Step>({ kind: "url" });
  const all = useMemo(() => folders(tree), [tree]);

  useEffect(() => {
    if (dir === null) return;
    setUrl("");
    setTarget(dir);
    setStep({ kind: "url" });
  }, [dir]);

  useEffect(() => {
    if (dir === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && step.kind !== "working") {
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [dir, close, step.kind]);

  if (dir === null) return null;
  const ws = activeWorkspace(config);
  const learning = Boolean(ws?.topic && isInside(target, ws.topic));

  const convert = async () => {
    setStep({ kind: "working" });
    try {
      const { video, note } = await api.youtubePrepare(url.trim(), target, today());
      close();
      if (note === null) {
        useStore.getState().setError(`這支影片無法使用：${video.problem}`);
        sendToAgent(videoUnusableMessage(video));
        return;
      }
      await useStore.getState().reloadTree();
      await useStore.getState().openExternal(note);
      sendToAgent(videoNoteMessage(video, note, learning));
    } catch (e) {
      // No file was made: say why, and let the user try again.
      setStep({ kind: "error", message: errorMessage(e) });
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!url.trim() || !ws) return;
    try {
      const { existing } = await api.youtubeExisting(ws.id, url.trim());
      if (existing.length > 0) {
        setStep({ kind: "exists", existing });
        return;
      }
    } catch (err) {
      setStep({ kind: "error", message: errorMessage(err) });
      return;
    }
    await convert();
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && step.kind !== "working" && close()}>
      <form
        className="modal video-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="video-title"
        onSubmit={(e) => void submit(e)}
      >
        <h2 id="video-title">從 YouTube 影片建立筆記</h2>
        <label className="field">
          <span>影片網址（一次一支影片）</span>
          <input
            autoFocus
            value={url}
            placeholder="https://www.youtube.com/watch?v=…"
            spellCheck={false}
            disabled={step.kind === "working"}
            onChange={(e) => {
              setUrl(e.target.value);
              if (step.kind !== "url") setStep({ kind: "url" });
            }}
          />
        </label>
        <label className="field">
          <span>筆記存放的資料夾</span>
          <select value={target} disabled={step.kind === "working"} onChange={(e) => setTarget(e.target.value)}>
            {(all.includes(target) ? all : [target, ...all]).map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </label>
        <p className="muted">
          按下「開始」後，DriftMD 會連到 YouTube 取得影片資訊與字幕，寫成一份含完整逐字稿的筆記，再請 agent
          整理摘要與重點。沒有字幕的影片無法轉換，也不會產生任何檔案。
        </p>
        {step.kind === "exists" && (
          <div className="notice" role="alert">
            <p>這支影片在這個 workspace 已經轉過：{step.existing.map((p) => basename(p)).join("、")}</p>
            <div className="modal-actions">
              <button
                type="button"
                onClick={() => {
                  close();
                  void useStore.getState().openExternal(step.existing[0]);
                }}
              >
                開啟既有的筆記
              </button>
              <button type="button" onClick={() => void convert()}>
                仍要再轉一份
              </button>
            </div>
          </div>
        )}
        {step.kind === "working" && (
          <p role="status" className="video-working">
            正在從 YouTube 取得影片資訊與字幕…
          </p>
        )}
        {step.kind === "error" && (
          <p role="alert" className="notice">
            {step.message}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" disabled={step.kind === "working"} onClick={close}>
            取消
          </button>
          <button
            type="submit"
            className="primary"
            disabled={!url.trim() || step.kind === "working" || step.kind === "exists"}
          >
            開始
          </button>
        </div>
      </form>
    </div>
  );
}

/** Where a video's note goes by default: the topic's sources, else the shown document's folder. */
export function defaultVideoFolder(): string | null {
  const { config, activePath, tree } = useStore.getState();
  const ws = activeWorkspace(config);
  if (!ws) return null;
  if (ws.topic) return joinPath(ws.topic, SOURCES);
  const all = folders(tree);
  if (activePath) {
    const holder = [...all].reverse().find((f) => isInside(activePath, f));
    if (holder) return holder;
  }
  return all[0] ?? ws.folders[0] ?? null;
}
