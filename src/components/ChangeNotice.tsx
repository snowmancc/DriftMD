import { useEffect, useRef, useState } from "react";
import { updateCounts } from "../lib/changes";
import { basename } from "../lib/paths";
import { useStore } from "../state/store";

/** How long a notice stays, unless the pointer is on it or its details are open. */
const STAY_MS = 20000;

/**
 * What the last rename, applied plan or undo did: which documents had their
 * links updated (the details), and 復原 while the change can still be taken
 * back. Once it goes away, the change can no longer be taken back.
 */
export function ChangeNotice() {
  const notice = useStore((s) => s.notice);
  const dismiss = useStore((s) => s.dismissNotice);
  const undo = useStore((s) => s.undoChange);
  const openFile = useStore((s) => s.openFile);
  const [open, setOpen] = useState(false);
  const [held, setHeld] = useState(false);
  const key = notice?.key;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => setOpen(false), [key]);

  useEffect(() => {
    if (key === undefined || open || held) return;
    timer.current = setTimeout(dismiss, STAY_MS);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [key, open, held, dismiss]);

  if (!notice) return null;
  const hasDetails = notice.updated.length > 0 || notice.notes.length > 0 || notice.trashed;

  return (
    <div
      className="toast change-notice"
      role="status"
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <div className="change-notice-row">
        <span className="change-notice-title">{notice.title}</span>
        {hasDetails && (
          <button aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "收起明細" : "明細"}
          </button>
        )}
        {notice.changeId && (
          <button className="change-notice-undo" onClick={() => void undo(notice.changeId!)}>
            復原
          </button>
        )}
        <button aria-label="關閉" onClick={dismiss}>
          ×
        </button>
      </div>
      {open && (
        <div className="change-notice-details">
          {notice.updated.length > 0 && (
            <ul aria-label="更新的文件">
              {notice.updated.map((u) => (
                <li key={u.path}>
                  <button title={u.path} onClick={() => void openFile(u.path)}>
                    {basename(u.path)}
                  </button>
                  <span className="change-notice-count">{updateCounts(u)}</span>
                </li>
              ))}
            </ul>
          )}
          {notice.notes.map((line) => (
            <p key={line}>{line}</p>
          ))}
          {notice.trashed && <p>刪除的項目不會被「復原」帶回來，需要時可以從資源回收筒救回。</p>}
        </div>
      )}
    </div>
  );
}
