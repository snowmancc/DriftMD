/**
 * Changes made on the topic map, written back to the files: a note's
 * 上層概念 and 關係 properties, and the concept index of the map. Only those
 * lines change; the notes' text stays as it is.
 *
 * Every change is kept, while the map is open, so it can be taken back
 * (Ctrl+Z) and done again (Ctrl+Y), several steps either way. A file edited
 * since gets only this change's property turned back, not its other edits.
 */
import { create } from "zustand";
import { api, errorMessage } from "./api";
import { splitDocument } from "./document";
import { frontPairs, frontText, readFront, setFront, type Pair } from "./frontMatter";
import { linkTo } from "./links";
import { basename, joinPath, pathKey } from "./paths";
import { CONCEPTS } from "./topic";
import { conceptIndex, type Concept, type RelationType } from "./topicData";
import { moveInIndex, removeFromIndex } from "./topicGraph";
import { useStore } from "../state/store";
import { useTopic } from "../state/topic";

/** One file's part of a change. */
interface FileStep {
  path: string;
  /** The text before the change; null when the change made the file. */
  before: string | null;
  after: string;
  /** The change itself, for doing it again on a file edited since. */
  redo: (content: string) => string;
  /** Only this change turned back, for a file edited since. */
  undo: (content: string) => string;
}

/** A change made on the map, as the user sees it. */
export interface Edit {
  label: string;
  files: FileStep[];
}

interface History {
  done: Edit[];
  undone: Edit[];
  busy: boolean;
}

export const useMapHistory = create<History>(() => ({ done: [], undone: [], busy: false }));

/** Forget the changes: the map was closed, or another workspace shown. */
export function clearMapHistory(): void {
  useMapHistory.setState({ done: [], undone: [] });
}

/** File steps of the change being made, if one is being recorded. */
let recording: FileStep[] | null = null;

const touched = () => useTopic.setState({ version: useTopic.getState().version + 1 });

/** Make one change, recording what it does to each file under `label`. */
async function record(label: string, change: () => Promise<void>): Promise<void> {
  const files: FileStep[] = [];
  recording = files;
  try {
    await change();
  } finally {
    recording = null;
    if (files.length > 0) useMapHistory.setState((h) => ({ done: [...h.done, { label, files }], undone: [] }));
  }
}

/**
 * Read, change and write a file, after saving what is typed in any open
 * tab. `undoFrom` says, from the text before, how to turn back just this.
 */
async function update(
  path: string,
  change: (content: string) => string,
  undoFrom: (before: string) => (content: string) => string,
): Promise<void> {
  await useStore.getState().flushAll();
  const file = await api.readFile(path);
  const next = change(file.content);
  if (next !== file.content) {
    await api.writeFile(path, next, file.mtime);
    recording?.push({ path, before: file.content, after: next, redo: change, undo: undoFrom(file.content) });
  }
  // Views of the topic read the files again.
  touched();
}

function withBody(content: string, change: (body: string) => string): string {
  const parts = splitDocument(content);
  return content.slice(0, content.length - parts.body.length) + change(parts.body);
}

const parentChange = (parent: string | null) => (content: string) => setFront(content, "上層概念", parent);
const parentBefore = (before: string) => parentChange(frontText(readFront(before), "上層概念") || null);

export async function setParent(concept: Concept, parent: string | null): Promise<void> {
  const label = parent ? `把〈${concept.name}〉移到〈${parent}〉底下` : `移除〈${concept.name}〉的上層概念`;
  await record(label, () => update(concept.path, parentChange(parent), parentBefore));
}

/** The concept index change that lists `concept` under `group`, and its undo. */
function indexChange(map: string, concept: { path: string; name: string }, group: string) {
  const link = decodeURIComponent(linkTo(concept.path, map));
  const change = (content: string) => withBody(content, (body) => moveInIndex(body, link, concept.name, group));
  const undoFrom = (before: string) => {
    const old = conceptIndex(map, splitDocument(before).body).byPath.get(pathKey(concept.path))?.group;
    return (content: string) =>
      withBody(content, (body) => (old ? moveInIndex(body, link, concept.name, old) : removeFromIndex(body, link)));
  };
  return { change, undoFrom };
}

/** Put a concept directly under a group of the concept index. */
export async function moveToGroup(map: string, concept: Concept, group: string): Promise<void> {
  await record(`把〈${concept.name}〉移到分組「${group}」`, async () => {
    // What the map shows may be a moment old: clear the property regardless.
    await update(concept.path, parentChange(null), parentBefore);
    const { change, undoFrom } = indexChange(map, concept, group);
    await update(map, change, undoFrom);
  });
}

function relations(content: string): Pair[] {
  return frontPairs(readFront(content), "關係");
}

const withRelations = (content: string, list: Pair[]) => setFront(content, "關係", list.length ? list : null);
const sameRelation = (p: Pair, type: string, target: string) => p[type] !== undefined && p[type].trim() === target;

/** Remove one relation of the given type to `target`, if there. */
function dropRelation(content: string, type: string, target: string): string {
  const list = relations(content);
  const at = list.findIndex((p) => sameRelation(p, type, target));
  if (at < 0) return content;
  return withRelations(content, list.filter((_, i) => i !== at));
}

/** Add a relation of the given type to `target`, unless there. */
function putRelation(content: string, type: string, target: string): string {
  const list = relations(content);
  if (list.some((p) => sameRelation(p, type, target))) return content;
  return withRelations(content, [...list, { [type]: target }]);
}

