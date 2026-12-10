import type { TerminalSize } from "./api";

export const DEFAULT_SIZE: TerminalSize = { width: 620, height: 380 };
export const MIN_SIZE: TerminalSize = { width: 380, height: 240 };
/** Gap kept between the small window and the edges of the main window. */
export const MARGIN = 12;

/** Keep the small window inside the main window. */
export function clampSize(size: TerminalSize, viewport: TerminalSize): TerminalSize {
  const fit = (value: number, min: number, room: number) =>
    Math.round(Math.max(Math.min(min, room), Math.min(value, room)));
  return {
    width: fit(size.width, MIN_SIZE.width, viewport.width - MARGIN * 2),
    height: fit(size.height, MIN_SIZE.height, viewport.height - MARGIN * 2),
  };
}
