import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface EditorMenuState {
  x: number;
  y: number;
  /** The section under the pointer, or null when there is none. */
  section: { name: string; markdown: string } | null;
  /** Whether some text is selected, for cut and copy. */
  selection: boolean;
  /** The selected text as Markdown, when there is some to hand to the agent. */
  selected: string | null;
}

/**
 * Right-click menu of the editor. It never takes the focus, so the editor
 * keeps its selection for cut and copy.
 */
export function EditorMenu({
  menu,
  close,
  onPaste,
  onSubmit,
}: {
  menu: EditorMenuState;
  close: () => void;
  onPaste: () => void;
  /** Hand text to the agent; `name` says what it is. */
  onSubmit: (part: { name: string; markdown: string }) => void;
}) {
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
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("wheel", close, true);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("wheel", close, true);
    };
  }, [close]);

  const run = (action: () => void) => () => {
    close();
    action();
  };
  const { section, selected } = menu;

  return (
    <div
      ref={ref}
      className="context-menu editor-menu"
      role="menu"
      aria-label="編輯器選單"
      style={pos}
      onMouseDown={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button role="menuitem" disabled={!menu.selection} onClick={run(() => document.execCommand("cut"))}>
        剪下<kbd>Ctrl+X</kbd>
      </button>
      <button role="menuitem" disabled={!menu.selection} onClick={run(() => document.execCommand("copy"))}>
        複製<kbd>Ctrl+C</kbd>
      </button>
      <button role="menuitem" onClick={run(onPaste)}>
        貼上<kbd>Ctrl+V</kbd>
      </button>
      <div className="menu-sep" role="separator" />
      {selected && (
        <button
          role="menuitem"
          title="把選取的內容放進 agent 的輸入列，再輸入你的問題"
          onClick={run(() => onSubmit({ name: "選取的內容", markdown: selected }))}
        >
          提交選取的內容給 agent
        </button>
      )}
      <button
        role="menuitem"
        disabled={!section}
        title={section ? "把這個標題和它底下的內容放進 agent 的輸入列，再輸入你的問題" : undefined}
        onClick={run(() => section && onSubmit(section))}
      >
        提交「{section?.name ?? "這一段"}」給 agent
      </button>
    </div>
  );
}
