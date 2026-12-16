import type { Side, Tab } from "../lib/split";
import { OVERVIEW, TOPIC_GRAPH } from "../lib/views";
import { useStore } from "../state/store";
import { useTopic } from "../state/topic";
import { TopicGraph } from "./TopicGraph";
import { TopicOverview } from "./TopicOverview";

/** A tab that shows a view of the learning topic rather than a document. */
export function ViewPane({ tab, shown, side, focused }: { tab: Tab; shown: boolean; side: Side; focused: boolean }) {
  const folder = useTopic((s) => s.folder);
  return (
    <div
      className={`editor-pane view-pane is-${side}${focused ? " is-focused" : ""}`}
      data-tab={tab.id}
      role="tabpanel"
      hidden={!shown}
      onPointerDownCapture={() => {
        if (shown && !focused) useStore.getState().selectTab(tab.id);
      }}
    >
      <div className="doc-scroll">
        {!folder ? (
          <p className="doc-message muted">這個 workspace 不是學習主題。</p>
        ) : tab.path === OVERVIEW ? (
          <TopicOverview />
        ) : tab.path === TOPIC_GRAPH ? (
          <TopicGraph shown={shown} />
        ) : null}
      </div>
    </div>
  );
}
