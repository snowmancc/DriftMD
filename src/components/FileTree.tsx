import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { api, errorMessage, type FolderReport, type TreeNode } from "../lib/api";
import { markdownLinkTo } from "../lib/links";
import { basename, countFiles, isInside, samePath } from "../lib/paths";
import { activeWorkspace, useStore } from "../state/store";
import { LearningItems } from "./Learning";
import { useVideoDialog } from "./VideoDialog";

function stripExtension(name: string): string {
  return name.replace(/\.(md|markdown)$/i, "");
}

async function confirmRemove(node: TreeNode, removeFolder: (path: string) => Promise<void>) {
  const topic = activeWorkspace(useStore.getState().config)?.topic ?? null;
  const topicNote =
    topic && samePath(topic, node.path)
      ? "\n\n這是學習主題的主題資料夾：移除後，這個 workspace 會改回一般 workspace，學習動作、主題總覽與全貌圖都不再出現。之後用「新增 workspace → 學習主題 → 使用既有的資料夾」選這個資料夾，就能完整還原。"
      : "";
  const yes = await ask(
    `要把資料夾「${node.name}」從這個 workspace 移除嗎？\n${node.path}\n\n磁碟上的資料夾與檔案不會被刪除。${topicNote}`,
    { title: "移除資料夾", kind: "warning", okLabel: "移除", cancelLabel: "取消" },
  );
  if (yes) await removeFolder(node.path);
}

type OpenMenu = (node: TreeNode, isRoot: boolean, x: number, y: number, addOnly?: boolean) => void;
interface MenuState {
  node: TreeNode;
  /** A folder added to the workspace itself, rather than one inside it. */
  isRoot: boolean;
  x: number;
  y: number;
  /** Only the ways to add something, as offered by a folder's + button. */
  addOnly?: boolean;
}

/**
 * A row of the tree in which a document's name is typed. Enter (or clicking
 * elsewhere) submits, Esc cancels. An empty or unchanged name cancels too.
 */
function NameRow({
  depth,
  initial,
  ext,
  label,
  placeholder = "檔名",
  onSubmit,
  onCancel,
}: {
  depth: number;
  initial: string;
  ext: string;
  label: string;
  placeholder?: string;
  /** Resolves to false when the name was refused; the row then stays open. */
  onSubmit(name: string): Promise<boolean>;
  onCancel(): void;
}) {
  const [name, setName] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  const busy = useRef(false);

  const submit = async () => {
    if (busy.current) return;
    if (!name.trim() || name.trim() === initial) {
      onCancel();
      return;
    }
    busy.current = true;
    const ok = await onSubmit(name);
    busy.current = false;
    // On failure the reason is shown; keep the row so the name can be fixed.
    if (!ok) input.current?.focus();
  };

  return (
    <li role="none" className="tree-new" style={{ paddingLeft: 8 + depth * 14 }}>
      <span className="tree-icon" aria-hidden="true" />
      <input
        ref={input}
        autoFocus
        value={name}
        maxLength={120}
        placeholder={placeholder}
        aria-label={label}
        spellCheck={false}
        onChange={(e) => setName(e.target.value)}
        onFocus={(e) => e.target.select()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter" && !e.nativeEvent.isComposing) void submit();
          else if (e.key === "Escape") onCancel();
        }}
        onBlur={() => {
          if (!busy.current) void submit();
        }}
      />
      <span className="tree-new-ext" aria-hidden="true">
        {ext}
      </span>
    </li>
  );
}

