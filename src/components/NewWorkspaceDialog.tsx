import { useEffect, useState, type FormEvent } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { joinPath } from "../lib/paths";
import { MODE_HINTS, today, type LearningMode } from "../lib/topic";
import { useStore } from "../state/store";

type Kind = "plain" | "topic";
type Where = "new" | "existing";

/**
 * Creating a workspace: an ordinary one (a name), or a learning topic (a
 * name, a goal, a mode, and where its topic folder is).
 */
export function NewWorkspaceDialog({ close, initialKind = "plain" }: { close: () => void; initialKind?: Kind }) {
  const createWorkspace = useStore((s) => s.createWorkspace);
  const createTopic = useStore((s) => s.createTopic);
  const [kind, setKind] = useState<Kind>(initialKind);
  const [name, setName] = useState("");
  const [goal, setGoal] = useState("");
  const [mode, setMode] = useState<LearningMode | null>(null);
  const [targetDate, setTargetDate] = useState("");
  const [scope, setScope] = useState("");
  const [where, setWhere] = useState<Where>("new");
  const [parent, setParent] = useState<string | null>(null);
  const [existing, setExisting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [close]);

  const pick = async (title: string): Promise<string | null> => {
    const picked = await open({ directory: true, multiple: false, title }).catch(() => null);
    return (Array.isArray(picked) ? picked[0] : picked) ?? null;
  };

  const folderReady = where === "new" ? parent !== null : existing !== null;
  const ready =
    name.trim() !== "" && (kind === "plain" || (goal.trim() !== "" && mode !== null && folderReady));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    const ok =
      kind === "plain"
        ? await createWorkspace(name)
        : await createTopic({
            name: name.trim(),
            parent: where === "new" ? parent : null,
            folder: where === "existing" ? existing : null,
            goal: goal.trim(),
            mode: mode!,
            targetDate: mode === "精熟" ? targetDate : "",
            scope: mode === "精熟" ? scope : "",
            created: today(),
          });
    setBusy(false);
    if (ok) close();
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <form
        className="modal new-ws"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-ws-title"
        onSubmit={(e) => void submit(e)}
      >
        <h2 id="new-ws-title">新增 workspace</h2>
        <div className="new-ws-kinds" role="radiogroup" aria-label="workspace 類型">
          <label className={`choice${kind === "plain" ? " is-picked" : ""}`}>
            <input type="radio" name="ws-kind" checked={kind === "plain"} onChange={() => setKind("plain")} />
            <span>
              <strong>一般</strong>
              <span className="muted">一組資料夾，閱讀與編輯其中的 Markdown 文件。</span>
            </span>
          </label>
          <label className={`choice${kind === "topic" ? " is-picked" : ""}`}>
            <input type="radio" name="ws-kind" checked={kind === "topic"} onChange={() => setKind("topic")} />
            <span>
              <strong>學習主題</strong>
              <span className="muted">圍繞一個主題和 agent 一起學，自動準備好主題資料夾的結構。</span>
            </span>
          </label>
        </div>

        <label className="field">
          <span>{kind === "topic" ? "主題名稱" : "名稱"}</span>
          <input id="ws-name-input" autoFocus value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        </label>

        {kind === "topic" && (
          <>
            <label className="field">
              <span>學習目標（一句話：為什麼學、學到什麼程度算完成）</span>
              <input value={goal} maxLength={200} onChange={(e) => setGoal(e.target.value)} />
            </label>
            <fieldset className="field">
              <legend>學習模式（之後可以隨時切換）</legend>
              {(["精熟", "探索"] as const).map((m) => (
                <label key={m} className={`choice${mode === m ? " is-picked" : ""}`}>
                  <input type="radio" name="ws-mode" checked={mode === m} onChange={() => setMode(m)} />
                  <span>
                    <strong>{m}模式</strong>
                    <span className="muted">{MODE_HINTS[m]}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            {mode === "精熟" && (
              <>
                <label className="field">
                  <span>目標日期（選填）</span>
                  <input type="date" value={targetDate} onChange={(e) => setTargetDate(e.target.value)} />
                </label>
                <label className="field">
                  <span>範圍說明（選填，例如考試大綱）</span>
                  <textarea rows={4} value={scope} onChange={(e) => setScope(e.target.value)} />
                </label>
              </>
            )}
            <fieldset className="field">
              <legend>主題資料夾</legend>
              <label className={`choice${where === "new" ? " is-picked" : ""}`}>
                <input type="radio" name="ws-where" checked={where === "new"} onChange={() => setWhere("new")} />
                <span>
                  <strong>新建資料夾</strong>
                  <span className="muted">
                    {parent ? (
                      <>
                        會建立 <code className="path">{joinPath(parent, name.trim() || "主題名稱")}</code>
                      </>
                    ) : (
                      "選擇要放主題資料夾的位置，資料夾以主題名稱命名。"
                    )}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    const dir = await pick("選擇要放主題資料夾的位置");
                    if (dir) {
                      setParent(dir);
                      setWhere("new");
                    }
                  }}
                >
                  選擇位置…
                </button>
              </label>
              <label className={`choice${where === "existing" ? " is-picked" : ""}`}>
                <input
                  type="radio"
                  name="ws-where"
                  checked={where === "existing"}
                  onChange={() => setWhere("existing")}
                />
                <span>
                  <strong>使用既有的資料夾</strong>
                  <span className="muted">
                    {existing ? (
                      <code className="path">{existing}</code>
                    ) : (
                      "只補上缺少的檔案與資料夾，原有的檔案不會被改動；已有主題地圖時直接沿用。"
                    )}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    const dir = await pick("選擇主題資料夾");
                    if (dir) {
                      setExisting(dir);
                      setWhere("existing");
                    }
                  }}
                >
                  選擇資料夾…
                </button>
              </label>
            </fieldset>
          </>
        )}

        <div className="modal-actions">
          <button type="button" onClick={close}>
            取消
          </button>
          <button type="submit" className="primary" disabled={!ready || busy}>
            建立
          </button>
        </div>
      </form>
    </div>
  );
}
