import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, errorMessage, isAppError } from "../lib/api";
import { createAutosaver } from "../lib/autosave";
import { joinDocument, splitDocument, type DocumentParts } from "../lib/document";
import { findHeading } from "../lib/links";
import { isMirrored, joinMirror, mirrorPeer, mirrorSteps, setMirrored } from "../lib/mirror";
import { samePath } from "../lib/paths";
import { agentPasteText } from "../lib/section";
import type { Side, Tab } from "../lib/split";
import {
  announceSaved,
  isGone,
  onSavedElsewhere,
  registerFlush,
  useStore,
  type SaveStatus,
} from "../state/store";
import { useTerminal } from "../state/terminal";
import { EditorMenu, type EditorMenuState } from "./EditorMenu";
import { MarkdownEditor, type MarkdownEditorHandle } from "./MarkdownEditor";

type Doc =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; parts: DocumentParts; version: number };

/**
 * The editor of one tab. Every tab keeps its pane mounted (hidden while
 * another tab of its group is shown) so undo history, scroll position and
 * unsaved edits survive switching tabs, and moving the tab to the other
 * group. A document open in both groups has two of these; each follows what
 * the other saves.
 */
export function EditorPane({
  tab,
  shown,
  side,
  focused,
}: {
  tab: Tab;
  /** Whether it is the tab its group shows. */
  shown: boolean;
  /** The group it belongs to. */
  side: Side;
  /** Whether it is the tab shortcuts and the save status refer to. */
  focused: boolean;
}) {
  const path = tab.path;
  const id = tab.id;
  const active = shown;
  const setDocStatus = useStore((s) => s.setDocStatus);

  const [doc, setDoc] = useState<Doc>({ state: "loading" });
  const [status, setStatus] = useState<SaveStatus>("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [deleted, setDeleted] = useState(false);

  const editorRef = useRef<MarkdownEditorHandle>(null);
  const partsRef = useRef<DocumentParts | null>(null);
  /** Modification time of the file as we last read or wrote it. */
  const mtimeRef = useRef<number | null>(null);
  /** Full file text we know is on disk. */
  const diskRef = useRef<string | null>(null);
  /** Full file text of a write that is in flight, else null. */
  const pendingRef = useRef<string | null>(null);
  /** Editor body matching what is on disk; null until the editor is ready. */
  const savedBodyRef = useRef<string | null>(null);
  const conflictRef = useRef(false);
  const versionRef = useRef(0);
  const paneRef = useRef<HTMLDivElement>(null);
  /** Scroll position to return to once a reloaded document is showing. */
  const restoreScrollRef = useRef(0);
  /**
   * Whether this editor holds unsaved changes made in it. Changes mirrored
   * from the document's other editor do not count: that one saves them.
   */
  const localDirtyRef = useRef(false);
  /** Takes this editor out of the pair it mirrors with. */
  const leaveMirrorRef = useRef<(() => void) | null>(null);

  const currentBody = () => editorRef.current?.getMarkdown() ?? null;
  const isDirty = () => {
    const body = currentBody();
    return body !== null && savedBodyRef.current !== null && body !== savedBodyRef.current;
  };

  /** Whether `content` is exactly what this editor would write now. */
  const matchesMine = (content: string) => {
    const body = currentBody();
    return body !== null && partsRef.current !== null && joinDocument(partsRef.current, body) === content;
  };

  /** Record that `content` is on disk, without touching the editor. */
  const adoptSaved = (content: string, mtime: number) => {
    diskRef.current = content;
    mtimeRef.current = mtime;
    savedBodyRef.current = matchesMine(content) ? currentBody() : splitDocument(content).body;
    conflictRef.current = false;
    setConflict(false);
    setDeleted(false);
    if (!isDirty()) localDirtyRef.current = false;
    setStatus(isDirty() ? "dirty" : "saved");
  };

  const showContent = useCallback((content: string, mtime: number) => {
    // Reloading rebuilds the editor; put the view back where it was.
    restoreScrollRef.current = paneRef.current?.querySelector(".doc-scroll")?.scrollTop ?? 0;
    // The editor about to be replaced no longer takes part in mirroring.
    leaveMirrorRef.current?.();
    leaveMirrorRef.current = null;
    localDirtyRef.current = false;
    const parts = splitDocument(content);
    partsRef.current = parts;
    mtimeRef.current = mtime;
    diskRef.current = content;
    savedBodyRef.current = null;
    conflictRef.current = false;
    versionRef.current += 1;
    setConflict(false);
    setDeleted(false);
    setSaveError(null);
    setStatus("saved");
    setDoc({ state: "ready", parts, version: versionRef.current });
  }, []);

  const load = useCallback(async () => {
    try {
      const file = await api.readFile(path);
      showContent(file.content, file.mtime);
    } catch (e) {
      setDoc({ state: "error", message: errorMessage(e) });
    }
  }, [path, showContent]);

  const write = useCallback(
    async (force: boolean) => {
      const body = currentBody();
      const parts = partsRef.current;
      if (body === null || parts === null || savedBodyRef.current === null) return;
      // Deleted or renamed from the tree: writing would bring the file back.
      if (isGone(path)) return;
      if (!force && (body === savedBodyRef.current || conflictRef.current)) return;
      // Only mirrored changes: the editor they were made in saves them.
      if (!force && !localDirtyRef.current && isMirrored(path)) return;

      const content = joinDocument(parts, body);
      pendingRef.current = content;
      setStatus("saving");
      try {
        const result = await api.writeFile(path, content, force ? null : mtimeRef.current);
        diskRef.current = content;
        mtimeRef.current = result.mtime;
        savedBodyRef.current = body;
        conflictRef.current = false;
        setConflict(false);
        setDeleted(false);
        setSaveError(null);
        localDirtyRef.current = isDirty();
        setStatus(isDirty() ? "dirty" : "saved");
        announceSaved(id, path, content, result.mtime);
      } catch (e) {
        if (isAppError(e) && e.kind === "conflict") {
          conflictRef.current = true;
          setConflict(true);
          setStatus("dirty");
        } else {
          setSaveError(errorMessage(e));
          setStatus("error");
        }
      } finally {
        pendingRef.current = null;
      }
    },
    [path, id],
  );

  const autosaver = useMemo(() => createAutosaver(() => write(false)), [write]);

  useEffect(() => {
    void load();
  }, [load]);

  // Let the rest of the app save this document before closing it.
  useEffect(() => {
    const unregister = registerFlush(id, path, () => autosaver.flush());
    return () => {
      void autosaver.flush();
      unregister();
    };
  }, [autosaver, path, id]);

  // The tab bar shows this document's save status.
  useEffect(() => {
    if (doc.state === "ready") setDocStatus(id, status);
  }, [doc.state, status, id, setDocStatus]);
  useEffect(() => () => useStore.getState().setDocStatus(id, null), [id]);

  // The same document saved from its tab in the other group.
  useEffect(
    () =>
      onSavedElsewhere(id, path, (content, mtime) => {
        if (content === diskRef.current) {
          if (pendingRef.current === null) mtimeRef.current = mtime;
          return;
        }
        if (isMirrored(path) || matchesMine(content)) {
          // The two editors hold the same document, so what the other saved
          // is a version of what is here: note it, there is nothing to load.
          adoptSaved(content, mtime);
        } else if (isDirty()) {
          conflictRef.current = true;
          setConflict(true);
        } else {
          showContent(content, mtime);
        }
      }),
    // `isDirty` only reads refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [id, path, showContent],
  );

  // React to the file changing on disk behind our back.
  useEffect(() => {
    let cancelled = false;

    const checkDisk = async () => {
      let file;
      try {
        file = await api.readFile(path);
      } catch (e) {
        if (!cancelled && isAppError(e) && e.kind === "not_found") setDeleted(true);
        return;
      }
      if (cancelled) return;
      setDeleted(false);
      // Our own write still in flight: its result will bring the new mtime.
      if (file.content === pendingRef.current) return;
      if (file.content === diskRef.current) {
        // Our own finished write, or a touch that changed nothing.
        if (pendingRef.current === null) mtimeRef.current = file.mtime;
        return;
      }
      if (matchesMine(file.content)) {
        // Saved by the document's other editor, noticed here first.
        adoptSaved(file.content, file.mtime);
      } else if (isDirty()) {
        conflictRef.current = true;
        setConflict(true);
      } else {
        showContent(file.content, file.mtime);
      }
    };

    const unlistenFile = listen<{ path: string }>("file-changed", (event) => {
      if (samePath(event.payload.path, path)) void checkDisk();
    });
    // A removal only shows up as a tree change.
    const unlistenTree = listen("tree-changed", () => void checkDisk());

    return () => {
      cancelled = true;
      void unlistenFile.then((off) => off());
      void unlistenTree.then((off) => off());
    };
    // `isDirty` only reads refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, showContent]);

  const onReady = useCallback((baseline: string) => {
    savedBodyRef.current = baseline;
    const top = restoreScrollRef.current;
    if (top > 0) {
      requestAnimationFrame(() => {
        const scroller = paneRef.current?.querySelector(".doc-scroll");
        if (scroller) scroller.scrollTop = top;
      });
    }

    // Open in the other group too: pair up with that editor.
    leaveMirrorRef.current?.();
    const editor = () => editorRef.current;
    leaveMirrorRef.current = joinMirror(path, {
      id,
      body: () => editor()?.getMarkdown() ?? null,
      hasUnsaved: () => isDirty(),
      docJSON: () => editor()?.getDocJSON() ?? null,
      setDoc: (json) => editor()?.setDocJSON(json) ?? false,
      applySteps: (steps) => editor()?.applySteps(steps) ?? false,
    });
    const other = mirrorPeer(path, id);
    const theirs = other?.docJSON() ?? null;
    if (!other || theirs === null) return;
    if (JSON.stringify(theirs) === JSON.stringify(editor()?.getDocJSON())) {
      setMirrored(path, true);
    } else if (other.hasUnsaved() || other.body() === baseline) {
      // It is ahead of the file (or only built differently): take its document.
      setMirrored(path, editor()?.setDocJSON(theirs) ?? false);
    }
    // Otherwise the two differ for a reason this editor cannot settle; they
    // follow each other's saves until they match again.
    // `isDirty` only reads refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, id]);

  useEffect(
    () => () => {
      leaveMirrorRef.current?.();
      leaveMirrorRef.current = null;
    },
    [],
  );

  const onLocalSteps = useCallback(
    (steps: unknown[]) => {
      localDirtyRef.current = true;
      mirrorSteps(path, id, steps);
    },
    [path, id],
  );

  const onChange = useCallback(() => {
    if (!isDirty()) {
      // e.g. the user undid everything back to the saved text
      if (!conflictRef.current) setStatus((s) => (s === "saving" ? s : "saved"));
      return;
    }
    setStatus((s) => (s === "saving" ? s : "dirty"));
    // Changes mirrored from the other editor are saved by that one.
    if (localDirtyRef.current || !isMirrored(path)) autosaver.schedule();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autosaver]);

  const [menu, setMenu] = useState<EditorMenuState | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const openMenu = (e: ReactMouseEvent) => {
    // Only over the text; the front matter keeps the usual menu.
    if (!(e.target instanceof Element) || !e.target.closest(".editor-host")) return;
    const editor = editorRef.current;
    if (!editor) return;
    e.preventDefault();
    setMenu({
      x: e.clientX,
      y: e.clientY,
      section: editor.sectionAt(e.clientX, e.clientY),
      selection: editor.hasSelection(),
      selected: editor.selectionMarkdown(),
    });
  };
  const pasteFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) editorRef.current?.pasteText(text);
    } catch {
      useStore.getState().setError("無法讀取剪貼簿，請改用 Ctrl+V 貼上。");
    }
  };
  const submitToAgent = (section: { name: string; markdown: string }) => {
    const workspaceId = useStore.getState().config.activeWorkspaceId;
    if (!workspaceId) return;
    useTerminal.getState().submit(workspaceId, agentPasteText(path, section.markdown), section.name);
  };

  const keepMine = () => {
    autosaver.cancel();
    void write(true);
  };

  const loadDisk = () => {
    autosaver.cancel();
    void load();
  };

  // Scroll to a heading that a link asked for, once this document is showing.
  const pendingAnchor = useStore((s) => s.pendingAnchor);
  const wantedAnchor = pendingAnchor && samePath(pendingAnchor.path, path) ? pendingAnchor.anchor : null;
  useEffect(() => {
    if (wantedAnchor === null || !focused) return;
    let tries = 0;
    const timer = setInterval(() => {
      const headings = [
        ...(paneRef.current?.querySelectorAll<HTMLElement>(
          ".ProseMirror :is(h1, h2, h3, h4, h5, h6)",
        ) ?? []),
      ];
      tries += 1;
      // The document may still be loading; give it a few seconds.
      if (headings.length === 0 && tries < 30) return;
      clearInterval(timer);
      const store = useStore.getState();
      store.clearAnchor();
      const index = findHeading(
        headings.map((h) => h.textContent ?? ""),
        wantedAnchor,
      );
      if (index < 0) store.setError(`找不到標題「${wantedAnchor}」。`);
      else headings[index].scrollIntoView({ block: "start", behavior: "smooth" });
    }, 100);
    return () => clearInterval(timer);
  }, [wantedAnchor, focused]);

  return (
    <div
      className={`editor-pane is-${side}${focused ? " is-focused" : ""}`}
      data-tab={id}
      role="tabpanel"
      hidden={!active}
      ref={paneRef}
      // Working in a half makes it the current one.
      onPointerDownCapture={() => {
        if (active && !focused) useStore.getState().selectTab(id);
      }}
      onFocusCapture={() => {
        if (active && !focused) useStore.getState().selectTab(id);
      }}
    >
      {conflict && (
        <div className="banner banner-warning" role="alert">
          <span>這份文件已被其他程式修改，而你有尚未儲存的變更。</span>
          <button onClick={loadDisk}>載入磁碟版本</button>
          <button onClick={keepMine}>保留我的版本</button>
        </div>
      )}
      {deleted && !conflict && (
        <div className="banner banner-info" role="status">
          這份文件已從磁碟上移除。繼續編輯會重新建立檔案。
        </div>
      )}
      {saveError && status === "error" && (
        <div className="banner banner-error" role="alert">
          <span>儲存失敗：{saveError}</span>
          <button onClick={() => void write(false)}>重試</button>
        </div>
      )}

      <div className="doc-scroll">
        {doc.state === "loading" && <div className="doc-message">載入中…</div>}
        {doc.state === "error" && (
          <div className="doc-message doc-message-error">
            <p>無法開啟這份文件</p>
            <p className="muted">{doc.message}</p>
          </div>
        )}
        {doc.state === "ready" && (
          <div className="doc-body" onContextMenu={openMenu}>
            {doc.parts.frontMatter && (
              <details className="front-matter">
                <summary>Front matter</summary>
                <pre>{doc.parts.frontMatter.trimEnd()}</pre>
              </details>
            )}
            <MarkdownEditor
              key={doc.version}
              ref={editorRef}
              initialValue={doc.parts.body}
              docPath={path}
              onReady={onReady}
              onChange={onChange}
              onOpenLink={(href) => void useStore.getState().openLink(path, href)}
              onLocalSteps={onLocalSteps}
            />
          </div>
        )}
      </div>
      {menu && (
        <EditorMenu
          menu={menu}
          close={closeMenu}
          onPaste={() => void pasteFromClipboard()}
          onSubmit={submitToAgent}
        />
      )}
    </div>
  );
}
