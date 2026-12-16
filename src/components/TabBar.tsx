import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { basename } from "../lib/paths";
import { activeId, findTab, isSplit, otherSide, tabsOf, type Side, type Tab } from "../lib/split";
import { dropIndex } from "../lib/tabs";
import { useStore, type SaveStatus } from "../state/store";
import { LearningItems } from "./Learning";
import { isView, viewTitle } from "../lib/views";

const STATUS_TEXT: Record<SaveStatus, string> = {
  saved: "已儲存",
  dirty: "編輯中…",
  saving: "儲存中…",
  error: "儲存失敗",
};

/** How far the pointer must travel before a press on a tab becomes a drag. */
const DRAG_THRESHOLD = 5;

function tabTitle(path: string): string {
  if (isView(path)) return viewTitle(path);
  return basename(path).replace(/\.(md|markdown)$/i, "");
}

/** Folder name shown next to a title when two open tabs share that title. */
function parentName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 2] ?? "";
}

interface MenuState {
  id: string;
  x: number;
  y: number;
}

function TabMenu({ menu, close }: { menu: MenuState; close: () => void }) {
  const layout = useStore((s) => s.layout);
  const closeTabs = useStore((s) => s.closeTabs);
  const openBeside = useStore((s) => s.openBeside);
  const moveToOther = useStore((s) => s.moveToOther);
  const joinGroups = useStore((s) => s.joinGroups);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: menu.x, top: menu.y });

  // Keep the menu inside the window.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setPos({
      left: Math.max(4, Math.min(menu.x, window.innerWidth - el.offsetWidth - 4)),
      top: Math.max(4, Math.min(menu.y, window.innerHeight - el.offsetHeight - 4)),
    });
  }, [menu]);

  useEffect(() => {
    const onDown = (e: globalThis.MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
  }, [close]);

  const found = findTab(layout, menu.id);
  if (!found) return null;
  const split = isSplit(layout);
  const group = tabsOf(layout, found.side);
  const others = group.filter((t) => t.id !== menu.id);
  const toRight = group.slice(found.index + 1);
  const other = otherSide(found.side);
  const otherName = other === "right" ? "右側" : "左側";
  const ids = (tabs: Tab[]) => tabs.map((t) => t.id);
  const run = (action: () => void) => {
    close();
    action();
  };

  return (
    <div
      ref={ref}
      className="context-menu"
      role="menu"
      aria-label={tabTitle(found.tab.path)}
      style={pos}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button role="menuitem" autoFocus onClick={() => run(() => openBeside(menu.id))}>
        在{otherName}也開啟
      </button>
      {/* The only tab of the only group has nowhere to go. */}
      <button
        role="menuitem"
        disabled={!split && group.length < 2}
        onClick={() => run(() => moveToOther(menu.id))}
      >
        移到{otherName}
      </button>
      {split && (
        <button role="menuitem" onClick={() => run(() => void joinGroups())}>
          合併為一組
        </button>
      )}
      {split && (
        <button role="menuitem" onClick={() => run(() => useStore.getState().setComparing(true))}>
          比對左右文件
        </button>
      )}
      <button role="menuitem" onClick={() => run(() => void closeTabs([menu.id]))}>
        關閉
      </button>
      <button
        role="menuitem"
        disabled={others.length === 0}
        onClick={() => run(() => void closeTabs(ids(others)))}
      >
        關閉其他分頁
      </button>
      <button
        role="menuitem"
        disabled={toRight.length === 0}
        onClick={() => run(() => void closeTabs(ids(toRight)))}
      >
        關閉右側分頁
      </button>
      {split && (
        <button role="menuitem" onClick={() => run(() => void closeTabs(ids(group)))}>
          關閉這一組的分頁
        </button>
      )}
      <button
        role="menuitem"
        onClick={() => run(() => void closeTabs(ids([...layout.left, ...layout.right])))}
      >
        關閉全部分頁
      </button>
      <LearningItems path={found.tab.path} close={close} />
    </div>
  );
}

/** Where a tab being dragged at (x, y) would land outside its own tab bar. */
function dropTarget(x: number, y: number, split: boolean): { side: Side; index: number } | null {
  const under = document.elementFromPoint(x, y);
  const bar = under?.closest<HTMLElement>(".tabbar")?.querySelector<HTMLElement>(".tabs[data-side]");
  if (bar) {
    const boxes = [...bar.querySelectorAll<HTMLElement>(".tab")].map((el) => el.getBoundingClientRect());
    return {
      side: bar.dataset.side as Side,
      index: boxes.filter((b) => x > (b.left + b.right) / 2).length,
    };
  }
  const pane = under?.closest<HTMLElement>(".editor-pane");
  if (!pane) return null;
  if (split) return { side: pane.classList.contains("is-right") ? "right" : "left", index: Infinity };
  // One group: its right half is where a second group would appear.
  const box = pane.getBoundingClientRect();
  return { side: x > box.left + box.width / 2 ? "right" : "left", index: Infinity };
}

