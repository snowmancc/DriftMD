import { create } from "zustand";
import {
  api,
  errorMessage,
  type AgentMode,
  type AgentStatus,
  type SessionInfo,
  type SessionKind,
} from "../lib/api";
import {
  connectTerminal,
  disposeTerminal,
  pasteIntoTerminal,
  setInputReadyListener,
  setOutputListener,
  typeIntoTerminal,
} from "../lib/terminals";
import { useStore } from "./store";

interface TerminalState {
  /** Agent environment of each workspace looked at so far. */
  status: Record<string, AgentStatus>;
  /** The session of each workspace: running, or finished and still shown. */
  sessions: Record<string, SessionInfo>;
  /** Exit code of finished sessions, by session id. */
  exitCodes: Record<string, number | null>;
  /** Workspaces whose environment changed after their agent started. */
  stale: Record<string, boolean>;
  /** Workspaces with a start or stop in progress. */
  busy: Record<string, boolean>;
  /**
   * Text handed to a workspace's agent that is not in its input yet, with a
   * short name to show for it.
   */
  pending: Record<string, { text: string; name: string; send: boolean }>;
  /** Workspaces whose program has written output in the last moment: busy answering. */
  responding: Record<string, boolean>;
  /** When each workspace's agent was last started in this run of DriftMD (ms). */
  agentSince: Record<string, number>;

  /** Pick up sessions that are already running (after the view reloads). */
  restore(): Promise<void>;
  loadStatus(workspaceId: string): Promise<void>;
  /**
   * Start a session, ending the workspace's current one first. For the agent,
   * `resume` continues its most recent conversation instead of a new one, and
   * `setup` first sets the environment up for that kind of agent.
   */
  start(
    workspaceId: string,
    kind: SessionKind,
    cwd?: string,
    resume?: boolean,
    setup?: { mode: AgentMode; command: string },
  ): Promise<void>;
  stop(workspaceId: string): Promise<void>;
  /** Forget a finished session so the start screen shows again. */
  dismiss(workspaceId: string): void;
  /**
   * Put `text` into the workspace's agent input, without sending it, so the
   * user can add a question. Shows the small window; if the agent is not
   * running or not taking input yet, the text waits until it is.
   */
  submit(
    workspaceId: string,
    text: string,
    name: string,
    options?: {
      /** Press Enter after it, sending it as a message. */
      send?: boolean;
      /** Start the agent if the environment is enabled and nothing runs. */
      start?: boolean;
    },
  ): void;
  /** Put the waiting text into the agent's input if it can take it now. */
  deliver(workspaceId: string): void;
  cancelPending(workspaceId: string): void;
  /** Rebuild the agent environment from scratch. */
  reset(workspaceId: string): Promise<void>;
  sessionExited(id: string, code: number | null): void;
  envChanged(workspaceId: string): void;
  forget(workspaceId: string): void;
}

/** Callers waiting for a session to end, by session id. */
const exitWaiters = new Map<string, () => void>();

function waitForExit(id: string): Promise<void> {
  return new Promise((resolve) => {
    exitWaiters.set(id, resolve);
    setTimeout(resolve, 5000);
  });
}

const fail = (e: unknown) => useStore.getState().setError(errorMessage(e));

