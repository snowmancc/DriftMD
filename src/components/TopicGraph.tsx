import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { errorMessage } from "../lib/api";
import { existingBlueprint } from "../lib/blueprintFiles";
import { actions } from "../lib/learning";
import { addConcept, addRelation, changeRelation, clearMapHistory, moveToGroup, redoMapEdit, setParent, undoMapEdit, useMapHistory } from "../lib/topicEdits";
import { RELATION_TYPES, type Concept, type RelationType } from "../lib/topicData";
import { buildTree, firstFolded, layoutTree, NODE_H, NODE_W, RELATION_STYLE, UNSORTED, type GraphNode, type Placed } from "../lib/topicGraph";
import { useStore } from "../state/store";
import { useTopic } from "../state/topic";
import { useTopicData } from "../state/useTopicData";
import { MissingMap, openOrMakeBlueprint, sendToAgent, useAgentAnswering } from "./Learning";
import { MaturityTag } from "./TopicOverview";

type Filter = "all" | RelationType | "none";
interface View {
  zoom: number;
  x: number;
  y: number;
  folded: string[];
}
type Popup =
  | { kind: "node"; x: number; y: number; node: GraphNode }
  | { kind: "pick"; x: number; y: number; from: Concept; to: Concept }
  | { kind: "relation"; x: number; y: number; concept: Concept; relation: { type: RelationType; target: string } }
  | { kind: "add"; x: number; y: number; place: { parent: string } | { group: string } };

const viewKey = (folder: string) => `driftmd.topic-map:${folder.toLowerCase()}`;
const maturityClass = (c: Concept | null) =>
  !c ? "" : c.maturity === "種子" ? "m-seed" : c.maturity === "成長中" ? "m-growing" : c.maturity === "穩固" ? "m-solid" : "m-none";

function loadView(folder: string): View {
  try {
    const saved = JSON.parse(localStorage.getItem(viewKey(folder)) ?? "null");
    if (saved && typeof saved.zoom === "number") return { zoom: saved.zoom, x: saved.x ?? 0, y: saved.y ?? 0, folded: saved.folded ?? [] };
  } catch {
    // Start afresh.
  }
  return { zoom: 1, x: 0, y: 0, folded: [] };
}

/** A small popup menu at a place of the window. */
function Floating({ x, y, close, children, label }: { x: number; y: number; close: () => void; children: ReactNode; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setPos({
      left: Math.max(4, Math.min(x, window.innerWidth - el.offsetWidth - 4)),
      top: Math.max(4, Math.min(y, window.innerHeight - el.offsetHeight - 4)),
    });
  }, [x, y]);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [close]);
  return (
    <div ref={ref} className="context-menu graph-popup" role="menu" aria-label={label} style={pos} onContextMenu={(e) => e.preventDefault()}>
      {children}
    </div>
  );
}

/**
 * The topic map: the topic's concepts as a tree, their relations across it,
 * each node colored by how well it is known. The structure can be changed
 * here; every change is written to the notes' properties and the map.
 */
