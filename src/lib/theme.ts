export type ThemeSetting = "system" | "light" | "dark";
export type Theme = "light" | "dark";

/** Stored values other than "light"/"dark" (including none) mean "follow the system". */
export function themeSetting(stored: string | null | undefined): ThemeSetting {
  return stored === "light" || stored === "dark" ? stored : "system";
}

export function resolveTheme(setting: ThemeSetting, systemPrefersDark: boolean): Theme {
  if (setting === "system") return systemPrefersDark ? "dark" : "light";
  return setting;
}

const ORDER: ThemeSetting[] = ["system", "light", "dark"];

export function nextThemeSetting(setting: ThemeSetting): ThemeSetting {
  return ORDER[(ORDER.indexOf(setting) + 1) % ORDER.length];
}

export const THEME_LABEL: Record<ThemeSetting, string> = {
  system: "跟隨系統",
  light: "淺色",
  dark: "深色",
};
