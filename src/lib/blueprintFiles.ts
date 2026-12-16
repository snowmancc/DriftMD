/** Making and finding the blueprint of a concept note. */
import { listen } from "@tauri-apps/api/event";
import { api } from "./api";
import { skeleton } from "./blueprint";
import { linkTo } from "./links";
import { basename, findFile, joinPath, samePath } from "./paths";
import { BLUEPRINTS, today } from "./topic";
import { useStore } from "../state/store";

const stem = (path: string) => basename(path).replace(/\.(md|markdown)$/i, "");

/** Where a concept's blueprint is (or would be): `藍圖/<concept>.md`. */
export function blueprintPath(topic: string, concept: string): string {
  return joinPath(topic, BLUEPRINTS, `${stem(concept)}.md`);
}

/** The concept's blueprint if the tree has it. */
export function existingBlueprint(topic: string, concept: string): string | null {
  return findFile(useStore.getState().tree, blueprintPath(topic, concept))?.node.path ?? null;
}

/** Blueprints the user asked for that should open as text, to be written. */
const openAsText = new Set<string>();

export function takeOpenAsText(path: string): boolean {
  for (const p of openAsText) {
    if (samePath(p, path)) {
      openAsText.delete(p);
      return true;
    }
  }
  return false;
}

/**
 * Write an empty blueprint for the user to fill in (mastery), link it from
 * the concept note, and open it as text.
 */
export async function makeBlueprint(topic: string, concept: string): Promise<string> {
  const store = useStore.getState();
  const folder = joinPath(topic, BLUEPRINTS);
  // An older topic may not have the folder yet; one that has it refuses.
  await api.createFolder(topic, BLUEPRINTS).catch(() => {});
  const name = stem(concept);
  const path = await api.createFile(folder, name);
  const fromBlueprint = linkTo(concept, path);
  await api.writeFile(path, skeleton(name, decodeURIComponent(fromBlueprint), today()), null);
  // The concept note links to its blueprint.
  try {
    const note = await api.readFile(concept);
    const link = decodeURIComponent(linkTo(path, concept));
    if (!note.content.includes(`${BLUEPRINTS}/${name}.md`)) {
      const eol = note.content.includes("\r\n") ? "\r\n" : "\n";
      const text = `${note.content.replace(/\s*$/, "")}${eol}${eol}藍圖：[${name}](<${link}>)${eol}`;
      await api.writeFile(concept, text, note.mtime);
    }
  } catch {
    // The blueprint is there; the link can be added by hand.
  }
  openAsText.add(path);
  await store.reloadTree();
  await store.openFile(findFile(useStore.getState().tree, path)?.node.path ?? path);
  return path;
}

/** Open `path` as soon as it appears (the agent is writing it), for a while. */
export function openWhenCreated(path: string): void {
  let done = false;
  const check = async () => {
    if (done) return;
    await useStore.getState().reloadTree();
    const found = findFile(useStore.getState().tree, path);
    if (found) {
      done = true;
      stop();
      await useStore.getState().openFile(found.node.path);
    }
  };
  const off = listen("tree-changed", () => void check());
  const timer = setInterval(() => void check(), 3000);
  const limit = setTimeout(() => stop(), 15 * 60 * 1000);
  function stop() {
    done = true;
    clearInterval(timer);
    clearTimeout(limit);
    void off.then((f) => f());
  }
}
