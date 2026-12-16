import { useEffect, useImperativeHandle, useRef, type Ref } from "react";
import { Crepe } from "@milkdown/crepe";
import { editorViewCtx, remarkStringifyOptionsCtx, serializerCtx } from "@milkdown/kit/core";
import { remarkGFMPlugin } from "@milkdown/kit/preset/gfm";
import { Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin } from "@milkdown/kit/prose/state";
import { Step } from "@milkdown/kit/prose/transform";
import { $prose } from "@milkdown/kit/utils";
import { convertFileSrc } from "@tauri-apps/api/core";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { resolveLocalImage } from "../lib/paths";
import { sectionName, sectionRange } from "../lib/section";

export interface MarkdownEditorHandle {
  /** Current Markdown, or null while the editor is still starting. */
  getMarkdown(): string | null;
  /** The document itself (not its Markdown), or null while starting. */
  getDocJSON(): unknown | null;
  /** Replace the whole document with one from `getDocJSON`. */
  setDocJSON(json: unknown): boolean;
  /** Apply changes reported by another editor's `onLocalSteps`. */
  applySteps(steps: unknown[]): boolean;
  /**
   * The section at a point of the window: the heading above it and all that
   * is under that heading, as Markdown. Null while starting or when empty.
   */
  sectionAt(x: number, y: number): { name: string; markdown: string } | null;
  /** Whether some of the text is selected. */
  hasSelection(): boolean;
  /** The selected part of the document as Markdown, or null when nothing is selected. */
  selectionMarkdown(): string | null;
  /** Paste plain text at the cursor, as if pasted from the clipboard. */
  pasteText(text: string): void;
  /**
   * Tick or untick the `index`-th task (0-based) in the section under the
   * heading that starts with `heading`. False if there is no such task.
   */
  setTask(heading: string, index: number, checked: boolean): boolean;
}

/** Marks a change that came from the document's other editor. */
const MIRRORED = "driftmd-mirrored";

interface Props {
  ref?: Ref<MarkdownEditorHandle>;
  /** Markdown shown when the editor is created. Later changes are ignored; remount to replace. */
  initialValue: string;
  /** Path of the document, used to resolve relative image links. */
  docPath: string;
  /** Called once with the editor's own serialization of `initialValue`. */
  onReady(baseline: string): void;
  /** Called (debounced by the editor) after the content changed. */
  onChange(): void;
  /** Called when a link is Ctrl+clicked, with its address as written. */
  onOpenLink(href: string): void;
  /** Called at once with every change made in this editor (not mirrored ones). */
  onLocalSteps?(steps: unknown[]): void;
}

function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) width += char.codePointAt(0)! >= 0x2e80 ? 2 : 1;
  return width;
}