export function TopicGraph({ shown }: { shown: boolean }) {
  const folder = useTopic((s) => s.folder)!;
  const name = useTopic((s) => s.name);
  const mode = useTopic((s) => s.mode);
  const map = useTopic((s) => s.map);
  const missing = useTopic((s) => s.missing);
  const openFile = useStore((s) => s.openFile);
  useStore((s) => s.tree);
  const { data, loaded } = useTopicData();
  const answering = useAgentAnswering();
  // Nothing remembered yet: the first time this topic's map opens.
  const [firstTime, setFirstTime] = useState(() => localStorage.getItem(viewKey(folder)) === null);
  const [view, setView] = useState<View>(() => loadView(folder));
  const [filter, setFilter] = useState<Filter>("all");
  const [hover, setHover] = useState<{ node: GraphNode; x: number; y: number } | null>(null);
  const [popup, setPopup] = useState<Popup | null>(null);
  const [drag, setDrag] = useState<{ id: string; kind: "move" | "link"; x: number; y: number } | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const boxRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    localStorage.setItem(viewKey(folder), JSON.stringify(view));
  }, [folder, view]);

  const lastDone = useMapHistory((h) => h.done[h.done.length - 1]);
  const lastUndone = useMapHistory((h) => h.undone[h.undone.length - 1]);
  const historyBusy = useMapHistory((h) => h.busy);
  // The changes can be taken back while the map is open.
  useEffect(() => clearMapHistory, [folder]);
  useEffect(() => {
    if (!shown) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      // Typing somewhere keeps its own undo.
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.closest(".xterm"))) return;
      e.preventDefault();
      if (key === "y" || e.shiftKey) void redoMapEdit();
      else void undoMapEdit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shown]);
  const tree = useMemo(() => buildTree(name, data), [name, data]);
  useEffect(() => {
    if (!firstTime || !loaded) return;
    setFirstTime(false);
    const folds = firstFolded(tree, data.concepts.length);
    if (folds.length > 0) setView((v) => ({ ...v, folded: folds }));
  }, [firstTime, loaded, tree, data.concepts.length]);
  const folded = useMemo(() => new Set(view.folded), [view.folded]);
  const { placed, width, height } = useMemo(() => layoutTree(tree, folded), [tree, folded]);
  const byId = useMemo(() => new Map(placed.map((p) => [p.node.id, p])), [placed]);
  const byName = useMemo(() => {
    const m = new Map<string, Placed>();
    for (const p of placed) if (p.node.concept) m.set(p.node.concept.name.toLowerCase(), p);
    return m;
  }, [placed]);
  const parentOf = useMemo(() => {
    const m = new Map<string, GraphNode>();
    const walk = (n: GraphNode) => n.children.forEach((c) => (m.set(c.id, n), walk(c)));
    walk(tree);
    return m;
  }, [tree]);

  if (!shown) return null;
  if (missing) {
    return (
      <div className="topic-graph">
        <MissingMap />
      </div>
    );
  }

  const fail = (e: unknown) => useStore.getState().setError(errorMessage(e));
  const toggleFold = (id: string) =>
    setView((v) => ({ ...v, folded: v.folded.includes(id) ? v.folded.filter((f) => f !== id) : [...v.folded, id] }));

  /** The node under a point of the window, from the SVG's own coordinates. */
  const nodeAt = (clientX: number, clientY: number): Placed | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const box = svg.getBoundingClientRect();
    const x = (clientX - box.left - view.x) / view.zoom;
    const y = (clientY - box.top - view.y) / view.zoom;
    return placed.find((p) => x >= p.x && x <= p.x + NODE_W && y >= p.y && y <= p.y + NODE_H) ?? null;
  };
  const isUnder = (child: GraphNode, ancestor: GraphNode): boolean => {
    for (let p = parentOf.get(child.id); p; p = parentOf.get(p.id)) if (p.id === ancestor.id) return true;
    return false;
  };

  const startDrag = (e: ReactPointerEvent, node: GraphNode, kind: "move" | "link") => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const start = { x: e.clientX, y: e.clientY };
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 6) return;
      moved = true;
      setDrag({ id: node.id, kind, x: ev.clientX, y: ev.clientY });
      const over = nodeAt(ev.clientX, ev.clientY);
      setDropOn(over && over.node.id !== node.id ? over.node.id : null);
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setDrag(null);
      setDropOn(null);
      if (!moved) {
        if (kind === "move" && node.concept) void openFile(node.concept.path);
        return;
      }
      const target = nodeAt(ev.clientX, ev.clientY)?.node;
      if (!target || target.id === node.id || !node.concept) return;
      if (kind === "link") {
        if (target.concept) setPopup({ kind: "pick", x: ev.clientX, y: ev.clientY, from: node.concept, to: target.concept });
        return;
      }
      // Moving under one of its own descendants would make a loop.
      if (isUnder(target, node)) {
        useStore.getState().setError("不能把概念移到它自己底下的概念裡。");
        return;
      }
      if (target.kind === "concept" && target.concept) void setParent(node.concept, target.concept.name).catch(fail);
      else if (target.kind === "group" && target.label === UNSORTED) void setParent(node.concept, null).catch(fail);
      else if (target.kind === "group" && map) void moveToGroup(map, node.concept, target.label).catch(fail);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const startPan = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    const start = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
    const move = (ev: PointerEvent) => setView((v) => ({ ...v, x: start.vx + ev.clientX - start.x, y: start.vy + ev.clientY - start.y }));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const zoomBy = (factor: number, cx?: number, cy?: number) =>
    setView((v) => {
      const zoom = Math.min(3, Math.max(0.3, v.zoom * factor));
      const box = svgRef.current?.getBoundingClientRect();
      const px = cx !== undefined && box ? cx - box.left : (box?.width ?? 0) / 2;
      const py = cy !== undefined && box ? cy - box.top : (box?.height ?? 0) / 2;
      // Keep the point under the cursor where it is.
      return { ...v, zoom, x: px - ((px - v.x) * zoom) / v.zoom, y: py - ((py - v.y) * zoom) / v.zoom };
    });
  const fit = () => {
    const box = boxRef.current?.getBoundingClientRect();
    if (!box) return;
    const zoom = Math.min(1.2, Math.max(0.3, Math.min(box.width / width, (box.height - 10) / height)));
    setView((v) => ({ ...v, zoom, x: (box.width - width * zoom) / 2, y: 4 }));
  };

  const relations: { from: Placed; to: Placed; type: RelationType; owner: Concept; target: string }[] = [];
  if (filter !== "none") {
    for (const p of placed) {
      const c = p.node.concept;
      if (!c) continue;
      for (const r of c.relations) {
        if (filter !== "all" && filter !== r.type) continue;
        const other = byName.get(r.target.toLowerCase());
        if (!other) continue;
        // 前置知識: the arrow goes from what is needed to what needs it.
        relations.push(r.type === "前置知識" ? { from: other, to: p, type: r.type, owner: c, target: r.target } : { from: p, to: other, type: r.type, owner: c, target: r.target });
      }
    }
  }

  const center = (p: Placed) => ({ x: p.x + NODE_W / 2, y: p.y + NODE_H / 2 });
  const dragFrom = drag ? byId.get(drag.id) : null;
  const svgBox = svgRef.current?.getBoundingClientRect();

  return (
    <div className="graph">
      <div className="graph-bar">
        <h1>{name} 全貌圖</h1>
        <span className="spacer" />
        <label>
          關係
          <select value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
            <option value="all">全部顯示</option>
            {RELATION_TYPES.map((t) => (
              <option key={t} value={t}>
                只看{t}
              </option>
            ))}
            <option value="none">隱藏關係</option>
          </select>
        </label>
        <button onClick={() => zoomBy(1.2)} aria-label="放大">
          ＋
        </button>
        <button onClick={() => zoomBy(1 / 1.2)} aria-label="縮小">
          －
        </button>
        <button onClick={fit}>符合大小</button>
        <button
          disabled={!lastDone || historyBusy}
          title={lastDone ? `復原：${lastDone.label}（Ctrl+Z）` : "沒有可以復原的調整"}
          onClick={() => void undoMapEdit()}
        >
          復原
        </button>
        <button
          disabled={!lastUndone || historyBusy}
          title={lastUndone ? `重做：${lastUndone.label}（Ctrl+Y）` : "沒有可以重做的調整"}
          onClick={() => void redoMapEdit()}
        >
          重做
        </button>
        {mode === "探索" ? (
          <button disabled={answering} onClick={() => sendToAgent(actions.decompose())} title="agent 提出拆解計畫，核准後寫入">
            幫我拆解
          </button>
        ) : (
          <button disabled={answering} onClick={() => sendToAgent(actions.checkDecomposition())} title="agent 在對話中指出問題，不改檔案">
            檢查我的拆解
          </button>
        )}
      </div>
      <div className="graph-legend">
        {(["種子", "成長中", "穩固", ""] as const).map((m) => (
          <MaturityTag key={m || "none"} value={m} />
        ))}
        <span className="graph-legend-item">
          <span className="graph-agent-mark" aria-hidden="true">
            A
          </span>
          agent 撰寫、還沒親自驗證
        </span>
        {RELATION_TYPES.map((t) => (
          <span key={t} className="graph-legend-item">
            <svg width="28" height="8" aria-hidden="true">
              <line x1="0" y1="4" x2="28" y2="4" className="graph-rel" strokeDasharray={RELATION_STYLE[t].dash} />
            </svg>
            {RELATION_STYLE[t].label}
          </span>
        ))}
        <span className="muted graph-hint">拖曳節點到另一個節點或分組上，改變它的位置；從節點右下的圓點拖到另一個節點，建立關係。</span>
      </div>
      <div
        className="graph-box"
        ref={boxRef}
        onWheel={(e) => {
          e.preventDefault();
          zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX, e.clientY);
        }}
      >
        {!loaded ? (
          <p className="muted">讀取中…</p>
        ) : (
          <svg ref={svgRef} className="graph-svg" onPointerDown={startPan} role="img" aria-label={`${name} 的全貌圖`}>
            <defs>
              <marker id="graph-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
                <path d="M0 0 L10 5 L0 10 z" className="graph-arrow" />
              </marker>
            </defs>
            <g transform={`translate(${view.x} ${view.y}) scale(${view.zoom})`}>
              {placed.map((p) => {
                const parent = parentOf.get(p.node.id);
                const from = parent ? byId.get(parent.id) : null;
                if (!from) return null;
                const x1 = from.x + NODE_W;
                const y1 = from.y + NODE_H / 2;
                const x2 = p.x;
                const y2 = p.y + NODE_H / 2;
                const mid = (x1 + x2) / 2;
                return <path key={`e-${p.node.id}`} className="graph-edge" d={`M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`} />;
              })}
              {relations.map((r, i) => {
                const a = center(r.from);
                const b = center(r.to);
                const bend = 40;
                const d = `M ${a.x} ${a.y} Q ${(a.x + b.x) / 2 + bend} ${(a.y + b.y) / 2 - bend} ${b.x} ${b.y}`;
                return (
                  <g
                    key={`r-${i}`}
                    className="graph-rel-group"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) =>
                      setPopup({ kind: "relation", x: e.clientX, y: e.clientY, concept: r.owner, relation: { type: r.type, target: r.target } })
                    }
                  >
                    <title>{`${r.owner.name}：${r.type} ${r.target}`}</title>
                    <path d={d} className="graph-rel-hit" />
                    <path
                      d={d}
                      className="graph-rel"
                      strokeDasharray={RELATION_STYLE[r.type].dash}
                      markerEnd={r.type === "前置知識" ? "url(#graph-arrow)" : undefined}
                    />
                  </g>
                );
              })}
              {placed.map((p) => {
                const c = p.node.concept;
                const blueprint = c ? (c.blueprint ?? existingBlueprint(folder, c.path)) : null;
                const hasKids = p.node.children.length > 0;
                return (
                  <g
                    key={p.node.id}
                    data-node={p.node.label}
                    transform={`translate(${p.x} ${p.y})`}
                    className={`graph-node graph-${p.node.kind} ${maturityClass(c)}${dropOn === p.node.id ? " is-drop" : ""}${drag?.id === p.node.id ? " is-dragged" : ""}`}
                    onPointerDown={(e) => (c ? startDrag(e, p.node, "move") : e.stopPropagation())}
                    onPointerEnter={(e) => c && setHover({ node: p.node, x: e.clientX, y: e.clientY })}
                    onPointerLeave={() => setHover(null)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      if (p.node.kind !== "topic") setPopup({ kind: "node", x: e.clientX, y: e.clientY, node: p.node });
                    }}
                  >
                    <rect width={NODE_W} height={NODE_H} rx={8} />
                    <text x={12} y={NODE_H / 2 + 5}>
                      {p.node.label.length > 9 ? `${p.node.label.slice(0, 9)}…` : p.node.label}
                    </text>
                    {c?.author === "agent" && (
                      <g className="graph-agent">
                        <circle cx={NODE_W - 10} cy={0} r={8} />
                        <text x={NODE_W - 10} y={4} textAnchor="middle">
                          A
                        </text>
                      </g>
                    )}
                    {blueprint && (
                      <g
                        className="graph-blueprint"
                        transform={`translate(${NODE_W - (hasKids ? 46 : 28)} ${NODE_H / 2 - 9})`}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() => void openFile(blueprint)}
                      >
                        <title>開啟藍圖</title>
                        <rect width={18} height={18} rx={3} className="graph-blueprint-hit" />
                        <path d="M5 3h6l3 3v9H5z M11 3v3h3 M7 9h5 M7 12h5" />
                      </g>
                    )}
                    {hasKids && (
                      <g
                        className="graph-fold"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() => toggleFold(p.node.id)}
                      >
                        <title>{p.folded ? "展開" : "收合"}</title>
                        <circle cx={NODE_W} cy={NODE_H / 2} r={8} />
                        <text x={NODE_W} y={NODE_H / 2 + 4} textAnchor="middle">
                          {p.folded ? "+" : "−"}
                        </text>
                      </g>
                    )}
                    {c && (
                      <circle
                        className="graph-handle"
                        cx={NODE_W - 4}
                        cy={NODE_H - 4}
                        r={5}
                        onPointerDown={(e) => startDrag(e, p.node, "link")}
                      >
                        <title>拖到另一個節點建立關係</title>
                      </circle>
                    )}
                  </g>
                );
              })}
              {drag?.kind === "link" && dragFrom && svgBox && (
                <line
                  className="graph-rel graph-rel-drawing"
                  x1={center(dragFrom).x}
                  y1={center(dragFrom).y}
                  x2={(drag.x - svgBox.left - view.x) / view.zoom}
                  y2={(drag.y - svgBox.top - view.y) / view.zoom}
                />
              )}
            </g>
          </svg>
        )}
        {data.concepts.length === 0 && loaded && (
          <p className="graph-empty muted">還沒有概念筆記。{mode === "探索" ? "按「幫我拆解」請 agent 提出拆解計畫，" : ""}或在分組上按右鍵新增概念。</p>
        )}
      </div>

      {hover?.node.concept && !drag && (
        <div className="graph-tip" style={{ left: hover.x + 14, top: hover.y + 14 }} role="tooltip">
          <strong>{hover.node.concept.name}</strong>
          <MaturityTag value={hover.node.concept.maturity} />
          <span className="muted">上次檢驗：{hover.node.concept.checked || "沒檢驗過"}</span>
          {hover.node.lostParent && <span className="muted">上層概念「{hover.node.concept.parent}」找不到</span>}
          {hover.node.concept.summary && <span>{hover.node.concept.summary.slice(0, 120)}</span>}
        </div>
      )}

      {popup?.kind === "node" && (
        <Floating x={popup.x} y={popup.y} close={() => setPopup(null)} label={popup.node.label}>
          {popup.node.concept ? (
            <>
              <button role="menuitem" onClick={() => (setPopup(null), void openFile(popup.node.concept!.path))}>
                開啟筆記
              </button>
              <div className="menu-sep" role="separator" />
              <button role="menuitem" disabled={answering} onClick={() => (setPopup(null), sendToAgent(actions.quizConcept(popup.node.concept!.path)))}>
                考我這個概念
              </button>
              <button role="menuitem" disabled={answering} onClick={() => (setPopup(null), sendToAgent(actions.research(popup.node.concept!.path)))}>
                深入研究
              </button>
              <button role="menuitem" onClick={() => (setPopup(null), void openOrMakeBlueprint(popup.node.concept!.path))}>
                {existingBlueprint(folder, popup.node.concept.path) ? "開啟藍圖" : "建立藍圖"}
              </button>
              <div className="menu-sep" role="separator" />
              <button
                role="menuitem"
                onClick={() => {
                  setNewName("");
                  setPopup({ kind: "add", x: popup.x, y: popup.y, place: { parent: popup.node.concept!.name } });
                }}
              >
                新增子概念…
              </button>
            </>
          ) : (
            <button
              role="menuitem"
              onClick={() => {
                setNewName("");
                // 未分類 is not a group of the index: the new note is just not listed.
                setPopup({ kind: "add", x: popup.x, y: popup.y, place: { group: popup.node.label === UNSORTED ? "" : popup.node.label } });
              }}
            >
              在「{popup.node.label}」新增概念…
            </button>
          )}
        </Floating>
      )}

      {popup?.kind === "pick" && (
        <Floating x={popup.x} y={popup.y} close={() => setPopup(null)} label="關係的類型">
          <p className="graph-popup-title">「{popup.from.name}」和「{popup.to.name}」的關係</p>
          <button role="menuitem" onClick={() => (setPopup(null), void addRelation(popup.from, "前置知識", popup.to.name).catch(fail))}>
            前置知識：要先懂「{popup.to.name}」才能懂「{popup.from.name}」
          </button>
          <button role="menuitem" onClick={() => (setPopup(null), void addRelation(popup.from, "對比", popup.to.name).catch(fail))}>
            對比：容易混淆、值得比較
          </button>
          <button role="menuitem" onClick={() => (setPopup(null), void addRelation(popup.from, "相關", popup.to.name).catch(fail))}>
            相關
          </button>
        </Floating>
      )}

      {popup?.kind === "relation" && (
        <Floating x={popup.x} y={popup.y} close={() => setPopup(null)} label="關係">
          <p className="graph-popup-title">
            「{popup.concept.name}」：{popup.relation.type}「{popup.relation.target}」
          </p>
          {RELATION_TYPES.filter((t) => t !== popup.relation.type).map((t) => (
            <button key={t} role="menuitem" onClick={() => (setPopup(null), void changeRelation(popup.concept, popup.relation, t).catch(fail))}>
              改為{t}
            </button>
          ))}
          <button role="menuitem" className="menu-danger" onClick={() => (setPopup(null), void changeRelation(popup.concept, popup.relation, null).catch(fail))}>
            刪除這個關係
          </button>
        </Floating>
      )}

      {popup?.kind === "add" && (
        <Floating x={popup.x} y={popup.y} close={() => setPopup(null)} label="新增概念">
          <form
            className="graph-add"
            onSubmit={(e) => {
              e.preventDefault();
              const name = newName.trim();
              if (!name || !map) return;
              setPopup(null);
              void addConcept(folder, map, name, popup.place).catch(fail);
            }}
          >
            <label>
              {"parent" in popup.place
                ? `「${popup.place.parent}」底下的新概念`
                : `「${popup.place.group || UNSORTED}」的新概念`}
              <input autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="概念名稱" />
            </label>
            <button type="submit" className="primary" disabled={!newName.trim()}>
              新增
            </button>
          </form>
        </Floating>
      )}
    </div>
  );
}
