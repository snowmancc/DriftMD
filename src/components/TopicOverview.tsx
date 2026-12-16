import { useMemo, useState } from "react";
import { actions } from "../lib/learning";
import { today } from "../lib/topic";
import { daysUntil, MATURITIES, type Concept } from "../lib/topicData";
import { TOPIC_GRAPH } from "../lib/views";
import { useStore } from "../state/store";
import { useTopic } from "../state/topic";
import { useTopicData } from "../state/useTopicData";
import { ModeSwitch, sendToAgent, useAgentAnswering } from "./Learning";

const UNMARKED = "未標記";
const UNGROUPED = "未分組";

type Sort = "group" | "checked";

/** A maturity as a small colored mark next to its name: never color alone. */
export function MaturityTag({ value }: { value: string }) {
  const key = value === "種子" ? "seed" : value === "成長中" ? "growing" : value === "穩固" ? "solid" : "none";
  return (
    <span className={`maturity maturity-${key}`}>
      <span className="maturity-dot" aria-hidden="true" />
      {value || UNMARKED}
    </span>
  );
}

/**
 * The topic overview: how far the learning has come, what is still open and
 * what was done lately, read from the topic folder's files. Read-only; every
 * item opens its note, and the learning actions are at hand.
 */
export function TopicOverview() {
  const name = useTopic((s) => s.name);
  const goal = useTopic((s) => s.goal);
  const mode = useTopic((s) => s.mode);
  const targetDate = useTopic((s) => s.targetDate);
  const missing = useTopic((s) => s.missing);
  const map = useTopic((s) => s.map);
  const openFile = useStore((s) => s.openFile);
  const { data, loaded } = useTopicData();
  const answering = useAgentAnswering();
  const [maturity, setMaturity] = useState("全部");
  const [author, setAuthor] = useState("全部");
  const [sort, setSort] = useState<Sort>("group");

  const counts = useMemo(() => {
    const by: Record<string, number> = { 種子: 0, 成長中: 0, 穩固: 0, [UNMARKED]: 0 };
    for (const c of data.concepts) by[c.maturity || UNMARKED] += 1;
    return by;
  }, [data.concepts]);
  const byAgent = data.concepts.filter((c) => c.author === "agent").length;

  const shown = data.concepts.filter(
    (c) =>
      (maturity === "全部" || (c.maturity || UNMARKED) === maturity) &&
      (author === "全部" || (c.author || UNMARKED) === author),
  );
  const groups: { name: string; concepts: Concept[] }[] =
    sort === "checked"
      ? [
          {
            name: "",
            // Never checked first, then the longest ago.
            concepts: [...shown].sort((a, b) => (a.checked || "").localeCompare(b.checked || "") || a.name.localeCompare(b.name)),
          },
        ]
      : [...data.groups, UNGROUPED]
          .map((group) => ({
            name: group,
            concepts: shown
              .filter((c) => (c.group || UNGROUPED) === group)
              // As the concept index lists them; unlisted ones by name.
              .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, undefined, { numeric: true })),
          }))
          .filter((g) => g.concepts.length > 0);

  const days = mode === "精熟" && targetDate ? daysUntil(targetDate, today()) : null;
  const hint = answering ? "agent 正在回應，請等它說完" : undefined;
  const conceptAction = (c: Concept) =>
    mode === "精熟" ? (
      <button disabled={answering} title={hint} onClick={() => sendToAgent(actions.quizConcept(c.path))}>
        考我這個概念
      </button>
    ) : (
      <button disabled={answering} title={hint} onClick={() => sendToAgent(actions.research(c.path))}>
        深入研究
      </button>
    );

  if (missing) {
    return (
      <div className="overview">
        <p className="notice">找不到主題地圖（{map}），無法顯示總覽。</p>
      </div>
    );
  }

  return (
    <div className="overview">
      <header className="overview-head">
        <h1>{name}</h1>
        {goal && <p className="overview-goal">學習目標：{goal}</p>}
        <div className="overview-meta">
          <ModeSwitch />
          {days !== null && (
            <span className="overview-days">
              {days >= 0 ? `離目標日期還有 ${days} 天` : `已超過目標日期 ${-days} 天`}（{targetDate}）
            </span>
          )}
          <span className="spacer" />
          <button onClick={() => void openFile(TOPIC_GRAPH)}>全貌圖</button>
          {map && <button onClick={() => void openFile(map)}>主題地圖</button>}
        </div>
      </header>

      <section className="overview-stats" aria-label="概念統計">
        {[...MATURITIES, UNMARKED].map((m) => (
          <div key={m} className="stat-tile">
            <span className="stat-label">
              <MaturityTag value={m === UNMARKED ? "" : m} />
            </span>
            <span className="stat-value">{counts[m]}</span>
          </div>
        ))}
        <div className="stat-tile">
          <span className="stat-label">agent 撰寫、還沒親自驗證</span>
          <span className="stat-value">{byAgent}</span>
        </div>
      </section>

      <section className="overview-section" aria-labelledby="ov-concepts">
        <div className="overview-section-head">
          <h2 id="ov-concepts">概念（{data.concepts.length}）</h2>
          <span className="spacer" />
          <label>
            成熟度
            <select value={maturity} onChange={(e) => setMaturity(e.target.value)}>
              {["全部", ...MATURITIES, UNMARKED].map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </label>
          <label>
            撰寫
            <select value={author} onChange={(e) => setAuthor(e.target.value)}>
              {["全部", "自己", "agent", UNMARKED].map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </label>
          <label>
            排序
            <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
              <option value="group">依概念索引的分組</option>
              <option value="checked">依上次檢驗（最久的在前）</option>
            </select>
          </label>
        </div>
        {!loaded ? (
          <p className="muted">讀取中…</p>
        ) : data.concepts.length === 0 ? (
          <p className="muted">還沒有概念筆記。概念筆記放在主題資料夾的「概念」裡。</p>
        ) : shown.length === 0 ? (
          <p className="muted">沒有符合篩選條件的概念。</p>
        ) : (
          groups.map((group) => (
            <div key={group.name || "all"} className="overview-group">
              {group.name && <h3>{group.name}</h3>}
              <table className="concept-table">
                <thead>
                  <tr>
                    <th>概念</th>
                    <th>成熟度</th>
                    <th>撰寫</th>
                    <th>上次檢驗</th>
                    <th aria-label="動作" />
                  </tr>
                </thead>
                <tbody>
                  {group.concepts.map((c) => (
                    <tr key={c.path}>
                      <td>
                        <button className="link-button" title={c.path} onClick={() => void openFile(c.path)}>
                          {c.name}
                        </button>
                      </td>
                      <td>
                        <MaturityTag value={c.maturity} />
                      </td>
                      <td>{c.author || <span className="muted">{UNMARKED}</span>}</td>
                      <td>{c.checked || <span className="muted">{c.checked === "" ? "沒檢驗過" : UNMARKED}</span>}</td>
                      <td className="concept-action">{conceptAction(c)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))
        )}
      </section>

      <section className="overview-section" aria-labelledby="ov-questions">
        <h2 id="ov-questions">待解問題（{data.questions.length}）</h2>
        {data.questions.length === 0 ? (
          <p className="muted">主題地圖裡沒有未打勾的問題。</p>
        ) : (
          <ul className="overview-list">
            {data.questions.map((q) => (
              <li key={q.index}>
                <button
                  className="link-button"
                  onClick={() => map && useStore.getState().openAt(map, q.text)}
                  title="在主題地圖中找到這個問題"
                >
                  {q.text}
                </button>
                <button disabled={answering} title={hint} onClick={() => sendToAgent(actions.researchQuestion(q.text))}>
                  幫我研究
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="overview-section" aria-labelledby="ov-journal">
        <h2 id="ov-journal">最近的學習日誌</h2>
        {data.journal.length === 0 ? (
          <p className="muted">還沒有學習日誌。每一輪學習結束時按「收尾整合」，agent 會寫一則。</p>
        ) : (
          <ul className="overview-list journal-list">
            {data.journal.slice(0, 5).map((j) => (
              <li key={j.path}>
                <button className="link-button" onClick={() => void openFile(j.path)}>
                  {j.date}
                </button>
                {j.mode && <span className="journal-mode">{j.mode}</span>}
                <span className="journal-summary">{j.summary || <span className="muted">（沒有摘要）</span>}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
