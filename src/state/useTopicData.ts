import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { EMPTY_TOPIC, loadTopic, type TopicData } from "../lib/topicData";
import { useStore } from "./store";
import { useTopic } from "./topic";

/**
 * The active topic as its files describe it, read again a moment after
 * anything in the topic folder changes.
 */
export function useTopicData(): { data: TopicData; loaded: boolean } {
  const folder = useTopic((s) => s.folder);
  const version = useTopic((s) => s.version);
  const tree = useStore((s) => s.tree);
  const [state, setState] = useState<{ folder: string | null; data: TopicData }>({ folder: null, data: EMPTY_TOPIC });

  useEffect(() => {
    if (!folder) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void loadTopic(folder, tree, (path) =>
        api.readFile(path).then(
          (file) => file.content,
          () => null,
        ),
      ).then((data) => {
        if (!cancelled) setState({ folder, data });
      });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [folder, version, tree]);

  const loaded = folder !== null && state.folder === folder;
  return { data: loaded ? state.data : EMPTY_TOPIC, loaded };
}