function Node({
  node,
  depth,
  isRoot,
  openMenu,
}: {
  node: TreeNode;
  depth: number;
  isRoot: boolean;
  openMenu: OpenMenu;
}) {
  const creating = useStore((s) => s.creatingIn === node.path);
  const creatingKind = useStore((s) => s.creatingKind);
  const createFolder = useStore((s) => s.createFolder);
  const renaming = useStore((s) => s.renaming === node.path);
  const createFile = useStore((s) => s.createFile);
  const cancelCreate = useStore((s) => s.cancelCreate);
  const renameFile = useStore((s) => s.renameFile);
  const renameFolder = useStore((s) => s.renameFolder);
  const cancelRename = useStore((s) => s.cancelRename);
  const expanded = useStore((s) => s.expanded.has(node.path));
  const active = useStore(
    (s) => node.kind === "file" && s.activePath !== null && samePath(s.activePath, node.path),
  );
  const toggleExpanded = useStore((s) => s.toggleExpanded);
  const openFile = useStore((s) => s.openFile);

  const indent = { paddingLeft: 8 + depth * 14 };

  if (node.kind === "file" && renaming) {
    return (
      <NameRow
        depth={depth}
        initial={stripExtension(node.name)}
        ext={node.name.slice(stripExtension(node.name).length)}
        label={`${stripExtension(node.name)} 的新檔名`}
        onSubmit={(name) => renameFile(node.path, name)}
        onCancel={cancelRename}
      />
    );
  }

  if (node.kind === "file") {
    return (
      <li role="none">
        <button
          role="treeitem"
          aria-selected={active}
          className={`tree-row tree-file${active ? " is-active" : ""}`}
          style={indent}
          title={node.path}
          onClick={() => void openFile(node.path)}
          onContextMenu={(e) => {
            e.preventDefault();
            openMenu(node, false, e.clientX, e.clientY);
          }}
        >
          <span className="tree-icon" aria-hidden="true" />
          <span className="tree-label">{stripExtension(node.name)}</span>
        </button>
      </li>
    );
  }

  if (renaming && !isRoot) {
    return (
      <NameRow
        depth={depth}
        initial={node.name}
        ext=""
        label={`${node.name} 的新名稱`}
        placeholder="資料夾名稱"
        onSubmit={(name) => renameFolder(node.path, name)}
        onCancel={cancelRename}
      />
    );
  }

  return (
    <li role="none">
      <div
        className={`tree-row-wrap${isRoot ? " is-root" : ""}`}
        onContextMenu={(e) => {
          e.preventDefault();
          // A missing folder can still be removed from the workspace.
          if (!node.missing || isRoot) openMenu(node, isRoot, e.clientX, e.clientY);
        }}
      >
        <button
          role="treeitem"
          aria-expanded={node.missing ? undefined : expanded}
          className={`tree-row tree-dir${node.missing ? " is-missing" : ""}`}
          style={indent}
          title={node.missing ? `找不到資料夾：${node.path}` : node.path}
          disabled={node.missing}
          onClick={() => toggleExpanded(node.path)}
        >
          <span className={`tree-chevron${expanded ? " is-open" : ""}`} aria-hidden="true">
            ›
          </span>
          <span className="tree-label">{node.name}</span>
          {node.missing && <span className="tree-note">找不到</span>}
        </button>
        {!node.missing && (
          <button
            className="tree-add"
            title="在這個資料夾新增文件或資料夾"
            aria-label={`在 ${node.name} 新增`}
            aria-haspopup="menu"
            onClick={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              openMenu(node, isRoot, box.left, box.bottom + 2, true);
            }}
          >
            +
          </button>
        )}
      </div>
      {expanded && !node.missing && (
        <ul role="group">
          {creating && creatingKind === "file" && (
            <NameRow
              depth={depth + 1}
              initial=""
              ext=".md"
              label="新文件的檔名"
              onSubmit={(name) => createFile(node.path, name)}
              onCancel={cancelCreate}
            />
          )}
          {creating && creatingKind === "dir" && (
            <NameRow
              depth={depth + 1}
              initial=""
              ext=""
              label="新資料夾的名稱"
              placeholder="資料夾名稱"
              onSubmit={(name) => createFolder(node.path, name)}
              onCancel={cancelCreate}
            />
          )}
          {node.children.length === 0
            ? !creating && (
                <li className="tree-empty" style={{ paddingLeft: 22 + depth * 14 }}>
                  {isRoot ? "沒有 Markdown 文件" : "空的資料夾"}
                </li>
              )
            : node.children.map((child) => (
                <Node
                  key={child.path}
                  node={child}
                  depth={depth + 1}
                  isRoot={false}
                  openMenu={openMenu}
                />
              ))}
        </ul>
      )}
    </li>
  );
}