export function MarkdownEditor({
  ref,
  initialValue,
  docPath,
  onReady,
  onChange,
  onOpenLink,
  onLocalSteps,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const crepeRef = useRef<Crepe | null>(null);
  const callbacks = useRef({ onReady, onChange, onOpenLink, onLocalSteps });
  callbacks.current = { onReady, onChange, onOpenLink, onLocalSteps };

  useImperativeHandle(ref, () => {
    /** Run `change` as one change that is neither mirrored back nor undoable here. */
    const mirrored = (change: (view: ReturnType<typeof viewOf>) => boolean): boolean => {
      const crepe = crepeRef.current;
      if (!crepe) return false;
      try {
        return crepe.editor.action((ctx) => change(ctx.get(editorViewCtx)));
      } catch {
        return false;
      }
    };
    const viewOf = (crepe: Crepe) => crepe.editor.action((ctx) => ctx.get(editorViewCtx));
    return {
      getMarkdown: () => crepeRef.current?.getMarkdown() ?? null,
      getDocJSON: () => {
        const crepe = crepeRef.current;
        if (!crepe) return null;
        try {
          return viewOf(crepe).state.doc.toJSON();
        } catch {
          return null;
        }
      },
      setDocJSON: (json) =>
        mirrored((view) => {
          const doc = ProseNode.fromJSON(view.state.schema, json);
          const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, doc.content);
          view.dispatch(tr.setMeta(MIRRORED, true).setMeta("addToHistory", false));
          return true;
        }),
      applySteps: (steps) =>
        mirrored((view) => {
          const tr = view.state.tr;
          for (const json of steps) {
            if (tr.maybeStep(Step.fromJSON(view.state.schema, json)).failed) return false;
          }
          view.dispatch(tr.setMeta(MIRRORED, true).setMeta("addToHistory", false));
          return true;
        }),
      sectionAt: (x, y) => {
        const crepe = crepeRef.current;
        if (!crepe) return null;
        try {
          return crepe.editor.action((ctx) => {
            const view = ctx.get(editorViewCtx);
            const doc = view.state.doc;
            if (doc.childCount === 0) return null;
            const pos = view.posAtCoords({ left: x, top: y })?.pos ?? view.state.selection.head;
            const index = doc.resolve(Math.min(pos, doc.content.size)).index(0);
            const levels: (number | null)[] = [];
            doc.forEach((node) => levels.push(node.type.name === "heading" ? Number(node.attrs.level) : null));
            const range = sectionRange(levels, index);
            const nodes: ProseNode[] = [];
            for (let i = range.start; i < range.end; i++) nodes.push(doc.child(i));
            const markdown = ctx.get(serializerCtx)(doc.type.create(doc.attrs, nodes)).trim();
            if (!markdown) return null;
            const name =
              range.heading !== null
                ? doc.child(range.heading).textContent
                : nodes.map((node) => node.textContent).join(" ");
            return { name: sectionName(name), markdown };
          });
        } catch {
          return null;
        }
      },
      hasSelection: () => {
        const crepe = crepeRef.current;
        if (!crepe) return false;
        try {
          return !viewOf(crepe).state.selection.empty;
        } catch {
          return false;
        }
      },
      selectionMarkdown: () => {
        const crepe = crepeRef.current;
        if (!crepe) return null;
        try {
          return crepe.editor.action((ctx) => {
            const view = ctx.get(editorViewCtx);
            const { selection, doc } = view.state;
            if (selection.empty) return null;
            let markdown = "";
            try {
              // Whole blocks keep their Markdown: headings, lists, tables.
              const content = selection.content().content;
              const part = doc.type.createAndFill(doc.attrs, content);
              if (part) markdown = ctx.get(serializerCtx)(part).trim();
            } catch {
              // A selection that is not a whole block on its own (part of a table).
            }
            if (!markdown) markdown = doc.textBetween(selection.from, selection.to, "\n\n", "\n").trim();
            return markdown || null;
          });
        } catch {
          return null;
        }
      },
      setTask: (heading, index, checked) => {
        const crepe = crepeRef.current;
        if (!crepe) return false;
        try {
          return crepe.editor.action((ctx) => {
            const view = ctx.get(editorViewCtx);
            const doc = view.state.doc;
            let inSection = false;
            let level = 0;
            let start = -1;
            let end = doc.content.size;
            doc.forEach((node, offset) => {
              if (node.type.name !== "heading") return;
              const nodeLevel = Number(node.attrs.level);
              if (inSection && end === doc.content.size && nodeLevel <= level) end = offset;
              if (!inSection && node.textContent.trim().startsWith(heading)) {
                inSection = true;
                level = nodeLevel;
                start = offset + node.nodeSize;
              }
            });
            if (start < 0) return false;
            let seen = 0;
            let target = -1;
            doc.nodesBetween(start, end, (node, pos) => {
              if (target >= 0) return false;
              if (node.type.name === "list_item" && typeof node.attrs.checked === "boolean") {
                if (seen === index) target = pos;
                seen += 1;
              }
              return true;
            });
            if (target < 0) return false;
            const node = doc.nodeAt(target)!;
            view.dispatch(view.state.tr.setNodeMarkup(target, undefined, { ...node.attrs, checked }));
            return true;
          });
        } catch {
          return false;
        }
      },
      pasteText: (text) => {
        const crepe = crepeRef.current;
        if (!crepe) return;
        try {
          const view = viewOf(crepe);
          view.focus();
          // With the text on the event too, the editor reads it as Markdown
          // the same way it does for Ctrl+V.
          const data = new DataTransfer();
          data.setData("text/plain", text);
          view.pasteText(text, new ClipboardEvent("paste", { clipboardData: data }));
        } catch {
          // Still starting; nothing to paste into.
        }
      },
    };
  });

  useEffect(() => {
    const host = hostRef.current!;
    // Each effect run gets its own root so an instance that is still being
    // torn down can never share DOM with the next one.
    const root = document.createElement("div");
    root.className = "editor-root";
    host.appendChild(root);

    // Ctrl+click follows a link; a plain click keeps placing the cursor so
    // the link's text can be edited.
    const followLink = (e: MouseEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.button !== 0) return;
      const link = e.target instanceof Element ? e.target.closest("a") : null;
      if (!link || !root.contains(link)) return;
      const href = linkAddress(link) || link.getAttribute("href");
      if (!href) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.type === "click") callbacks.current.onOpenLink(href);
    };
    // The address as written in the document. The rendered link cannot be
    // trusted for this: addresses that look unsafe to a browser (a Windows
    // path such as `D:/notes/a.md`) are shown with an empty one.
    const linkAddress = (link: Element): string | null => {
      const crepe = crepeRef.current;
      if (!crepe) return null;
      try {
        return crepe.editor.action((ctx) => {
          const view = ctx.get(editorViewCtx);
          const node = view.state.doc.nodeAt(view.posAtDOM(link, 0));
          const mark = node?.marks.find((m) => m.type.name === "link");
          return typeof mark?.attrs.href === "string" ? mark.attrs.href : null;
        });
      } catch {
        return null;
      }
    };
    root.addEventListener("mousedown", followLink, true);
    root.addEventListener("click", followLink, true);

    const crepe = new Crepe({
      root,
      defaultValue: initialValue,
      features: {
        [Crepe.Feature.AI]: false,
        [Crepe.Feature.TopBar]: false,
      },
      featureConfigs: {
        [Crepe.Feature.Placeholder]: { text: "開始輸入，或輸入 / 插入區塊…", mode: "doc" },
        [Crepe.Feature.BlockEdit]: {
          textGroup: {
            label: "文字",
            text: { label: "內文" },
            h1: { label: "標題 1" },
            h2: { label: "標題 2" },
            h3: { label: "標題 3" },
            h4: { label: "標題 4" },
            h5: { label: "標題 5" },
            h6: { label: "標題 6" },
            quote: { label: "引用" },
            divider: { label: "分隔線" },
          },
          listGroup: {
            label: "清單",
            bulletList: { label: "項目清單" },
            orderedList: { label: "編號清單" },
            taskList: { label: "待辦清單" },
          },
          advancedGroup: {
            label: "進階",
            image: { label: "圖片" },
            codeBlock: { label: "程式碼區塊" },
            table: { label: "表格" },
            math: { label: "數學公式" },
          },
        },
        [Crepe.Feature.Toolbar]: {
          boldLabel: "粗體",
          italicLabel: "斜體",
          strikethroughLabel: "刪除線",
          codeLabel: "行內程式碼",
          linkLabel: "連結",
          latexLabel: "數學公式",
        },
        [Crepe.Feature.LinkTooltip]: { inputPlaceholder: "貼上連結…" },
        [Crepe.Feature.ImageBlock]: {
          inlineUploadButton: "上傳",
          inlineUploadPlaceholderText: "或貼上圖片連結",
          blockUploadButton: "上傳檔案",
          blockUploadPlaceholderText: "或貼上圖片連結",
          blockCaptionPlaceholderText: "圖片說明",
          proxyDomURL: (url: string) => {
            const local = resolveLocalImage(url, docPath);
            return local ? convertFileSrc(local) : url;
          },
        },
      },
    });

    // Write Markdown the way most people type it, so saving a document that
    // uses `-` lists and `---` rules does not rewrite those lines.
    crepe.editor.config((ctx) => {
      ctx.update(remarkStringifyOptionsCtx, (options) => ({
        ...options,
        bullet: "-" as const,
        rule: "-" as const,
      }));
      // Table columns are padded to line up; count CJK characters as two
      // columns wide so they line up in a monospace font too.
      ctx.set(remarkGFMPlugin.options.key, { stringLength: displayWidth });
    });

    let live = false;
    // Report every change made here, as it happens, so the document's other
    // editor (if it is open in both groups) can make the same change.
    crepe.editor.use(
      $prose(
        () =>
          new Plugin({
            appendTransaction(transactions) {
              const steps = transactions
                .filter((tr) => tr.docChanged && !tr.getMeta(MIRRORED))
                .flatMap((tr) => tr.steps.map((step) => step.toJSON()));
              // Not from inside the change itself: the other editor may answer.
              if (steps.length > 0 && live) {
                queueMicrotask(() => callbacks.current.onLocalSteps?.(steps));
              }
              return null;
            },
          }),
      ),
    );
    crepe.on((listener) => {
      listener.markdownUpdated(() => {
        if (live) callbacks.current.onChange();
      });
    });

    let disposed = false;
    const created = crepe.create().then(() => {
      if (disposed) return;
      crepeRef.current = crepe;
      live = true;
      callbacks.current.onReady(crepe.getMarkdown());
    });

    return () => {
      disposed = true;
      live = false;
      root.removeEventListener("mousedown", followLink, true);
      root.removeEventListener("click", followLink, true);
      if (crepeRef.current === crepe) crepeRef.current = null;
      void created
        .catch(() => {})
        .then(() => crepe.destroy())
        .catch(() => {})
        .then(() => root.remove());
    };
    // The editor is created once per mount; the parent remounts it (via `key`)
    // to load different content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return <div className="editor-host" ref={hostRef} />;
}