export async function addRelation(concept: Concept, type: RelationType, target: string): Promise<void> {
  await record(`建立〈${concept.name}〉與〈${target}〉的「${type}」關係`, () =>
    update(
      concept.path,
      (content) => putRelation(content, type, target),
      () => (content) => dropRelation(content, type, target),
    ),
  );
}

/** Change the type of one of a concept's relations, or remove it (null). */
export async function changeRelation(
  concept: Concept,
  from: { type: RelationType; target: string },
  to: RelationType | null,
): Promise<void> {
  const label = to
    ? `把〈${concept.name}〉與〈${from.target}〉的關係改成「${to}」`
    : `刪除〈${concept.name}〉與〈${from.target}〉的「${from.type}」關係`;
  const change = (content: string) => {
    const list = relations(content);
    const at = list.findIndex((p) => sameRelation(p, from.type, from.target));
    if (at < 0) return content;
    const next = [...list];
    if (to === null) next.splice(at, 1);
    else next[at] = { [to]: from.target };
    return withRelations(content, next);
  };
  const undo = (content: string) =>
    putRelation(to ? dropRelation(content, to, from.target) : content, from.type, from.target);
  await record(label, () => update(concept.path, change, () => undo));
}

/**
 * A new seed concept note: under `parent` (a concept's name), or listed in
 * the concept index under `group`. Returns its path.
 */
export async function addConcept(
  topic: string,
  map: string,
  name: string,
  place: { parent: string } | { group: string },
): Promise<string> {
  let path = "";
  await record(`新增概念〈${name}〉`, async () => {
    path = await api.createFile(joinPath(topic, CONCEPTS), name);
    const clean = basename(path).replace(/\.(md|markdown)$/i, "");
    const props = ["---", "成熟度: 種子", "撰寫: 自己", ...("parent" in place ? [`上層概念: ${place.parent}`] : []), "---", ""];
    const text = [...props, `# ${clean}`, ""].join("\n");
    await api.writeFile(path, text, null);
    recording?.push({ path, before: null, after: text, redo: (c) => c, undo: parentChange(null) });
    if ("group" in place && place.group) {
      const { change, undoFrom } = indexChange(map, { path, name: clean }, place.group);
      await update(map, change, undoFrom);
    }
  });
  await useStore.getState().reloadTree();
  touched();
  return path;
}

async function readOrNull(path: string): Promise<{ content: string; mtime: number } | null> {
  try {
    return await api.readFile(path);
  } catch {
    return null;
  }
}

/** Take back the last change made on the map. */
export async function undoMapEdit(): Promise<void> {
  const { done, busy } = useMapHistory.getState();
  const edit = done[done.length - 1];
  if (!edit || busy) return;
  useMapHistory.setState({ busy: true });
  const notes: string[] = [];
  try {
    await useStore.getState().flushAll();
    for (const step of [...edit.files].reverse()) {
      const file = await readOrNull(step.path);
      if (!file) {
        if (step.before !== null) notes.push(`找不到「${basename(step.path)}」，這部分沒有復原。`);
        continue;
      }
      if (step.before === null) {
        // A concept the change made: gone again if untouched since.
        if (file.content === step.after) {
          await useStore.getState().deleteFile(step.path);
        } else {
          const next = step.undo(file.content);
          if (next !== file.content) await api.writeFile(step.path, next, file.mtime);
          notes.push(`「${basename(step.path)}」新增後又被修改過，所以保留這份筆記，只拿掉它的上層概念。`);
        }
        continue;
      }
      const next = file.content === step.after ? step.before : step.undo(file.content);
      if (next !== file.content) await api.writeFile(step.path, next, file.mtime);
    }
    useMapHistory.setState((h) => ({ done: h.done.slice(0, -1), undone: [...h.undone, edit] }));
    await useStore.getState().reloadTree();
    touched();
    useStore.getState().setError([`已復原：${edit.label}。`, ...notes].join(" "));
  } catch (e) {
    useStore.getState().setError(errorMessage(e));
  } finally {
    useMapHistory.setState({ busy: false });
  }
}

/** Do again the last change that was taken back. */
export async function redoMapEdit(): Promise<void> {
  const { undone, busy } = useMapHistory.getState();
  const edit = undone[undone.length - 1];
  if (!edit || busy) return;
  useMapHistory.setState({ busy: true });
  try {
    await useStore.getState().flushAll();
    for (const step of edit.files) {
      const file = await readOrNull(step.path);
      if (step.before === null) {
        if (!file) {
          const dir = step.path.replace(/[\\/][^\\/]+$/, "");
          const made = await api.createFile(dir, basename(step.path));
          await api.writeFile(made, step.after, null);
        }
        continue;
      }
      if (!file) continue;
      const next = file.content === step.before ? step.after : step.redo(file.content);
      if (next !== file.content) await api.writeFile(step.path, next, file.mtime);
    }
    useMapHistory.setState((h) => ({ undone: h.undone.slice(0, -1), done: [...h.done, edit] }));
    await useStore.getState().reloadTree();
    touched();
    useStore.getState().setError(`已重做：${edit.label}。`);
  } catch (e) {
    useStore.getState().setError(errorMessage(e));
  } finally {
    useMapHistory.setState({ busy: false });
  }
}