export const useTerminal = create<TerminalState>((set, get) => {
  const setBusy = (workspaceId: string, value: boolean) =>
    set({ busy: { ...get().busy, [workspaceId]: value } });

  const endRunning = async (workspaceId: string) => {
    const current = get().sessions[workspaceId];
    if (!current?.running) return;
    const done = waitForExit(current.id);
    await api.sessionKill(current.id).catch(() => {});
    await done;
  };

  return {
    status: {},
    sessions: {},
    exitCodes: {},
    stale: {},
    busy: {},
    pending: {},
    responding: {},
    agentSince: {},

    async restore() {
      const list = await api.sessionList().catch(() => []);
      for (const info of list) {
        if (!info.running || get().sessions[info.workspaceId]) continue;
        try {
          const attached = await connectTerminal(info.workspaceId, info.kind, info.cwd);
          set({ sessions: { ...get().sessions, [info.workspaceId]: attached } });
        } catch {
          // The session ended meanwhile; nothing to show.
        }
      }
    },

    async loadStatus(workspaceId) {
      try {
        const status = await api.agentStatus(workspaceId);
        set({ status: { ...get().status, [workspaceId]: status } });
      } catch (e) {
        fail(e);
      }
    },

    async start(workspaceId, kind, cwd, resume = false, setup) {
      if (get().busy[workspaceId]) return;
      setBusy(workspaceId, true);
      try {
        await endRunning(workspaceId);
        if (kind === "agent") {
          // Creates the environment on first use; nothing is created when the
          // agent program is missing or too old.
          const status = await api.agentEnable(workspaceId, setup);
          set({ status: { ...get().status, [workspaceId]: status } });
        }
        const info = await connectTerminal(workspaceId, kind, cwd ?? null, resume);
        set({
          sessions: { ...get().sessions, [workspaceId]: info },
          stale: { ...get().stale, [workspaceId]: false },
          ...(kind === "agent" ? { agentSince: { ...get().agentSince, [workspaceId]: Date.now() } } : {}),
        });
      } catch (e) {
        fail(e);
        void get().loadStatus(workspaceId);
      } finally {
        setBusy(workspaceId, false);
      }
    },

    async stop(workspaceId) {
      setBusy(workspaceId, true);
      try {
        await endRunning(workspaceId);
      } finally {
        setBusy(workspaceId, false);
      }
    },

    dismiss(workspaceId) {
      const sessions = { ...get().sessions };
      if (sessions[workspaceId]?.running) return;
      delete sessions[workspaceId];
      set({ sessions, stale: { ...get().stale, [workspaceId]: false } });
    },

    submit(workspaceId, text, name, options = {}) {
      const send = Boolean(options.send);
      set({ pending: { ...get().pending, [workspaceId]: { text, name, send } } });
      useStore.getState().setTerminal(true);
      const session = get().sessions[workspaceId];
      if (options.start && !session?.running && !get().busy[workspaceId]) {
        void (async () => {
          if (!get().status[workspaceId]) await get().loadStatus(workspaceId);
          const status = get().status[workspaceId];
          // Not enabled yet: the start screen shows, and the text waits.
          if (!status?.enabled || get().sessions[workspaceId]?.running) return;
          await get().start(workspaceId, "agent", undefined, status.hasConversation);
        })();
        return;
      }
      get().deliver(workspaceId);
    },

    deliver(workspaceId) {
      const item = get().pending[workspaceId];
      const session = get().sessions[workspaceId];
      // Only an agent: a command line would run the pasted lines.
      if (!item || !session?.running || session.kind !== "agent") return;
      if (!pasteIntoTerminal(workspaceId, session.id, item.text)) return;
      get().cancelPending(workspaceId);
      // The program takes the paste in first; then Enter sends it.
      if (item.send) setTimeout(() => typeIntoTerminal(workspaceId, session.id, "\r"), 200);
    },

    cancelPending(workspaceId) {
      if (!get().pending[workspaceId]) return;
      const pending = { ...get().pending };
      delete pending[workspaceId];
      set({ pending });
    },

    async reset(workspaceId) {
      setBusy(workspaceId, true);
      try {
        const status = await api.agentReset(workspaceId);
        const sessions = { ...get().sessions };
        delete sessions[workspaceId];
        set({
          status: { ...get().status, [workspaceId]: status },
          sessions,
          stale: { ...get().stale, [workspaceId]: false },
        });
      } catch (e) {
        fail(e);
      } finally {
        setBusy(workspaceId, false);
      }
    },

    sessionExited(id, code) {
      exitWaiters.get(id)?.();
      exitWaiters.delete(id);
      const sessions = { ...get().sessions };
      for (const [workspaceId, info] of Object.entries(sessions)) {
        if (info.id === id) sessions[workspaceId] = { ...info, running: false };
      }
      set({ sessions, exitCodes: { ...get().exitCodes, [id]: code } });
      // The session that just ended may have left a conversation to continue.
      for (const [workspaceId, info] of Object.entries(sessions)) {
        if (info.id === id) void get().loadStatus(workspaceId);
      }
    },

    envChanged(workspaceId) {
      const session = get().sessions[workspaceId];
      // Only a running agent is working from the old limits.
      if (session?.running && session.kind === "agent") {
        set({ stale: { ...get().stale, [workspaceId]: true } });
      }
      void get().loadStatus(workspaceId);
    },

    forget(workspaceId) {
      const drop = <T,>(record: Record<string, T>) => {
        const next = { ...record };
        delete next[workspaceId];
        return next;
      };
      set({
        status: drop(get().status),
        sessions: drop(get().sessions),
        stale: drop(get().stale),
        busy: drop(get().busy),
        pending: drop(get().pending),
        responding: drop(get().responding),
        agentSince: drop(get().agentSince),
      });
      disposeTerminal(workspaceId);
    },
  };
});

/**
 * Waiting text goes in once the agent has started and gone quiet: a program
 * that is still starting may show other prompts first.
 */
const quietTimers = new Map<string, ReturnType<typeof setTimeout>>();
setInputReadyListener((workspaceId) => {
  if (!useTerminal.getState().pending[workspaceId]) return;
  clearTimeout(quietTimers.get(workspaceId));
  quietTimers.set(
    workspaceId,
    setTimeout(() => {
      quietTimers.delete(workspaceId);
      useTerminal.getState().deliver(workspaceId);
    }, 700),
  );
});

/**
 * A program is taken to be answering while it keeps writing output: an agent
 * redraws its progress all the time while it works, and is quiet while it
 * waits for input.
 */
const quietAfter = new Map<string, ReturnType<typeof setTimeout>>();
setOutputListener((workspaceId) => {
  const state = useTerminal.getState();
  if (!state.responding[workspaceId]) {
    useTerminal.setState({ responding: { ...state.responding, [workspaceId]: true } });
  }
  clearTimeout(quietAfter.get(workspaceId));
  quietAfter.set(
    workspaceId,
    setTimeout(() => {
      quietAfter.delete(workspaceId);
      const now = useTerminal.getState().responding;
      if (now[workspaceId]) useTerminal.setState({ responding: { ...now, [workspaceId]: false } });
    }, 1200),
  );
});
