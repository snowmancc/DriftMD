import { useEffect, useMemo, useState } from "react";
import { api, type PlanPreview } from "../lib/api";
import { OP_LABELS, planReport, toggleItem } from "../lib/changes";
import { basename, isInside } from "../lib/paths";
import { previewTrees, type PreviewNode } from "../lib/planTree";
import { activeWorkspace, useStore } from "../state/store";
import { useTerminal } from "../state/terminal";

/** How often to look for a plan the agent handed in. */
const CHECK_MS = 1500;

const MARK_LABELS: Record<string, string> = {
  new: "新增",
  "moved-in": "搬入",
  renamed: "改名",
  "moved-out": "移走",
  deleted: "刪除",
};

function PreviewTree({ nodes }: { nodes: PreviewNode[] }) {
  if (nodes.length === 0) return <p className="muted plan-tree-empty">沒有變動</p>;
  return (
    <ul className="plan-tree">
      {nodes.map((n) => (
        <li key={n.path}>
          <span className={`plan-node ${n.mark ? `mark-${n.mark}` : ""}`} title={n.note || n.path}>
            {n.dir ? "📁 " : ""}
            {n.name}
            {n.mark && <span className="plan-mark">{MARK_LABELS[n.mark]}</span>}
          </span>
          {n.children.length > 0 && <PreviewTree nodes={n.children} />}
        </li>
      ))}
    </ul>
  );
}

/**
 * The reorganization plan the agent handed in: every item with its reason,
 * the tree before and after, and what the change does to links. Nothing
 * changes until 套用; closing it is the same as 取消. Either way the agent is
 * told how it went.
 */
