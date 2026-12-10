/** How wide a document's text may get in a wide window. */
export type WidthSetting = "normal" | "wide" | "full";

/** Stored values other than "wide"/"full" (including none) mean "normal". */
export function widthSetting(stored: string | null | undefined): WidthSetting {
  return stored === "wide" || stored === "full" ? stored : "normal";
}

const ORDER: WidthSetting[] = ["normal", "wide", "full"];

export function nextWidthSetting(setting: WidthSetting): WidthSetting {
  return ORDER[(ORDER.indexOf(setting) + 1) % ORDER.length];
}

export const WIDTH_LABEL: Record<WidthSetting, string> = {
  normal: "適中",
  wide: "寬",
  full: "全寬",
};