/** Asks before a document is deleted. Esc or 取消 keeps it. */
function ConfirmDelete({ node, close }: { node: TreeNode; close: () => void }) {
  const deleteFile = useStore((s) => s.deleteFile);
  const deleteFolder = useStore((s) => s.deleteFolder);
  const folder = node.kind === "dir";
  const unsaved = useStore((s) => {
    const tab = s.tabs.find((t) => samePath(t, node.path));
    return tab !== undefined && s.docStatus[tab] !== undefined && s.docStatus[tab] !== "saved";
  });
  const openInside = useStore((s) => (folder ? s.tabs.filter((t) => isInside(t, node.path)).length : 0));
  const documents = folder ? countFiles(node.children) : 0;
  // What the tree does not show: other files in it, and links into it from outside.
  const [report, setReport] = useState<FolderReport | null>(null);
  useEffect(() => {
    if (!folder) return;
    let current = true;
    api
      .folderReport(node.path)
      .then((r) => current && setReport(r))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [folder, node.path]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [close]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        className="modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-delete-title"
        aria-describedby="confirm-delete-text"
      >
        <h2 id="confirm-delete-title">
          {folder ? `刪除資料夾「${node.name}」？` : `刪除「${stripExtension(node.name)}」？`}
        </h2>
        <div id="confirm-delete-text">
          <p className="modal-path">{node.path}</p>
          {folder ? (
            <p>
              {documents > 0 ? `內含 ${documents} 份 Markdown 文件。` : "裡面沒有 Markdown 文件。"}
              {report && report.others > 0 && `另外還有 ${report.others} 個其他檔案（圖片、PDF 等，樹裡看不到），會一起刪除。`}
              整個資料夾會移到資源回收筒，可以從那裡救回。
              {openInside > 0 && `其中開著的 ${openInside} 份文件會先儲存，再關閉頁籤。`}
            </p>
          ) : null}
          {folder && report && report.incoming.length > 0 && (
            <details className="confirm-more">
              <summary>
                資料夾以外有 {report.incoming.length} 份文件連到這裡面的文件，刪除後這些連結會失效。
              </summary>
              <ul>
                {report.incoming.map((p) => (
                  <li key={p} title={p}>
                    {stripExtension(basename(p))}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {!folder && (
            <p>
              檔案會移到資源回收筒。
              {unsaved && "這份文件尚未儲存的變更會一併捨棄。"}
            </p>
          )}
        </div>
        <div className="modal-actions">
          <button autoFocus onClick={close}>
            取消
          </button>
          <button
            className="danger"
            onClick={() => {
              close();
              void (folder ? deleteFolder(node.path) : deleteFile(node.path));
            }}
          >
            刪除
          </button>
        </div>
      </div>
    </div>
  );
}

/** Right-click menu of a folder or a document. */
/** Put text on the clipboard and say so. */
async function copyText(text: string, done: string): Promise<void> {
  const { setError } = useStore.getState();
  try {
    await navigator.clipboard.writeText(text);
    setError(done);
  } catch {
    setError("無法複製到剪貼簿。");
  }
}

function TreeMenu({
  menu,
  close,
  askDelete,
}: {
  menu: MenuState;
  close: () => void;
  askDelete: (node: TreeNode) => void;
}) {
  const startCreate = useStore((s) => s.startCreate);
  const startRename = useStore((s) => s.startRename);
  const removeFolder = useStore((s) => s.removeFolder);
  const { node, isRoot, addOnly } = menu;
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
      if (e.key === "Escape") close();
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

  return (
    <div
      ref={ref}
      className="context-menu"
      role="menu"
      aria-label={node.name}
      style={pos}
      onContextMenu={(e) => e.preventDefault()}
    >
      {node.kind === "dir" ? (
        <>
          {!node.missing && (
            <button
              role="menuitem"
              autoFocus
              onClick={() => {
                close();
                startCreate(node.path);
              }}
            >
              新增文件
            </button>
          )}
          {!node.missing && (
            <button
              role="menuitem"
              onClick={() => {
                close();
                startCreate(node.path, "dir");
              }}
            >
              新增資料夾
            </button>
          )}
          {!isRoot && !addOnly && (
            <button
              role="menuitem"
              onClick={() => {
                close();
                startRename(node.path);
              }}
            >
              重新命名
            </button>
          )}
          {isRoot && !addOnly && (
            <button
              role="menuitem"
              autoFocus={node.missing}
              onClick={() => {
                close();
                void confirmRemove(node, removeFolder);
              }}
            >
              從 workspace 移除
            </button>
          )}
          {!addOnly && !node.missing && (
            <button
              role="menuitem"
              title="會連到 YouTube 取得影片資訊與字幕"
              onClick={() => {
                close();
                useVideoDialog.getState().open(node.path);
              }}
            >
              從 YouTube 影片建立筆記…
            </button>
          )}
          {!addOnly && (
            <button
              role="menuitem"
              disabled={node.missing}
              onClick={() => {
                close();
                api.revealPath(node.path).catch((e) => useStore.getState().setError(errorMessage(e)));
              }}
            >
              在檔案總管中開啟
            </button>
          )}
          {!addOnly && (
            <button
              role="menuitem"
              onClick={() => {
                close();
                void copyText(node.path, "已複製資料夾路徑。");
              }}
            >
              複製路徑
            </button>
          )}
          {!isRoot && !addOnly && (
            <button
              role="menuitem"
              className="menu-danger"
              onClick={() => {
                close();
                askDelete(node);
              }}
            >
              刪除
            </button>
          )}
        </>
      ) : (
        <>
          <button
            role="menuitem"
            autoFocus
            onClick={() => {
              close();
              startRename(node.path);
            }}
          >
            重新命名
          </button>
          <button
            role="menuitem"
            title="複製成 Markdown 連結，貼到文件中即可用 Ctrl+點擊開啟"
            onClick={() => {
              close();
              // Relative to the document being edited, where it will be pasted.
              const from = useStore.getState().activePath;
              const link = markdownLinkTo(node.path, from && !samePath(from, node.path) ? from : null);
              void copyText(link, `已複製連結：${link}`);
            }}
          >
            複製連結
          </button>
          <button
            role="menuitem"
            onClick={() => {
              close();
              api.revealPath(node.path).catch((e) => useStore.getState().setError(errorMessage(e)));
            }}
          >
            在檔案總管中顯示
          </button>
          <button
            role="menuitem"
            onClick={() => {
              close();
              void copyText(node.path, "已複製檔案路徑。");
            }}
          >
            複製路徑
          </button>
          <button
            role="menuitem"
            className="menu-danger"
            onClick={() => {
              close();
              askDelete(node);
            }}
          >
            刪除
          </button>
          <LearningItems path={node.path} close={close} />
        </>
      )}
    </div>
  );
}

export function FileTree() {
  const tree = useStore((s) => s.tree);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [deleting, setDeleting] = useState<TreeNode | null>(null);
  const openMenu = useRef<OpenMenu>((node, isRoot, x, y, addOnly) => setMenu({ node, isRoot, x, y, addOnly })).current;
  const close = useRef(() => setMenu(null)).current;
  const closeDelete = useRef(() => setDeleting(null)).current;
  return (
    <>
      <ul className="tree" role="tree" aria-label="文件">
        {tree.map((root) => (
          <Node key={root.path} node={root} depth={0} isRoot openMenu={openMenu} />
        ))}
      </ul>
      {menu && <TreeMenu menu={menu} close={close} askDelete={setDeleting} />}
      {deleting && <ConfirmDelete node={deleting} close={closeDelete} />}
    </>
  );
}
