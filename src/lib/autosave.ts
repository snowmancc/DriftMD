export interface Autosaver {
  /** Ask for a save once things have been quiet for `delay` ms. */
  schedule(): void;
  /**
   * Save now and wait for it, whether or not a save was scheduled. Used
   * before leaving a document, when a change may be too recent to have been
   * scheduled yet. `save` is expected to do nothing when nothing changed.
   */
  flush(): Promise<void>;
  /** Drop a pending save without running it. */
  cancel(): void;
}

/**
 * Debounced saver. Saves never overlap: a save requested while another is
 * running starts after it finishes. `save` must not throw; it reports its
 * own failures.
 */
export function createAutosaver(save: () => Promise<void>, delay = 800): Autosaver {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let chain: Promise<void> = Promise.resolve();

  const run = () => {
    chain = chain.then(save, save);
    return chain;
  };

  const cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  return {
    schedule() {
      cancel();
      timer = setTimeout(() => {
        timer = null;
        void run();
      }, delay);
    },
    flush() {
      cancel();
      return run();
    },
    cancel,
  };
}
