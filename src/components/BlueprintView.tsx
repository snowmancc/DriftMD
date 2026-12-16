import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  CARD_H,
  CARD_W,
  edgeLine,
  flowKinds,
  layout,
  linkKey,
  litAt,
  parseBlueprint,
  valuesAt,
  type Placed,
} from "../lib/blueprint";
import { actions } from "../lib/learning";
import { useStore } from "../state/store";
import { useTopic } from "../state/topic";
import { BlueprintIcon } from "./BlueprintIcons";
import { sendToAgent, useAgentAnswering } from "./Learning";

/** Up to seven flow kinds keep their own color; more share the last. */
const flowColor = (i: number) => `var(--flow-${Math.min(i, 6) + 1})`;

/** Inline Markdown of a step: links, bold, code. Ctrl+click follows a link. */
function Inline({ text, docPath }: { text: string; docPath: string }) {
  const out: ReactNode[] = [];
  const pattern = /\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|`([^`]+)`/g;
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined) {
      const href = m[2];
      out.push(
        <a
          key={m.index}
          href={href}
          title="按住 Ctrl 點擊開啟"
          onClick={(e) => {
            e.preventDefault();
            if (e.ctrlKey || e.metaKey) void useStore.getState().openLink(docPath, href);
          }}
        >
          {m[1]}
        </a>,
      );
    } else if (m[3] !== undefined) out.push(<strong key={m.index}>{m[3]}</strong>);
    else out.push(<code key={m.index}>{m[4]}</code>);
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}

/** A step's text: paragraphs, lists and code blocks. */
function Prose({ text, docPath }: { text: string; docPath: string }) {
  const blocks = text.split(/\n\s*\n/).filter((b) => b.trim());
  return (
    <>
      {blocks.map((block, i) => {
        if (/^\s*(```|~~~)/.test(block)) {
          return <pre key={i}>{block.replace(/^\s*(```|~~~).*\n?/, "").replace(/\n?\s*(```|~~~)\s*$/, "")}</pre>;
        }
        const lines = block.split("\n");
        if (lines.every((l) => /^\s*[-*+]\s+/.test(l))) {
          return (
            <ul key={i}>
              {lines.map((l, j) => (
                <li key={j}>
                  <Inline text={l.replace(/^\s*[-*+]\s+/, "")} docPath={docPath} />
                </li>
              ))}
            </ul>
          );
        }
        return (
          <p key={i}>
            <Inline text={lines.join(" ")} docPath={docPath} />
          </p>
        );
      })}
    </>
  );
}

const reduceMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
const stepKey = (path: string) => `driftmd.blueprint-step:${path.toLowerCase()}`;

/**
 * A concept blueprint shown step by step: the diagram in the middle lights
 * up and animates as the steps go, the step's text beside it.
 */
