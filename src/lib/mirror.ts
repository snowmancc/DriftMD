/**
 * A document open in both tab groups has two editors. They are kept identical
 * as you type: every change made in one is applied to the other at once, so
 * there is never a second version to reconcile.
 *
 * This only works while both hold exactly the same document, which the pair
 * establishes when the second editor becomes ready (see `EditorPane`). If a
 * change ever fails to apply, mirroring stops for the pair and the editors
 * fall back to following each other's saves.
 */
export interface MirrorPeer {
  id: string;
  /** Current Markdown, or null while the editor is starting. */
  body(): string | null;
  /** Whether it holds changes that are not in the file yet. */
  hasUnsaved(): boolean;
  /** The document itself, structure and all. */
  docJSON(): unknown | null;
  /** Replace the document; false if that was not possible. */
  setDoc(json: unknown): boolean;
  /** Apply changes made in the other editor; false if they do not fit. */
  applySteps(steps: unknown[]): boolean;
}

interface Pair {
  peers: Map<string, MirrorPeer>;
  synced: boolean;
}

const pairs = new Map<string, Pair>();

/** Register an editor of `path`. Returns how to take it out again. */
export function joinMirror(path: string, peer: MirrorPeer): () => void {
  let pair = pairs.get(path);
  if (!pair) {
    pair = { peers: new Map(), synced: false };
    pairs.set(path, pair);
  }
  // Whoever joins has to show that it matches before anything is mirrored.
  pair.synced = false;
  pair.peers.set(peer.id, peer);
  const joined = pair;
  return () => {
    if (joined.peers.get(peer.id) !== peer) return;
    joined.peers.delete(peer.id);
    joined.synced = false;
    if (joined.peers.size === 0 && pairs.get(path) === joined) pairs.delete(path);
  };
}

/** The other editor of the same document, if there is one. */
export function mirrorPeer(path: string, id: string): MirrorPeer | null {
  for (const peer of pairs.get(path)?.peers.values() ?? []) {
    if (peer.id !== id) return peer;
  }
  return null;
}

/** Whether the document's two editors hold the same document right now. */
export function isMirrored(path: string): boolean {
  const pair = pairs.get(path);
  return pair !== undefined && pair.peers.size > 1 && pair.synced;
}

export function setMirrored(path: string, synced: boolean): void {
  const pair = pairs.get(path);
  if (pair) pair.synced = synced && pair.peers.size > 1;
}

/** Pass changes made in editor `from` on to the other one. */
export function mirrorSteps(path: string, from: string, steps: unknown[]): void {
  const pair = pairs.get(path);
  if (!pair || !pair.synced) return;
  for (const peer of pair.peers.values()) {
    if (peer.id !== from && !peer.applySteps(steps)) pair.synced = false;
  }
}
