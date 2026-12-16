import { useEffect, useRef, useState, type FormEvent } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { activeWorkspace, useStore } from "../state/store";
import { NewWorkspaceDialog } from "./NewWorkspaceDialog";
import { remindToIntegrate } from "./Learning";

type Mode = "closed" | "menu" | "rename";

export function WorkspaceSwitcher() {
  const config = useStore((s) => s.config);
  const switchWorkspace = useStore((s) => s.switchWorkspace);
  const renameWorkspace = useStore((s) => s.renameWorkspace);
  const deleteWorkspace = useStore((s) => s.deleteWorkspace);

  const [mode, setMode] = useState<Mode>("closed");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const current = activeWorkspace(config);

  useEffect(() => {
    if (mode === "closed") return;
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setMode("closed");
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMode("closed");
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [mode]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = current ? await renameWorkspace(current.id, name) : false;
    if (ok) setMode("closed");
  };

  const remove = async () => {
    if (!current) return;
    setMode("closed");
    const yes = await ask(
      `要刪除 workspace「${current.name}」嗎？\n磁碟上的資料夾與檔案不會被刪除。`,
      { title: "刪除 workspace", kind: "warning", okLabel: "刪除", cancelLabel: "取消" },
    );
    if (yes) await deleteWorkspace(current.id);
  };

  return (
    <div className="ws" ref={rootRef}>
      <button
        className="ws-current"
        aria-haspopup="menu"
        aria-expanded={mode !== "closed"}
        onClick={() => setMode(mode === "closed" ? "menu" : "closed")}
      >
        <span className="ws-name">{current?.name ?? "尚無 workspace"}</span>
        {current?.topic && (
          <span className="ws-topic" title="學習主題">
            學習
          </span>
        )}
        <span className="ws-caret" aria-hidden="true">
          ▾
        </span>
      </button>

      {mode === "menu" && (
        <div className="ws-menu" role="menu">
          {config.workspaces.map((w) => (
            <button
              key={w.id}
              role="menuitemradio"
              aria-checked={w.id === current?.id}
              className={`ws-item${w.id === current?.id ? " is-current" : ""}`}
              onClick={async () => {
                setMode("closed");
                if (w.id === current?.id || (await remindToIntegrate())) void switchWorkspace(w.id);
              }}
            >
              <span className="ws-check" aria-hidden="true">
                {w.id === current?.id ? "✓" : ""}
              </span>
              <span className="ws-item-name">{w.name}</span>
              {w.topic && (
                <span className="ws-topic" title="學習主題">
                  學習
                </span>
              )}
            </button>
          ))}
          {config.workspaces.length > 0 && <div className="ws-sep" />}
          <button
            role="menuitem"
            className="ws-item"
            onClick={() => {
              setMode("closed");
              setCreating(true);
            }}
          >
            <span className="ws-check" aria-hidden="true">
              ＋
            </span>
            新增 workspace…
          </button>
          {current && (
            <>
              <button
                role="menuitem"
                className="ws-item"
                onClick={() => {
                  setName(current.name);
                  setMode("rename");
                }}
              >
                <span className="ws-check" />
                重新命名…
              </button>
              <button role="menuitem" className="ws-item ws-danger" onClick={() => void remove()}>
                <span className="ws-check" />
                刪除這個 workspace
              </button>
            </>
          )}
          <div className="ws-sep" />
          <div className="ws-version">DriftMD {__APP_VERSION__}</div>
        </div>
      )}

      {creating && <NewWorkspaceDialog close={() => setCreating(false)} />}

      {mode === "rename" && (
        <form className="ws-menu ws-form" onSubmit={(e) => void submit(e)}>
          <label htmlFor="ws-name-input">重新命名 workspace</label>
          <input
            id="ws-name-input"
            autoFocus
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
            onFocus={(e) => e.target.select()}
          />
          <div className="ws-form-actions">
            <button type="button" onClick={() => setMode("closed")}>
              取消
            </button>
            <button type="submit" className="primary" disabled={!name.trim()}>
              儲存
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
