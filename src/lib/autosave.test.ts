import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAutosaver } from "./autosave";

describe("createAutosaver", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("saves once after the quiet period, restarting on each schedule", async () => {
    const save = vi.fn(async () => {});
    const saver = createAutosaver(save, 800);
    saver.schedule();
    await vi.advanceTimersByTimeAsync(500);
    saver.schedule();
    await vi.advanceTimersByTimeAsync(500);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("flush saves a pending change immediately", async () => {
    const save = vi.fn(async () => {});
    const saver = createAutosaver(save, 800);
    saver.schedule();
    await saver.flush();
    expect(save).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("flush saves even when nothing was scheduled", async () => {
    // A change can be too recent for the editor to have reported it.
    const save = vi.fn(async () => {});
    const saver = createAutosaver(save, 800);
    await saver.flush();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("flush waits for a save that is already running", async () => {
    let finish!: () => void;
    let done = false;
    const save = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = () => {
              done = true;
              resolve();
            };
          }),
      )
      .mockResolvedValue(undefined);
    const saver = createAutosaver(save, 100);
    saver.schedule();
    await vi.advanceTimersByTimeAsync(100);
    expect(save).toHaveBeenCalledTimes(1);

    let flushed = false;
    const flushing = saver.flush().then(() => {
      flushed = true;
    });
    await Promise.resolve();
    expect(flushed).toBe(false);
    finish();
    await flushing;
    expect(done).toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("never runs two saves at once", async () => {
    let running = 0;
    let maxRunning = 0;
    const resolvers: Array<() => void> = [];
    const save = vi.fn(() => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      return new Promise<void>((resolve) => {
        resolvers.push(() => {
          running -= 1;
          resolve();
        });
      });
    });
    const saver = createAutosaver(save, 100);
    saver.schedule();
    await vi.advanceTimersByTimeAsync(100);
    saver.schedule();
    const flushing = saver.flush();
    await Promise.resolve();
    expect(save).toHaveBeenCalledTimes(1);
    resolvers[0]();
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(2);
    resolvers[1]();
    await flushing;
    expect(maxRunning).toBe(1);
  });

  it("cancel drops the pending save", async () => {
    const save = vi.fn(async () => {});
    const saver = createAutosaver(save, 100);
    saver.schedule();
    saver.cancel();
    await vi.advanceTimersByTimeAsync(500);
    expect(save).not.toHaveBeenCalled();
  });
});
