import { create } from "zustand";
import {
  api,
  errorMessage,
  type AgentMode,
  type AgentStatus,
  type SessionInfo,
  type SessionKind,
} from "../lib/api";
import { connectTerminal, disposeTerminal } from "../lib/terminals";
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
      });
      disposeTerminal(workspaceId);
    },
  };
});