/** The tabs of one group. */
export function TabBar({ side }: { side: Side }) {
  const layout = useStore((s) => s.layout);
  const docStatus = useStore((s) => s.docStatus);
  const selectTab = useStore((s) => s.selectTab);
  const closeTab = useStore((s) => s.closeTab);
  const moveTab = useStore((s) => s.moveTab);
  const comparing = useStore((s) => s.comparing);
  const listRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);

  const tabs = tabsOf(layout, side);
  const shownId = activeId(layout, side);
  const split = isSplit(layout);
  const focused = layout.focus === side;

  // Keep the shown tab in view when there are more tabs than fit.
  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [shownId, tabs.length]);

  const titles = tabs.map((t) => tabTitle(t.path));
  const shownStatus = shownId ? docStatus[shownId] : undefined;

  const onAuxClick = (e: MouseEvent, id: string) => {
    if (e.button === 1) {
      e.preventDefault();
      void closeTab(id);
    }
  };

  /**
   * Drag a tab sideways to reorder it; the others make room as it passes
   * them. Dropped on the other group (its tabs or its document), it moves
   * there; dropped on the right half of a single document, it starts a second
   * group.
   */
  const startDrag = (e: ReactPointerEvent, id: string) => {
    if (e.button !== 0 || (e.target as Element).closest(".tab-close")) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const source = e.currentTarget as HTMLElement;
    const box = source.getBoundingClientRect();
    // A copy of the tab that follows the pointer wherever it goes, so the
    // tab is seen to be carried even outside its own tab bar.
    let ghost: HTMLElement | null = null;
    const follow = (x: number, y: number) => {
      if (!ghost) return;
      ghost.style.transform = `translate(${x - (startX - box.left)}px, ${y - (startY - box.top)}px)`;
    };
    let active = false;
    let target: { side: Side; index: number } | null = null;
    const move = (ev: PointerEvent) => {
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD) return;
        active = true;
        setDragging(id);
        ghost = source.cloneNode(true) as HTMLElement;
        ghost.classList.add("tab-ghost");
        ghost.classList.remove("is-dragging");
        // Only a picture: not a tab to assistive technology, tests or lookups.
        ghost.setAttribute("aria-hidden", "true");
        for (const el of [ghost, ...ghost.querySelectorAll("*")]) {
          for (const name of ["role", "id", "data-tab", "tabindex", "aria-selected"]) el.removeAttribute(name);
        }
        ghost.style.width = `${box.width}px`;
        ghost.style.height = `${box.height}px`;
        document.body.appendChild(ghost);
      }
      follow(ev.clientX, ev.clientY);
      const store = useStore.getState();
      const own = findTab(store.layout, id);
      if (!own) return;
      target = dropTarget(ev.clientX, ev.clientY, isSplit(store.layout));
      const elsewhere = target !== null && target.side !== own.side;
      store.setDropSide(elsewhere && target ? target.side : null);
      if (elsewhere || target === null) return;
      // Within its own tab bar the tab moves as it is dragged.
      const list = document.querySelector<HTMLElement>(`.tabs[data-side="${own.side}"]`);
      const under = document.elementFromPoint(ev.clientX, ev.clientY);
      if (!list || !under?.closest(".tabbar")?.contains(list)) return;
      const boxes = [...list.querySelectorAll<HTMLElement>(".tab")].map((el) => el.getBoundingClientRect());
      if (boxes.length !== tabsOf(store.layout, own.side).length) return;
      const to = dropIndex(ev.clientX, boxes, own.index);
      if (to !== own.index) moveTab(id, own.side, to);
    };
    const end = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      ghost?.remove();
      ghost = null;
      setDragging(null);
      const store = useStore.getState();
      store.setDropSide(null);
      const own = findTab(store.layout, id);
      if (active && ev.type === "pointerup" && own && target && target.side !== own.side) {
        moveTab(id, target.side, Math.min(target.index, tabsOf(store.layout, target.side).length));
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  return (
    <header className={`tabbar is-${side}${split && focused ? " is-focused" : ""}`}>
      <div
        className={`tabs${dragging ? " is-reordering" : ""}`}
        role="tablist"
        aria-label={split ? (side === "left" ? "左側的文件" : "右側的文件") : "開啟的文件"}
        data-side={side}
        ref={listRef}
      >
        {tabs.map((tab, i) => {
          const selected = tab.id === shownId;
          const status = docStatus[tab.id];
          const duplicate = titles.indexOf(titles[i]) !== titles.lastIndexOf(titles[i]);
          const unsaved = status === "dirty" || status === "saving";
          return (
            <div
              key={tab.id}
              data-tab={tab.id}
              className={`tab${selected ? " is-active" : ""}${status === "error" ? " has-error" : ""}${
                dragging === tab.id ? " is-dragging" : ""
              }`}
              onAuxClick={(e) => onAuxClick(e, tab.id)}
              onPointerDown={(e) => startDrag(e, tab.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ id: tab.id, x: e.clientX, y: e.clientY });
              }}
            >
              <button
                role="tab"
                aria-selected={selected}
                className="tab-main"
                title={tab.path}
                onClick={() => selectTab(tab.id)}
              >
                <span className="tab-title">{titles[i]}</span>
                {duplicate && <span className="tab-hint">{parentName(tab.path)}</span>}
              </button>
              <button
                className="tab-close"
                aria-label={`關閉 ${titles[i]}`}
                title="關閉 (Ctrl+W)"
                onClick={() => void closeTab(tab.id)}
              >
                <span className="tab-close-x" aria-hidden="true">
                  ×
                </span>
                {(unsaved || status === "error") && (
                  <span className="tab-dot" aria-hidden="true">
                    ●
                  </span>
                )}
              </button>
            </div>
          );
        })}
      </div>
      {split && side === "right" && (
        <button
          className={`compare-toggle${comparing ? " is-on" : ""}`}
          aria-pressed={comparing}
          title="比對左右兩份文件的差異 (Ctrl+Shift+D)"
          onClick={() => useStore.getState().setComparing(!comparing)}
        >
          比對
        </button>
      )}
      {shownStatus && (
        <span className={`save-status save-status-${shownStatus}`}>{STATUS_TEXT[shownStatus]}</span>
      )}
      {menu && <TabMenu menu={menu} close={() => setMenu(null)} />}
    </header>
  );
}