export function BlueprintView({
  path,
  content,
  active,
  onToggleGoal,
}: {
  path: string;
  content: string;
  /** Whether it is the shown and focused view: the keys work then. */
  active: boolean;
  onToggleGoal(index: number, done: boolean): void;
}) {
  const bp = useMemo(() => parseBlueprint(content), [content]);
  const mode = useTopic((s) => s.mode);
  const answering = useAgentAnswering();
  const total = Math.max(bp.steps.length, 1);
  const [step, setStep] = useState(() => {
    const saved = Number(localStorage.getItem(stepKey(path)));
    return Number.isFinite(saved) && saved >= 1 ? saved : 1;
  });
  const [paused, setPaused] = useState(false);
  const [replay, setReplay] = useState(0);
  const [zoom, setZoom] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const still = reduceMotion();

  const current = Math.min(Math.max(step, 1), total);
  useEffect(() => {
    localStorage.setItem(stepKey(path), String(current));
  }, [path, current]);

  const go = (n: number) => {
    setStep(Math.min(Math.max(n, 1), total));
    setPaused(false);
    setReplay((r) => r + 1);
  };

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, .ProseMirror, .terminal-dock")) return;
      if (e.key === "ArrowRight") go(current + 1);
      else if (e.key === "ArrowLeft") go(current - 1);
      else if (e.key.toLowerCase() === "r") setReplay((r) => r + 1);
      else if (e.key === " ") setPaused((p) => !p);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    if (paused) svg.pauseAnimations?.();
    else svg.unpauseAnimations?.();
  }, [paused, replay]);

  const thisStep = bp.steps[current - 1];
  const nextStep = bp.steps[current];
  const diagram = bp.diagram;
  const kinds = diagram ? flowKinds(diagram) : [];
  const values = diagram ? valuesAt(diagram, current) : { cards: [], total: null };
  const geometry = diagram && diagram.parts.length > 0 ? layout(diagram.parts) : null;
  const byName = new Map<string, Placed>(geometry?.placed.map((p) => [p.name, p]) ?? []);
  const lit = diagram ? litAt(diagram, current) : { lit: new Set<string>(), fresh: new Set<string>() };
  const flows = diagram?.steps.get(current)?.flows ?? [];

  return (
    <div className={`bp${paused ? " is-paused" : ""}${still ? " is-still" : ""}`}>
      <header className="bp-head">
        <h1>{bp.title}</h1>
        {bp.intro && (
          <div className="bp-intro">
            <Prose text={bp.intro} docPath={path} />
          </div>
        )}
        <p className="muted bp-facts">
          {bp.time && <>預估 {bp.time}・</>}共 {bp.steps.length} 步{bp.author === "agent" && "・由 agent 起草"}
        </p>
        {bp.goals.length > 0 && (
          <fieldset className="bp-goals">
            <legend>你將學到</legend>
            {bp.goals.map((g, i) => (
              <label key={i}>
                <input type="checkbox" checked={g.done} onChange={(e) => onToggleGoal(i, e.target.checked)} />
                <Inline text={g.text} docPath={path} />
              </label>
            ))}
          </fieldset>
        )}
      </header>

      {values.cards.length > 0 && (
        <div className="bp-values" aria-label="數值">
          {values.cards.map((c) => (
            <div key={c.item} className="stat-tile">
              <span className="stat-label">{c.item}</span>
              <span className="stat-value">{c.text ?? "—"}</span>
            </div>
          ))}
          {diagram?.total && (
            <div className="stat-tile bp-total">
              <span className="stat-label">{diagram.total}</span>
              <span className="stat-value">{values.total ?? "—"}</span>
            </div>
          )}
        </div>
      )}

      <div className="bp-main">
        <div className="bp-stage-wrap">
          <div className="bp-stage-tools">
            <button onClick={() => setReplay((r) => r + 1)} title="重播這一步的動畫 (R)">
              重播
            </button>
            <button onClick={() => setPaused((p) => !p)} title="暫停或繼續動畫 (空白鍵)">
              {paused ? "繼續" : "暫停"}
            </button>
            <button onClick={() => setZoom((z) => Math.min((z ?? 1) * 1.25, 4))} title="放大" aria-label="放大">
              ＋
            </button>
            <button onClick={() => setZoom((z) => Math.max((z ?? 1) / 1.25, 0.4))} title="縮小" aria-label="縮小">
              －
            </button>
            {zoom !== null && <button onClick={() => setZoom(null)}>符合大小</button>}
          </div>
          <div
            className="bp-stage"
            ref={stageRef}
            onPointerDown={(e) => {
              const stage = stageRef.current;
              if (!stage || zoom === null) return;
              const start = { x: e.clientX, y: e.clientY, left: stage.scrollLeft, top: stage.scrollTop };
              const move = (ev: PointerEvent) => {
                stage.scrollLeft = start.left - (ev.clientX - start.x);
                stage.scrollTop = start.top - (ev.clientY - start.y);
              };
              const up = () => {
                window.removeEventListener("pointermove", move);
                window.removeEventListener("pointerup", up);
              };
              window.addEventListener("pointermove", move);
              window.addEventListener("pointerup", up);
            }}
          >
            {bp.problems.length > 0 && (
              <div className="bp-problems" role="status">
                <strong>圖的定義有問題，以下是讀得懂的部分：</strong>
                <ul>
                  {bp.problems.slice(0, 8).map((p, i) => (
                    <li key={i}>{p}</li>
                  ))}
                </ul>
              </div>
            )}
            {geometry && diagram && (
              <svg
                key={`${current}:${replay}`}
                ref={svgRef}
                className="bp-svg"
                viewBox={`0 0 ${geometry.width} ${geometry.height}`}
                style={zoom === null ? { width: "100%", maxWidth: geometry.width * 1.4 } : { width: geometry.width * zoom }}
                role="img"
                aria-label={`第 ${current} 步的圖`}
              >
                {diagram.links.map((l) => {
                  const a = byName.get(l.a);
                  const b = byName.get(l.b);
                  if (!a || !b) return null;
                  const key = linkKey(l.a, l.b);
                  const line = edgeLine(a, b);
                  return (
                    <line
                      key={key}
                      {...line}
                      className={`bp-link${lit.lit.has(key) ? " is-lit" : ""}${lit.fresh.has(key) && !still ? " is-fresh" : ""}`}
                    />
                  );
                })}
                {flows.map((f, i) => {
                  const a = byName.get(f.from);
                  const b = byName.get(f.to);
                  if (!a || !b) return null;
                  const line = edgeLine(a, b);
                  // Two flows on one link (there and back) sit side by side.
                  const dx = line.x2 - line.x1;
                  const dy = line.y2 - line.y1;
                  const len = Math.hypot(dx, dy) || 1;
                  const off = 5;
                  const nx = (-dy / len) * off;
                  const ny = (dx / len) * off;
                  const d = `M ${line.x1 + nx} ${line.y1 + ny} L ${line.x2 + nx} ${line.y2 + ny}`;
                  const color = flowColor(kinds.indexOf(f.kind));
                  return (
                    <g key={i} className="bp-flow" style={{ color }}>
                      <title>{`${f.from} → ${f.to}：${f.kind}`}</title>
                      <path d={d} className="bp-flow-line" markerEnd={`url(#bp-arrow-${kinds.indexOf(f.kind)})`} />
                      {!still && (
                        <circle r={5} className="bp-flow-dot" opacity={0}>
                          {/* Hidden until it starts moving, so it never sits at the corner. */}
                          <set attributeName="opacity" to="1" begin={`${0.3 + i * 0.7}s`} fill="freeze" />
                          <animateMotion dur="1.1s" begin={`${0.3 + i * 0.7}s`} fill="freeze" path={d} />
                        </circle>
                      )}
                    </g>
                  );
                })}
                <defs>
                  {kinds.map((k, i) => (
                    <marker
                      key={k}
                      id={`bp-arrow-${i}`}
                      viewBox="0 0 10 10"
                      refX="9"
                      refY="5"
                      markerWidth="7"
                      markerHeight="7"
                      orient="auto-start-reverse"
                    >
                      <path d="M0 0 L10 5 L0 10 z" fill={flowColor(i)} />
                    </marker>
                  ))}
                </defs>
                {geometry.placed.map((p) => (
                  <g
                    key={p.name}
                    transform={`translate(${p.x} ${p.y})`}
                    className={`bp-card${lit.lit.has(p.name) ? " is-lit" : ""}${lit.fresh.has(p.name) && !still ? " is-fresh" : ""}`}
                  >
                    <rect width={CARD_W} height={CARD_H} rx={10} />
                    <BlueprintIcon icon={p.icon} x={12} y={CARD_H / 2 - 11} />
                    <text x={p.icon === "文字" ? CARD_W / 2 : 44} y={CARD_H / 2 + 5} textAnchor={p.icon === "文字" ? "middle" : "start"}>
                      {p.name.length > 7 ? `${p.name.slice(0, 7)}…` : p.name}
                    </text>
                    <title>{p.name}</title>
                  </g>
                ))}
              </svg>
            )}
            {kinds.length > 0 && (
              <ul className="bp-legend" aria-label="流動的類別">
                {kinds.map((k, i) => (
                  <li key={k}>
                    <span className="bp-legend-mark" style={{ background: flowColor(i) }} aria-hidden="true" />
                    {k}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <aside className="bp-side" aria-label="這一步">
          <div className="bp-side-top">
            <p className="bp-count">
              第 {current} 步／共 {bp.steps.length} 步
            </p>
            {(mode === "精熟" || !diagram) && (
              <button
                className="bp-draw"
                disabled={answering}
                title="agent 依你寫的步驟畫出圖的定義，不改你的文字"
                onClick={() => sendToAgent(actions.drawBlueprint(path, bp.steps.length))}
              >
                幫我畫圖
              </button>
            )}
          </div>
          {thisStep ? (
            <>
              <h2>{thisStep.title}</h2>
              <Prose text={thisStep.text} docPath={path} />
              {thisStep.keyConcept && (
                <div className="bp-key">
                  <strong>關鍵概念</strong>
                  <Prose text={thisStep.keyConcept} docPath={path} />
                </div>
              )}
            </>
          ) : (
            <p className="muted">這份藍圖還沒有步驟。步驟寫成「## 1. 標題」。</p>
          )}
          <div className="bp-nav">
            <button disabled={current <= 1} onClick={() => go(current - 1)}>
              ← 上一步
            </button>
            {nextStep ? (
              <button className="primary" onClick={() => go(current + 1)}>
                下一步：{nextStep.title} →
              </button>
            ) : (
              bp.steps.length > 0 && (
                <button
                  className="primary"
                  disabled={answering}
                  title={answering ? "agent 正在回應，請等它說完" : "agent 針對這份藍圖出題，一次一題"}
                  onClick={() => sendToAgent(actions.quizBlueprint(path))}
                >
                  考考我
                </button>
              )
            )}
          </div>
        </aside>
      </div>

      <nav className="bp-steps" aria-label="步驟">
        {bp.steps.map((s, i) => (
          <Fragment key={s.number}>
            <button
              className={i + 1 === current ? "is-current" : undefined}
              aria-current={i + 1 === current ? "step" : undefined}
              onClick={() => go(i + 1)}
              title={s.title}
            >
              <span className="bp-step-no">{i + 1}</span>
              <span className="bp-step-title">{s.title}</span>
            </button>
          </Fragment>
        ))}
      </nav>
      <p className="bp-keys muted">← → 切換步驟・R 重播・空白鍵暫停或繼續</p>
    </div>
  );
}
