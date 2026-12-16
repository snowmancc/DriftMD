/**
 * The learning loop's quick actions: the fixed messages DriftMD sends the
 * agent of a learning topic. Each names the step of the loop it is about,
 * so an agent that follows the loop (see its instructions) knows what to do.
 */
import { BLUEPRINTS, CONCEPTS, SOURCES, type LearningMode } from "./topic";
import { basename, isInside, joinPath } from "./paths";

/** A blueprint should not have more steps; beyond, the concept is better split up. */
export const MAX_STEPS = 12;

export type NoteKind = "concept" | "source" | "blueprint" | null;

/** What a note of the topic folder is, by where it lives. */
export function noteKind(path: string, topic: string | null): NoteKind {
  if (!topic || !/\.(md|markdown)$/i.test(path)) return null;
  if (isInside(path, joinPath(topic, CONCEPTS))) return "concept";
  if (isInside(path, joinPath(topic, SOURCES))) return "source";
  if (isInside(path, joinPath(topic, BLUEPRINTS))) return "blueprint";
  return null;
}

const name = (path: string) => basename(path).replace(/\.(md|markdown)$/i, "");
/** Points generic agents, which may not have read their instructions, at them. */
const RULES = "（依說明文件中「學習迴圈」的規則）";

export interface Message {
  /** What the small window says is waiting, if it has to wait. */
  name: string;
  text: string;
}

export const actions = {
  startRound: (): Message => ({
    name: "開始一輪",
    text: `開始一輪學習${RULES}：先讀主題地圖與最近的學習日誌，依目前的模式做「定向」，提出這一輪要做什麼，等我同意再開始。`,
  }),
  integrate: (): Message => ({
    name: "收尾整合",
    text: `收尾整合${RULES}：依這段學習的內容做「整合」：更新主題地圖的概念索引與待解問題、調整成熟度，並在學習日誌新增一則紀錄，寫明做了什麼、新增與修改了哪些筆記、新冒出的問題、下一輪建議從哪裡開始。`,
  }),
  quizMe: (): Message => ({
    name: "考考我",
    text: `考考我${RULES}：從最需要檢驗的概念開始出題，一次一題，等我回答後評估對在哪、錯在哪，再出下一題；結束時更新成熟度與上次檢驗日期。`,
  }),
  gather: (): Message => ({
    name: "幫我蒐集",
    text: `幫我蒐集${RULES}：讀主題地圖，找出還沒涵蓋的子領域與待解問題，提出下一個研究計畫（要回答哪些問題、預計新增哪些筆記），等我核准後再開始。`,
  }),
  quizConcept: (path: string): Message => ({
    name: `考我「${name(path)}」`,
    text: `考我這個概念${RULES}：${path}。先讀這份概念筆記；它的前置知識若還是種子或沒有標成熟度，先提醒我並問要不要先補，我說繼續就照常考。針對它出題，一次一題，等我回答後評估再出下一題；結束時更新它的成熟度與上次檢驗日期。`,
  }),
  research: (path: string): Message => ({
    name: `深入研究「${name(path)}」`,
    text: `深入研究這個概念${RULES}：${path}。先讀這份概念筆記與相關的筆記，針對它提出研究計畫（要回答哪些問題、預計新增或補充哪些筆記），等我核准後再開始。`,
  }),
  researchQuestion: (question: string): Message => ({
    name: "幫我研究",
    text: `幫我研究主題地圖待解問題中的這一個${RULES}：「${question}」。先提出研究計畫，等我核准後再開始；找到答案後把它寫進相關的筆記，並把這個問題打勾、連到答案所在的筆記。`,
  }),
  draftBlueprint: (concept: string, target: string): Message => ({
    name: `起草藍圖「${name(concept)}」`,
    text: `建立藍圖${RULES}：依概念筆記 ${concept} 與相關的來源筆記，起草一份藍圖，存成 ${target}（格式見說明文件的「藍圖」）：簡介、你將學到、各個步驟與關鍵概念、圖的定義；屬性標為 撰寫: agent。完成後在這份概念筆記加上連到藍圖的連結。以不超過 ${MAX_STEPS} 步為原則：需要更多步時先不要寫藍圖，改提出把這個概念拆成幾個子概念、各自一份藍圖的計畫，等我核准。`,
  }),
  drawBlueprint: (path: string, steps = 0): Message => ({
    name: `幫我畫圖「${name(path)}」`,
    text: `幫我畫圖${RULES}：${path}。只依我寫的步驟與說明，在「## 圖」一節寫出 blueprint 圖的定義（格式見說明文件的「藍圖」）；不要改寫我的文字。另外在對話中指出漏掉的步驟、順序或說明上的錯誤。${
      steps > MAX_STEPS
        ? `我寫了 ${steps} 步，超過 ${MAX_STEPS} 步：照樣畫，並在對話中建議怎麼把這個概念拆成幾個子概念、各自一份藍圖（只提建議，不要動手）。`
        : ""
    }`,
  }),
  quizBlueprint: (path: string): Message => ({
    name: `考我「${name(path)}」`,
    text: `考考我${RULES}：我剛走完藍圖 ${path}。針對這份藍圖出題，一次一題，等我回答後評估對在哪、錯在哪，再出下一題；結束時依結果更新對應概念筆記的成熟度與上次檢驗日期。`,
  }),
  decompose: (): Message => ({
    name: "幫我拆解",
    text: `幫我拆解這個主題${RULES}：讀主題地圖與所有概念筆記，提出拆解計畫：主題分成哪些分支（概念索引的分組）、既有概念歸到哪裡（上層概念）、要新增哪些還沒有筆記的種子概念、概念之間有哪些關係（前置知識、對比、相關）。等我核准後再寫入；新增的概念標為 撰寫: agent、成熟度: 種子，只修改屬性與概念索引，不改筆記內文。`,
  }),
  checkDecomposition: (): Message => ({
    name: "檢查我的拆解",
    text: `檢查我的拆解${RULES}：讀主題地圖的概念索引與各概念筆記的上層概念、關係，在對話中指出遺漏的概念、放錯位置的概念、錯誤或缺少的關係。不要修改任何檔案，由我自己在全貌圖上調整。`,
  }),
  digestSource: (path: string, mode: LearningMode | null): Message => ({
    name: `整理「${name(path)}」`,
    text:
      mode === "精熟"
        ? `整理成概念筆記${RULES}：${path}。目前是精熟模式：請列出這份來源涉及哪些概念、各自的重點是什麼，讓我自己用自己的話寫概念筆記；不要替我寫。`
        : `整理成概念筆記${RULES}：${path}。把這份來源統整成概念筆記初稿（撰寫: agent、成熟度: 種子），設好上層概念與關係，並更新主題地圖的概念索引。`,
  }),
};
