/**
 * The terminal views, one per workspace. Each lives in its own element that is
 * moved into the small window while shown and kept (with its output) while
 * hidden, so shrinking the window or switching workspace loses nothing.
 */
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { api, type SessionInfo, type SessionKind } from "./api";

interface Entry {
  term: Terminal;
  fit: FitAddon;
  el: HTMLDivElement;
  opened: boolean;
  sessionId: string | null;
}

const entries = new Map<string, Entry>();

/** Told when a workspace's program has written output while it takes pasted text. */
let inputReady: ((workspaceId: string) => void) | null = null;

export function setInputReadyListener(listener: (workspaceId: string) => void): void {
  inputReady = listener;
}

/** Told each time a workspace's program writes output. */
let outputSeen: ((workspaceId: string) => void) | null = null;

export function setOutputListener(listener: (workspaceId: string) => void): void {
  outputSeen = listener;
}

function entry(workspaceId: string): Entry {
  const existing = entries.get(workspaceId);
  if (existing) return existing;

  const el = document.createElement("div");
  el.className = "terminal-host";
  const term = new Terminal({
    fontFamily: '"Cascadia Code", Consolas, "SF Mono", Menlo, monospace',
    fontSize: 13,
    cursorBlink: true,
    scrollback: 5000,
    theme: { background: "#17181a", foreground: "#e2e4e8", cursor: "#e2e4e8" },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const created: Entry = { term, fit, el, opened: false, sessionId: null };

  term.onData((data) => {
    if (created.sessionId) api.sessionWrite(created.sessionId, data).catch(() => {});
  });
  term.onResize(({ cols, rows }) => {
    if (created.sessionId) api.sessionResize(created.sessionId, cols, rows).catch(() => {});
  });
  // Ctrl+C copies when text is selected; otherwise it goes to the program.
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== "keydown" || !e.ctrlKey || e.key.toLowerCase() !== "c") return true;
    if (!term.hasSelection()) return !e.shiftKey;
    void navigator.clipboard.writeText(term.getSelection()).catch(() => {});
    term.clearSelection();
    return false;
  });

  entries.set(workspaceId, created);
  return created;
}

function fitNow(e: Entry): void {
  if (!e.opened || !e.el.isConnected || e.el.clientWidth === 0) return;
  try {
    e.fit.fit();
  } catch {
    // Not measurable yet; the next resize tries again.
  }
}

/** Show a workspace's terminal inside `container`. Returns how to hide it. */
export function mountTerminal(workspaceId: string, container: HTMLElement): () => void {
  const e = entry(workspaceId);
  container.appendChild(e.el);
  if (!e.opened) {
    e.term.open(e.el);
    e.opened = true;
  }
  fitNow(e);
  const observer = new ResizeObserver(() => fitNow(e));
  observer.observe(container);
  e.term.focus();
  return () => {
    observer.disconnect();
    e.el.remove();
  };
}

/**
 * Start a session for the workspace, or re-attach to the one it already has;
 * either way the view starts clean and the backend fills it.
 */
export async function connectTerminal(
  workspaceId: string,
  kind: SessionKind,
  cwd: string | null,
  resume = false,
): Promise<SessionInfo> {
  const e = entry(workspaceId);
  e.sessionId = null;
  e.term.reset();
  const info = await api.sessionStart(
    workspaceId,
    kind,
    cwd,
    resume,
    e.term.cols,
    e.term.rows,
    (data) => {
      outputSeen?.(workspaceId);
      e.term.write(data, () => {
        // A program that turns on bracketed paste is ready for pasted text
        // and will not take its lines as separate entries.
        if (e.term.modes.bracketedPasteMode) inputReady?.(workspaceId);
      });
    },
  );
  e.sessionId = info.id;
  // The view may have been resized while the session was starting.
  api.sessionResize(info.id, e.term.cols, e.term.rows).catch(() => {});
  return info;
}

/**
 * Paste `text` into the session's input as one paste, without sending it.
 * Only done while the program has bracketed paste on: otherwise each line of
 * the text would be sent as it arrives. Returns whether it was pasted.
 */
export function pasteIntoTerminal(workspaceId: string, sessionId: string, text: string): boolean {
  const e = entries.get(workspaceId);
  if (!e || e.sessionId !== sessionId || !e.term.modes.bracketedPasteMode) return false;
  e.term.paste(text);
  e.term.focus();
  return true;
}

/** Send keys to the session as if typed (for Enter after a paste). */
export function typeIntoTerminal(workspaceId: string, sessionId: string, keys: string): boolean {
  const e = entries.get(workspaceId);
  if (!e || e.sessionId !== sessionId) return false;
  api.sessionWrite(sessionId, keys).catch(() => {});
  return true;
}

export function focusTerminal(workspaceId: string): void {
  entries.get(workspaceId)?.term.focus();
}

export function disposeTerminal(workspaceId: string): void {
  const e = entries.get(workspaceId);
  if (!e) return;
  e.term.dispose();
  e.el.remove();
  entries.delete(workspaceId);
}
