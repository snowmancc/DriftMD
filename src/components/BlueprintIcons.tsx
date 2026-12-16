import type { Icon } from "../lib/blueprint";

/**
 * The built-in icons of blueprint cards: plain line drawings on a 24×24
 * grid, drawn in the card's text color.
 */
const PATHS: Record<Icon, string> = {
  人: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21c0-4 3.6-7 8-7s8 3 8 7",
  電腦: "M3 5h18v11H3z M8 20h8 M12 16v4",
  手機: "M7 2h10v20H7z M11 18h2",
  伺服器: "M4 3h16v6H4z M4 9h16v6H4z M4 15h16v6H4z M7 6h.01 M7 12h.01 M7 18h.01",
  資料庫: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6 M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  雲: "M7 18a4 4 0 0 1-.6-8A6 6 0 0 1 18 9.5a4.3 4.3 0 0 1 0 8.5z",
  文件: "M6 2h8l4 4v16H6z M14 2v4h4 M9 12h6 M9 16h6",
  鎖: "M5 11h14v10H5z M8 11V7a4 4 0 0 1 8 0v4",
  齒輪: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M12 2v3 M12 19v3 M4.2 4.2l2.1 2.1 M17.7 17.7l2.1 2.1 M2 12h3 M19 12h3 M4.2 19.8l2.1-2.1 M17.7 6.3l2.1-2.1",
  訊息: "M4 4h16v12H8l-4 4z",
  儲存: "M3 7h18v12H3z M3 7l2-4h14l2 4 M8 12h8",
  網路: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M3 12h18 M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9 M12 3C9.5 5.5 8.5 8.5 8.5 12s1 6.5 3.5 9",
  群組: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M2 20c0-3.3 3.1-6 7-6s7 2.7 7 6 M17 11a3 3 0 1 0 0-6 M18 14c2.3.7 4 3 4 6",
  時鐘: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 7v5l3 2",
  程式: "M8 8l-4 4 4 4 M16 8l4 4-4 4 M14 5l-4 14",
  文字: "",
};

export function BlueprintIcon({ icon, x, y, size = 22 }: { icon: Icon; x: number; y: number; size?: number }) {
  const d = PATHS[icon];
  if (!d) return null;
  return (
    <g transform={`translate(${x} ${y}) scale(${size / 24})`} aria-hidden="true">
      <path d={d} fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" />
    </g>
  );
}
