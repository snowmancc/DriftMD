/** Messages to the agent when a YouTube video is turned into a note. */
import type { Video } from "./api";
import type { Message } from "./learning";

export function duration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function described(video: Video): string {
  const track = video.track
    ? `，字幕：${video.track.name || video.track.language}（${video.track.auto ? "自動產生" : "上傳者提供"}）`
    : "";
  return `標題「${video.title || "（讀不到）"}」，頻道「${video.channel || "（讀不到）"}」，長度 ${duration(video.lengthSeconds)}${track}`;
}

/** The video can be used and its note is written: the agent fills in the summary. */
export function videoNoteMessage(video: Video, note: string, learning: boolean): Message {
  return {
    name: "影片轉筆記",
    text:
      `影片轉筆記：DriftMD 已從 YouTube 取得這支影片（${video.url}）：${described(video)}，並建立了筆記 ${note}，裡面已有屬性與完整的逐字稿。` +
      `請先向我回報這支影片可以使用，以及上面這些資訊；接著讀這份筆記的逐字稿，把「## 摘要」「## 重點」「## 影片提到的資源」三節中的「（agent 整理中…）」換成整理好的內容：` +
      `用繁體中文撰寫，專有名詞保留原文；重點依段落整理，每段開頭附上逐字稿中對應的時間戳記連結（照逐字稿裡的寫法）；沒有提到其他資源就寫「沒有」。` +
      `不要修改屬性與「## 逐字稿」一節，逐字稿要保持原文、完整。完成後回報筆記的位置。` +
      (learning ? "這是學習主題：這次只整理這一份筆記，不要起草概念筆記、不要考問，也不要更新主題地圖。" : ""),
  };
}

/** The video cannot be used: the agent tells the user why, and nothing is made. */
export function videoUnusableMessage(video: Video): Message {
  return {
    name: "影片轉筆記",
    text:
      `影片轉筆記：DriftMD 從 YouTube 讀取了這支影片（${video.url}）：${described(video)}。結果是無法使用，原因：${video.problem}。` +
      `請向我回報無法使用以及原因，不要建立任何檔案。`,
  };
}
