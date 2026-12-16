import { describe, expect, it } from "vitest";
import { actions, noteKind } from "./learning";

describe("noteKind", () => {
  const topic = "C:\\學習\\系統設計";
  it("tells notes apart by their folder", () => {
    expect(noteKind("C:\\學習\\系統設計\\概念\\快取.md", topic)).toBe("concept");
    expect(noteKind("C:\\學習\\系統設計\\來源\\sub\\文章.md", topic)).toBe("source");
    expect(noteKind("C:\\學習\\系統設計\\藍圖\\請求.md", topic)).toBe("blueprint");
    expect(noteKind("C:\\學習\\系統設計\\主題地圖.md", topic)).toBeNull();
    expect(noteKind("C:\\學習\\系統設計\\概念\\圖.png", topic)).toBeNull();
    expect(noteKind("C:\\其他\\概念\\快取.md", topic)).toBeNull();
    expect(noteKind("C:\\學習\\系統設計\\概念\\快取.md", null)).toBeNull();
  });
});

describe("actions", () => {
  it("name the note and the step", () => {
    const quiz = actions.quizConcept("C:\\t\\概念\\快取.md");
    expect(quiz.name).toBe("考我「快取」");
    expect(quiz.text).toContain("C:\\t\\概念\\快取.md");
    expect(quiz.text).toContain("一次一題");
    expect(actions.digestSource("C:\\t\\來源\\a.md", "精熟").text).toContain("不要替我寫");
    expect(actions.digestSource("C:\\t\\來源\\a.md", "探索").text).toContain("撰寫: agent");
    for (const m of [actions.startRound(), actions.integrate(), actions.quizMe(), actions.gather()]) {
      expect(m.text).not.toContain("\n");
    }
  });

  it("keeps blueprints to twelve steps and suggests splitting the concept beyond", () => {
    expect(actions.draftBlueprint("C:\\t\\概念\\a.md", "C:\\t\\藍圖\\a.md").text).toContain("不超過 12 步");
    expect(actions.drawBlueprint("C:\\t\\藍圖\\a.md", 12).text).not.toContain("超過 12 步");
    expect(actions.drawBlueprint("C:\\t\\藍圖\\a.md", 13).text).toContain("我寫了 13 步，超過 12 步");
    expect(actions.quizConcept("C:\\t\\概念\\a.md").text).toContain("前置知識");
  });
});