export function PlanDialog() {
  const plan = useStore((s) => s.plan);
  const checkPlan = useStore((s) => s.checkPlan);
  const applyPlan = useStore((s) => s.applyPlan);
  const dismissPlan = useStore((s) => s.dismissPlan);
  const tree = useStore((s) => s.tree);
  const workspaceId = useStore((s) => s.config.activeWorkspaceId);
  const folders = useStore((s) => activeWorkspace(s.config)?.folders ?? []);
  const [selected, setSelected] = useState<boolean[]>([]);
  const [because, setBecause] = useState<Record<number, string>>({});
  const [preview, setPreview] = useState<PlanPreview | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!workspaceId) return;
    void checkPlan();
    const timer = setInterval(() => void checkPlan(), CHECK_MS);
    return () => clearInterval(timer);
  }, [workspaceId, checkPlan]);

  // A new plan starts with everything that can be done selected.
  const stamp = plan?.stamp;
  useEffect(() => {
    setSelected(plan ? plan.items.map((item) => !item.invalid) : []);
    setBecause({});
    setPreview(null);
  }, [stamp]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!plan || !workspaceId || plan.error || selected.length !== plan.items.length) return;
    let current = true;
    const timer = setTimeout(() => {
      api
        .planPreview(workspaceId, selected)
        .then((p) => current && setPreview(p))
        .catch(() => current && setPreview(null));
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [plan, workspaceId, selected]);

  const trees = useMemo(
    () => (plan ? previewTrees(tree, plan.items, selected) : { before: [], after: [] }),
    [plan, tree, selected],
  );

  useEffect(() => {
    if (!plan) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.stopPropagation();
        void cancel();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  if (!plan || !workspaceId) return null;

  const tell = (text: string) => useTerminal.getState().submit(workspaceId, text, "整理計畫的結果", { send: true });

  const cancel = async () => {
    const items = plan.items;
    await dismissPlan();
    if (!plan.error) tell(planReport(items, null));
  };

  const apply = async () => {
    setBusy(true);
    const items = plan.items;
    const chosen = [...selected];
    const applied = await applyPlan(chosen);
    setBusy(false);
    if (applied) tell(planReport(items, { applied, selected: chosen }));
  };

  const toggle = (i: number, on: boolean) => {
    const result = toggleItem(plan.items, selected, i, on);
    setSelected(result.selected);
    const next = { ...because };
    delete next[i];
    for (const [k, why] of Object.entries(result.because)) next[Number(k)] = why;
    for (const k of Object.keys(next)) if (result.selected[Number(k)]) delete next[Number(k)];
    setBecause(next);
  };

  /** A path as "folder/…/name" from the workspace folder it is in. */
  const shown = (path: string) => {
    const root = folders.find((f) => isInside(path, f));
    if (!root) return path;
    return [basename(root), ...path.slice(root.replace(/[\\/]+$/, "").length).split(/[\\/]/).filter(Boolean)].join("/");
  };

  const count = selected.filter(Boolean).length;
  const broken = new Map(preview?.broken ?? []);
  const linkDocs = preview?.updated.length ?? 0;

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && void cancel()}>
      <div className="modal plan-dialog" role="dialog" aria-modal="true" aria-labelledby="plan-title">
        <h2 id="plan-title">agent 提議的整理計畫</h2>
        {plan.error ? (
          <>
            <p className="plan-error">{plan.error}</p>
            <p className="muted">請 agent 重新送出計畫。</p>
            <div className="modal-actions">
              <button autoFocus onClick={() => void cancel()}>
                關閉
              </button>
            </div>
          </>
        ) : (
          <>
            {plan.summary && <p className="plan-summary">{plan.summary}</p>}
            <p className="muted plan-hint">
              勾選要套用的項目。按下「套用」之前，任何檔案都不會變動；套用後可以在通知上復原（刪除的項目除外，要從資源回收筒救回）。
            </p>
            <div className="plan-bulk">
              <button onClick={() => setSelected(plan.items.map((item) => !item.invalid))}>全選</button>
              <button onClick={() => setSelected(plan.items.map(() => false))}>全不選</button>
            </div>
            <ol className="plan-items">
              {plan.items.map((item, i) => {
                const problem = item.invalid ?? (selected[i] ? preview?.problems[i] : null);
                const links = broken.get(i);
                return (
                  <li key={i} className={`plan-item op-${item.op}${selected[i] ? "" : " off"}`}>
                    <label>
                      <input
                        type="checkbox"
                        checked={Boolean(selected[i])}
                        disabled={Boolean(item.invalid) || busy}
                        onChange={(e) => toggle(i, e.target.checked)}
                      />
                      <span className="plan-op">{OP_LABELS[item.op] ?? item.op}</span>
                      <span className="plan-path" title={item.to ? `${item.path}\n→ ${item.to}` : item.path}>
                        {item.path ? shown(item.path) : "（沒有寫路徑）"}
                        {item.isDir && item.op !== "mkdir" && "（資料夾）"}
                        {item.to && (
                          <>
                            {" → "}
                            {item.op === "rename" ? basename(item.to) : shown(item.to)}
                          </>
                        )}
                      </span>
                    </label>
                    {item.reason && <p className="plan-reason">{item.reason}</p>}
                    {problem && <p className="plan-warn">{item.invalid ? "無法執行：" : "現在無法執行，會被略過："}{problem}</p>}
                    {!selected[i] && because[i] && <p className="plan-note">{because[i]}</p>}
                    {item.layout && selected[i] && <p className="plan-warn">這會影響學習主題的主題總覽與全貌圖。</p>}
                    {links && selected[i] && (
                      <details className="plan-warn">
                        <summary>有 {links.length} 份文件連到這裡，刪除後這些連結會失效</summary>
                        <ul>
                          {links.map((p) => (
                            <li key={p}>{shown(p)}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </li>
                );
              })}
            </ol>
            <div className="plan-preview">
              <section>
                <h3>目前</h3>
                <PreviewTree nodes={trees.before} />
              </section>
              <section>
                <h3>整理後</h3>
                <PreviewTree nodes={trees.after} />
              </section>
            </div>
            <p className="plan-effect">
              {count === 0
                ? "沒有勾選任何項目。"
                : linkDocs > 0
                  ? `套用後會更新 ${linkDocs} 份文件中的連結。`
                  : "套用後沒有需要更新的連結。"}
            </p>
            <div className="modal-actions">
              <button disabled={busy} onClick={() => void cancel()}>
                取消
              </button>
              <button className="primary" disabled={busy || count === 0} onClick={() => void apply()}>
                {busy ? "套用中…" : `套用 ${count} 項`}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
