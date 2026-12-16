import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, errorMessage } from "../lib/api";
import { changeStarts, diffLines, summarize, type DiffLine, type DiffRow } from "../lib/diff";
import { basename, samePath } from "../lib/paths";
import { activeTab } from "../lib/split";
import { useStore } from "../state/store";
import { isView } from "../lib/views";

type Result = { rows: DiffRow[] } | { error: string };

function Line({ line, kind }: { line: DiffLine | null; kind: DiffRow["kind"] }) {
  if (!line) {
    return (
      <>
        <span className="diff-no" />
        <span className="diff-text is-absent" />
      </>
    );
  }
  return (
    <>
      <span className="diff-no">{line.no}</span>
      <span className="diff-text">
        {line.segments.map((segment, i) =>
          segment.changed && kind === "changed" ? <mark key={i}>{segment.text}</mark> : segment.text,
        )}
        {line.segments.length === 0 && "​"}
      </span>
    </>
  );
}

/**
 * The documents shown in the two tab groups, compared line by line as the
 * Markdown they are saved as. Read-only: it covers the editors while it is
 * up, and follows the files if something else changes them.
 */
export function DiffView() {
  const layout = useStore((s) => s.layout);
  const setComparing = useStore((s) => s.setComparing);
  const left = activeTab(layout, "left")?.path ?? null;
  const right = activeTab(layout, "right")?.path ?? null;
  const [result, setResult] = useState<Result | null>(null);
  const [place, setPlace] = useState(-1);
  const bodyRef = useRef<HTMLDivElement>(null);
  const request = useRef(0);

  const load = useCallback(async () => {
    if (left === null || right === null) return;
    const mine = ++request.current;
    if (isView(left) || isView(right)) {
      setResult({ error: "主題總覽與全貌圖不是文件，只能比對兩份文件" });
      return;
    }
    try {
      // Compare what is on screen, not what was last saved.
      await useStore.getState().flushAll();
      const [a, b] = await Promise.all([api.readFile(left), api.readFile(right)]);
      if (mine === request.current) setResult({ rows: diffLines(a.content, b.content) });
    } catch (e) {
      if (mine === request.current) setResult({ error: errorMessage(e) });
    }
  }, [left, right]);

  useEffect(() => {
    setResult(null);
    setPlace(-1);
    void load();
    const unlisten = listen<{ path: string }>("file-changed", (event) => {
      const changed = event.payload.path;
      if ((left && samePath(changed, left)) || (right && samePath(changed, right))) void load();
    });
    return () => {
      request.current++;
      void unlisten.then((off) => off());
    };
  }, [load, left, right]);

  const rows = result && "rows" in result ? result.rows : null;
  const starts = useMemo(() => (rows ? changeStarts(rows) : []), [rows]);
  const summary = useMemo(() => (rows ? summarize(rows) : null), [rows]);

  const go = useCallback(
    (step: number) => {
      if (starts.length === 0) return;
      const next = place < 0 ? (step > 0 ? 0 : starts.length - 1) : (place + step + starts.length) % starts.length;
      setPlace(next);
      bodyRef.current
        ?.querySelector(`[data-row="${starts[next]}"]`)
        ?.scrollIntoView({ block: "center", behavior: "auto" });
    },
    [place, starts],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setComparing(false);
      } else if (e.key === "F7" || (e.altKey && (e.key === "ArrowDown" || e.key === "ArrowUp"))) {
        e.preventDefault();
        go(e.key === "ArrowUp" || (e.key === "F7" && e.shiftKey) ? -1 : 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, setComparing]);

  /** Which run of differing rows a row belongs to, to mark the current one. */
  const placeOf = useMemo(() => {
    const of: number[] = [];
    let current = -1;
    rows?.forEach((row, i) => {
      if (starts[current + 1] === i) current++;
      of.push(row.kind === "same" ? -1 : current);
    });
    return of;
  }, [rows, starts]);

  const same = left !== null && right !== null && samePath(left, right);
  let status: string;
  if (result === null) status = "比對中…";
  else if ("error" in result) status = `無法比對：${result.error}`;
  else if (same) status = "左右是同一份文件";
  else if (summary && summary.places === 0) status = "兩份文件內容相同";
  else if (summary) {
    const parts = [
      summary.changed > 0 ? `修改 ${summary.changed} 行` : "",
      summary.removed > 0 ? `只在左側 ${summary.removed} 行` : "",
      summary.added > 0 ? `只在右側 ${summary.added} 行` : "",
    ].filter(Boolean);
    status = `${summary.places} 處不同（${parts.join("、")}）`;
  } else status = "";

  return (
    <section className="diff-view" aria-label="左右文件的差異">
      <div className="diff-bar">
        <span className="diff-title">
          比對 <b>{left ? basename(left) : ""}</b> ↔ <b>{right ? basename(right) : ""}</b>
        </span>
        <span className="diff-status" role="status">
          {status}
          {place >= 0 && starts.length > 0 ? `　第 ${place + 1} 處` : ""}
        </span>
        <span className="diff-actions">
          <button disabled={starts.length === 0} onClick={() => go(-1)} title="上一處不同 (Shift+F7)">
            ↑ 上一處
          </button>
          <button disabled={starts.length === 0} onClick={() => go(1)} title="下一處不同 (F7)">
            ↓ 下一處
          </button>
          <button onClick={() => setComparing(false)} title="結束比對，回到編輯 (Esc)">
            結束比對
          </button>
        </span>
      </div>
      <div className="diff-body" ref={bodyRef} tabIndex={0}>
        {rows?.map((row, i) => (
          <div
            key={i}
            data-row={i}
            className={`diff-row is-${row.kind}${placeOf[i] >= 0 && placeOf[i] === place ? " is-current" : ""}`}
          >
            <Line line={row.left} kind={row.kind} />
            <Line line={row.right} kind={row.kind} />
          </div>
        ))}
        {rows && rows.length === 0 && <p className="diff-empty">兩份文件都是空的。</p>}
      </div>
    </section>
  );
}
