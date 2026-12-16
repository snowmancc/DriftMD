/**
 * Changes made on the topic map, written back to the files: a note's
 * 上層概念 and 關係 properties, and the concept index of the map. Only those
 * lines change; the notes' text stays as it is.
 */
import { api } from "./api";
import { splitDocument } from "./document";
import { frontPairs, readFront, setFront, type Pair } from "./frontMatter";
import { linkTo } from "./links";
import { joinPath } from "./paths";
import { CONCEPTS } from "./topic";
import type { Concept, RelationType } from "./topicData";
import { moveInIndex } from "./topicGraph";
import { useStore } from "../state/store";
import { useTopic } from "../state/topic";

/** Read, change and write a file, after saving what is typed in any open tab. */
async function update(path: string, change: (content: string) => string): Promise<void> {
  await useStore.getState().flushAll();
  const file = await api.readFile(path);
  const next = change(file.content);
  if (next !== file.content) await api.writeFile(path, next, file.mtime);
  // Views of the topic read the files again.
  useTopic.setState({ version: useTopic.getState().version + 1 });
}

export async function setParent(concept: Concept, parent: string | null): Promise<void> {
  await update(concept.path, (content) => setFront(content, "上層概念", parent));
}

/** Put a concept directly under a group of the concept index. */
export async function moveToGroup(map: string, concept: Concept, group: string): Promise<void> {
  // What the map shows may be a moment old: clear the property regardless.
  await setParent(concept, null);
  const link = decodeURIComponent(linkTo(concept.path, map));
  await update(map, (content) => {
    const parts = splitDocument(content);
    const body = moveInIndex(parts.body, link, concept.name, group);
    return content.slice(0, content.length - parts.body.length) + body;
  });
}

function relations(content: string): Pair[] {
  return frontPairs(readFront(content), "關係");
}

export async function addRelation(concept: Concept, type: RelationType, target: string): Promise<void> {
  await update(concept.path, (content) => {
    const list = relations(content);
    if (list.some((p) => p[type] === target)) return content;
    return setFront(content, "關係", [...list, { [type]: target }]);
  });
}

/** Change the type of one of a concept's relations, or remove it (null). */
export async function changeRelation(
  concept: Concept,
  from: { type: RelationType; target: string },
  to: RelationType | null,
): Promise<void> {
  await update(concept.path, (content) => {
    const list = relations(content);
    const at = list.findIndex((p) => p[from.type] !== undefined && p[from.type].trim() === from.target);
    if (at < 0) return content;
    const next = [...list];
    if (to === null) next.splice(at, 1);
    else next[at] = { [to]: from.target };
    return setFront(content, "關係", next.length ? next : null);
  });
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
  const path = await api.createFile(joinPath(topic, CONCEPTS), name);
  const clean = path.split(/[\\/]/).pop()!.replace(/\.(md|markdown)$/i, "");
  const props = ["---", "成熟度: 種子", "撰寫: 自己", ...("parent" in place ? [`上層概念: ${place.parent}`] : []), "---", ""];
  await api.writeFile(path, [...props, `# ${clean}`, ""].join("\n"), null);
  if ("group" in place && place.group) {
    const concept = { path, name: clean } as Concept;
    await moveToGroup(map, concept, place.group);
  }
  await useStore.getState().reloadTree();
  useTopic.setState({ version: useTopic.getState().version + 1 });
  return path;
}
