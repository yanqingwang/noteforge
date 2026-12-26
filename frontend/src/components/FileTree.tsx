import { useEffect, useState, memo, useCallback, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { FileEntry } from "../App";
import { Icon } from "./Icon";
import { Folder, FileText, Globe, Home } from "lucide-react";
import { isRenderableFile } from "../utils/renderable";
import { uiPrompt, uiConfirm } from "../utils/uiDialog";
import { ensureNoteFileName, isValidEntryName, remapVaultPath } from "../utils/vaultPath";
import { editorBridge } from "../editor/bridge";

type SortMode = "name-asc" | "name-desc" | "modified-desc" | "modified-asc" | "size-desc" | "size-asc";

interface FileTreeProps {
  files: FileEntry[];
  activeFile: string;
  onSelect: (path: string) => void;
  /** 当前 vault 路径，用于按 vault 持久化文件夹展开状态（缺省不持久化） */
  vaultPath?: string;
  /** 插件通过 registerExtensions 声明接管的扩展名（额外纳入文件树） */
  extraExts?: readonly string[];
  /** 文件系统操作（增删改）成功后刷新树 */
  onFsChange?: () => void;
  /** 操作结果提示（走宿主状态栏） */
  onStatus?: (msg: string) => void;
  /** 移动端：只保留笔记列表，工具区（排序/展开/新建）收进「⋯」面板 */
  focusFiles?: boolean;
  /** 文件/文件夹改名或移动成功后的宿主回调（用于同步标签页、缓存等） */
  onPathRenamed?: (from: string, to: string, isDir: boolean) => void;
}

/** 收集一个文件路径的全部祖先目录（vault 相对路径） */
function ancestorDirs(path: string): string[] {
  const parts = path.split("/");
  parts.pop();
  const dirs: string[] = [];
  let acc = "";
  for (const p of parts) {
    acc = acc ? `${acc}/${p}` : p;
    dirs.push(acc);
  }
  return dirs;
}

const storageKey = (vaultPath?: string) => (vaultPath ? `nf-expanded:${vaultPath}` : "");

/** 文件树右键菜单的目标 */
interface CtxTarget { path: string; name: string; isDir: boolean; }

/** 原地重命名状态：文件树内直接改标题，不再弹窗 */
interface RenameState { path: string; name: string; isDir: boolean; }

/** 文件名去掉可渲染扩展名，编辑时只露出“标题”部分（类 Typora / Obsidian） */
function stripNoteExt(name: string, extraExts: readonly string[] = []): string {
  const m = /\.(md|markdown|html?)$/i.exec(name);
  if (m) return name.slice(0, -m[0].length);
  const dot = name.lastIndexOf(".");
  if (dot > 0) {
    const ext = name.slice(dot + 1).toLowerCase();
    if (extraExts.some((e) => e.replace(/^\./, "").toLowerCase() === ext)) return name.slice(0, dot);
  }
  return name;
}

/**
 * 原地重命名的输入框。
 *
 * 关键细节：中文输入法里 Enter 是「确认候选词」，直接提交会把拼音当成新名字。
 * 组合期间用 isComposing / keyCode 229 挡住，只有真正结束组合后的 Enter 才保存。
 * 失焦一律视为取消：手机上「点抽屉空白处 / 键盘收起」很常见，如果 blur 也提交，
 * 手指划一下就会把名字改掉。要保存就按「完成」或回车。
 */
function InlineRename({ initial, isDir, extraExts, onCommit, onCancel }: {
  initial: string; isDir: boolean; extraExts: readonly string[];
  onCommit: (next: string) => void; onCancel: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const done = useRef(false);
  const [value, setValue] = useState(() => (isDir ? initial : stripNoteExt(initial, extraExts)));

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.select();
  }, []);

  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    if (commit) onCommit(value);
    else {
      // 主动收起键盘：移动端只清状态不 blur 的话，软键盘会悬在列表上方
      try { ref.current?.blur(); } catch { /* 元素可能已卸载 */ }
      onCancel();
    }
  };

  return (
    <input
      ref={ref}
      type="text"
      className="nf-ft-rename"
      value={value}
      data-nf-rename-input="1"
      spellCheck={false}
      autoComplete="off"
      enterKeyHint="done"
      onChange={(e) => setValue(e.target.value)}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          if (e.nativeEvent.isComposing || composing.current || e.keyCode === 229) return;
          e.preventDefault();
          finish(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(false);
        }
      }}
      onBlur={() => finish(false)}
    />
  );
}

const FileTree = memo(function FileTree({
  files, activeFile, onSelect, vaultPath, extraExts, onFsChange, onStatus,
  focusFiles = false, onPathRenamed,
}: FileTreeProps) {
  const [sortMode, setSortMode] = useState<SortMode>("modified-desc");
  const [dirsFirst, setDirsFirst] = useState(true);
  // 展开状态取反义（默认空集 = 全部折叠，类 Obsidian）；按 vault 持久化
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(storageKey(vaultPath));
      if (raw) return new Set(JSON.parse(raw) as string[]);
    } catch { /* 损坏则回退默认 */ }
    return new Set();
  });

  const tree = buildTree(files, sortMode, dirsFirst, extraExts);
  const noteCount = files.filter(f => !f.is_dir && isRenderableFile(f.path, extraExts)).length;

  // 持久化展开状态（仅针对当前 vault）
  useEffect(() => {
    if (!vaultPath) return;
    try { localStorage.setItem(storageKey(vaultPath), JSON.stringify([...expanded])); } catch { /* 忽略 */ }
  }, [expanded, vaultPath]);

  // 打开/跳转文件时自动展开其所在目录（Obsidian 行为）
  useEffect(() => {
    if (!activeFile) return;
    const dirs = ancestorDirs(activeFile);
    if (dirs.length === 0) return;
    setExpanded(prev => {
      if (dirs.every(d => prev.has(d))) return prev;
      const next = new Set(prev);
      for (const d of dirs) next.add(d);
      return next;
    });
  }, [activeFile]);

  const collectDirKeys = (nodes: TreeNode[], acc = new Set<string>()): Set<string> => {
    for (const n of nodes) {
      if (n.isDir) { acc.add(n.path || n.name); collectDirKeys(n.children, acc); }
    }
    return acc;
  };

  // ── 增删改：右键菜单 + 顶部快捷按钮 ──────────────────────────────
  const [ctx, setCtx] = useState<{ x: number; y: number; target: CtxTarget } | null>(null);
  const closeCtx = useCallback(() => setCtx(null), []);
  // 点击任意处 / Escape 关闭右键菜单
  useEffect(() => {
    if (!ctx) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setCtx(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ctx]);

  const say = (msg: string) => onStatus?.(msg);

  /** 改名/移动前先把当前笔记落盘；路径切换后编辑器会按新文件重新加载。 */
  const flushActiveSave = async (affected: boolean) => {
    if (!affected || editorBridge.activeFile !== activeFile) return;
    await Promise.resolve(editorBridge.requestSave?.());
  };

  const finishPathChange = (from: string, to: string, isDir: boolean) => {
    setExpanded(prev => new Set([...prev].map(p => remapVaultPath(p, from, to, isDir))));
    if (onPathRenamed) {
      onPathRenamed(from, to, isDir);
      return;
    }
    const mapped = activeFile ? remapVaultPath(activeFile, from, to, isDir) : "";
    if (mapped && mapped !== activeFile) onSelect(mapped);
  };

  const newNote = async (dir?: string) => {
    const where = dir ? `${dir}/` : "";
    const name = await uiPrompt({
      title: "新建笔记",
      message: where || "vault 根目录",
      value: "新笔记.md",
      placeholder: "文件名，例如 新笔记.md",
    });
    if (!name) return;
    if (!isValidEntryName(name)) { say("⚠ 名称不能为空且不能含路径分隔符"); return; }
    const rel = `${where}${ensureNoteFileName(name, extraExts)}`;
    try {
      await invoke("create_note", { notePath: rel });
      say(`已创建: ${rel}`);
      onFsChange?.();
      // 创建即打开（Obsidian 行为）
      onSelect(rel);
    } catch (e: any) { say(`创建失败: ${e}`); }
  };

  const newFolder = async (dir?: string) => {
    const where = dir ? `${dir}/` : "";
    const name = await uiPrompt({
      title: "新建文件夹",
      message: where || "vault 根目录",
      value: "新文件夹",
      placeholder: "文件夹名",
    });
    if (!name) return;
    if (!isValidEntryName(name)) { say("⚠ 名称不能为空且不能含路径分隔符"); return; }
    const rel = `${where}${name.trim()}`;
    try {
      await invoke("create_folder", { folderPath: rel });
      say(`已创建文件夹: ${rel}`);
      setExpanded(prev => new Set(prev).add(rel));
      onFsChange?.();
    } catch (e: any) { say(`创建文件夹失败: ${e}`); }
  };

  // 原地重命名：文件树里直接改标题，不再弹窗
  const [renaming, setRenaming] = useState<RenameState | null>(null);
  // 长按与系统 contextmenu 可能同时触发：进入改名时顺手收起右键菜单，避免两层浮层叠在一起
  const startRename = (t: CtxTarget) => {
    setCtx(null);
    setRenaming({ path: t.path, name: t.name, isDir: t.isDir });
  };

  /**
   * 应用新名字。笔记只显示标题（隐藏 .md），用户输入“三体”不应把扩展名弄丢，
   * 因此笔记沿用原扩展名；用户显式输入了别的扩展名则以其为准。
   */
  const commitRename = async (t: RenameState, raw: string) => {
    // 先清状态：卸载输入框会触发 blur，blur 走的是 onCancel，
    // 此时 renaming 已经不是这一项，onCancel 自然空转。
    setRenaming(null);
    const name = raw.trim();
    if (!name || name === t.name) return;
    if (!isValidEntryName(name)) { say("⚠ 名称不能为空且不能含路径分隔符"); return; }
    let finalName = name;
    if (!t.isDir && !isRenderableFile(name, extraExts)) {
      const ext = /\.[^.]+$/.exec(t.name)?.[0] ?? ".md";
      finalName = `${name}${ext}`;
    }
    const slash = t.path.lastIndexOf("/");
    const newPath = (slash >= 0 ? t.path.slice(0, slash + 1) : "") + finalName;
    const affected = !!activeFile && remapVaultPath(activeFile, t.path, newPath, t.isDir) !== activeFile;
    try {
      await flushActiveSave(affected);
      await invoke("rename_entry", { oldPath: t.path, newPath });
      say(`已重命名: ${t.path} → ${newPath}`);
      finishPathChange(t.path, newPath, t.isDir);
      onFsChange?.();
    } catch (e: any) { say(`重命名失败: ${e}`); }
  };

  const remove = async (t: CtxTarget) => {
    const what = t.isDir ? `文件夹「${t.name}」及其全部内容` : `文件「${t.name}」`;
    const ok = await uiConfirm({
      title: "确认删除",
      message: `确定删除${what}？\n路径: ${t.path}\n（不可恢复）`,
      confirmText: "删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await invoke("delete_entry", { entryPath: t.path, recursive: t.isDir });
      say(`已删除: ${t.path}`);
      onFsChange?.();
    } catch (e: any) { say(`删除失败: ${e}`); }
  };

  // ── 移动：右键「移动到…」选目标文件夹 / 拖拽到文件夹 ────────────
  const [moveTarget, setMoveTarget] = useState<CtxTarget | null>(null);
  const [drag, setDrag] = useState<CtxTarget | null>(null);
  const [dropDir, setDropDir] = useState<string | null>(null); // null=无高亮; ""=根目录

  const moveTo = async (t: CtxTarget, dir: string) => {
    const slash = t.path.lastIndexOf("/");
    const curDir = slash >= 0 ? t.path.slice(0, slash) : "";
    if (dir === curDir) return; // 原地无操作
    if (t.isDir && (dir === t.path || dir.startsWith(t.path + "/"))) {
      say("⚠ 不能把文件夹移动到它自己或其子目录里");
      return;
    }
    const newPath = dir ? `${dir}/${t.name}` : t.name;
    const affected = !!activeFile && remapVaultPath(activeFile, t.path, newPath, t.isDir) !== activeFile;
    try {
      await flushActiveSave(affected);
      await invoke("rename_entry", { oldPath: t.path, newPath });
      say(`已移动: ${t.path} → ${newPath}`);
      if (dir) setExpanded(prev => new Set(prev).add(dir));
      finishPathChange(t.path, newPath, t.isDir);
      onFsChange?.();
    } catch (e: any) { say(`移动失败: ${e}`); }
  };

  // 全部文件夹（按路径深度排序，供「移动到」选择器用）
  const allDirs = [...collectDirKeys(tree)].sort((a, b) =>
    a.split("/").length - b.split("/").length || a.localeCompare(b));

  const ctxItems = (t: CtxTarget): { label: string; action: () => void; danger?: boolean }[] =>
    t.isDir
      ? [
          { label: "📄 在此新建笔记", action: () => void newNote(t.path) },
          { label: "📁 在此新建文件夹", action: () => void newFolder(t.path) },
          { label: "✏ 重命名", action: () => startRename(t) },
          { label: "📂 移动到…", action: () => setMoveTarget(t) },
          { label: "🗑 删除", action: () => void remove(t), danger: true },
        ]
      : [
          { label: "打开", action: () => onSelect(t.path) },
          { label: "✏ 重命名", action: () => startRename(t) },
          { label: "📂 移动到…", action: () => setMoveTarget(t) },
          { label: "🗑 删除", action: () => void remove(t), danger: true },
        ];

  const smallBtn: React.CSSProperties = {
    flex: 1, fontSize: 11, padding: "2px 0", border: "1px solid var(--nf-border)", borderRadius: 3,
    background: "var(--nf-bg)", cursor: "pointer", color: "var(--nf-text)",
  };

  return (
    <div className={focusFiles ? "nf-ft nf-ft-focus" : "nf-ft"}
      style={{ width: 260, minWidth: 200, background: "var(--nf-surface)", borderRight: "1px solid var(--nf-border)", display: "flex", flexDirection: "column", overflow: "hidden" }}>
      {/* Sort controls —— 移动端收进「⋯」，列表直接铺满 */}
      {!focusFiles && (
      <div style={{ padding: "6px 10px", borderBottom: "1px solid var(--nf-border)", display: "flex", flexDirection: "column", gap: 4 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontWeight: 600, fontSize: 13, color: "var(--nf-text)", display: "inline-flex", alignItems: "center", gap: 4 }}><Icon as={Folder} size={13} /> {noteCount}</span>
          <label style={{ fontSize: 11, display: "flex", alignItems: "center", gap: 4, cursor: "pointer" }}>
            <input type="checkbox" checked={dirsFirst} onChange={e => setDirsFirst(e.target.checked)} />
            目录优先
          </label>
        </div>
        <select value={sortMode} onChange={e => setSortMode(e.target.value as SortMode)}
          style={{ fontSize: 11, padding: "2px 4px", border: "1px solid var(--nf-border)", borderRadius: 3, background: "var(--nf-bg)" }}>
          <option value="modified-desc">修改时间 ↓</option>
          <option value="modified-asc">修改时间 ↑</option>
          <option value="name-asc">名称 A-Z</option>
          <option value="name-desc">名称 Z-A</option>
          <option value="size-desc">大小 ↓</option>
          <option value="size-asc">大小 ↑</option>
        </select>
        {/* 批量展开/折叠 + 新建 */}
        <div style={{ display: "flex", gap: 4 }}>
          <button style={smallBtn} onClick={() => setExpanded(collectDirKeys(tree))}>展开全部</button>
          <button style={smallBtn} onClick={() => setExpanded(new Set())}>折叠全部</button>
        </div>
        <div style={{ display: "flex", gap: 4 }}>
          <button style={smallBtn} onClick={() => void newNote()}>＋ 笔记</button>
          <button style={smallBtn} onClick={() => void newFolder()}>＋ 文件夹</button>
        </div>
      </div>
      )}
      {focusFiles && (
        <div style={{ display: "flex", gap: 8, padding: "8px 10px", borderBottom: "1px solid var(--nf-border)" }}>
          <button className="nf-ft-act" onClick={() => void newFolder()}>＋ 文件夹</button>
        </div>
      )}

      {/* Tree（空白处 = 根目录放置区） */}
      <div style={{ flex: 1, overflowY: "auto", padding: "4px 0",
        outline: dropDir === "" ? "2px dashed var(--nf-accent)" : "none", outlineOffset: -4 }}
        onContextMenu={(e) => { e.preventDefault(); setCtx(null); }}
        onDragOver={(e) => { if (drag) { e.preventDefault(); setDropDir(""); } }}
        onDragLeave={(e) => {
          if (dropDir === "" && !(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setDropDir(null);
        }}
        onDrop={(e) => {
          if (!drag) return;
          e.preventDefault();
          const t = drag;
          setDrag(null); setDropDir(null);
          void moveTo(t, "");
        }}>
        {tree.map(item => (
          <TreeItem key={item.path || item.name} item={item} depth={0}
            activeFile={activeFile} onSelect={onSelect}
            expanded={expanded} setExpanded={setExpanded}
            onCtx={(target, x, y) => setCtx({ x, y, target })}
            renaming={renaming} onStartRename={startRename}
            onCommitRename={(t, v) => void commitRename(t, v)}
            onCancelRename={(path) => setRenaming((cur) => (cur?.path === path ? null : cur))}
            extraExts={extraExts ?? []}
            drag={drag} setDrag={setDrag} dropDir={dropDir} setDropDir={setDropDir}
            onMoveTo={moveTo} />
        ))}
      </div>

      {/* 右键菜单 */}
      {ctx && (
        <div style={{ position: "fixed", inset: 0, zIndex: 9000 }} onClick={closeCtx} onContextMenu={(e) => { e.preventDefault(); closeCtx(); }}>
          <div className="nf-popover" style={{
            position: "fixed", left: Math.min(ctx.x, window.innerWidth - 180), top: Math.min(ctx.y, window.innerHeight - 160),
            minWidth: 160, padding: 4, fontSize: 13,
          }} onClick={(e) => e.stopPropagation()}>
            {ctxItems(ctx.target).map((it) => (
              <div key={it.label}
                style={{
                  padding: "6px 10px", borderRadius: 4, cursor: "pointer",
                  color: it.danger ? "#c0392b" : "inherit", whiteSpace: "nowrap",
                }}
                onClick={() => { closeCtx(); it.action(); }}
                onMouseEnter={(e) => { (e.target as HTMLElement).style.background = "var(--nf-hover)"; }}
                onMouseLeave={(e) => { (e.target as HTMLElement).style.background = "transparent"; }}
              >{it.label}</div>
            ))}
          </div>
        </div>
      )}

      {/* 移动到：目标文件夹选择器 */}
      {moveTarget && (
        <div style={{ position: "fixed", inset: 0, zIndex: 9100, background: "var(--nf-overlay)" }}
          onClick={() => setMoveTarget(null)}>
          <div className="nf-popover" style={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%,-50%)",
            width: 260, maxHeight: "70vh", overflowY: "auto", padding: 6, fontSize: 13 }}
            onClick={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 600, padding: "4px 6px 8px" }}>
              移动「{moveTarget.name}」到：
            </div>
            {["", ...allDirs].map((d) => {
              const depth = d ? d.split("/").length : 0;
              // 文件夹不能移到自己/自己的子目录里
              const isSelf = moveTarget.isDir && (d === moveTarget.path || d.startsWith(moveTarget.path + "/"));
              return (
                <div key={d || "/"} style={{
                  padding: "5px 8px", paddingLeft: 8 + depth * 14, borderRadius: 4,
                  cursor: isSelf ? "not-allowed" : "pointer", opacity: isSelf ? 0.4 : 1,
                  whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
                }}
                  title={d || "（vault 根目录）"}
                  onClick={() => { if (isSelf) return; const t = moveTarget; setMoveTarget(null); void moveTo(t, d); }}
                  onMouseEnter={(e) => { if (!isSelf) (e.target as HTMLElement).style.background = "var(--nf-hover)"; }}
                  onMouseLeave={(e) => { (e.target as HTMLElement).style.background = "transparent"; }}
                ><span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>{d
                  ? <><Icon as={Folder} size={13} /> {d.split("/").pop()}</>
                  : <><Icon as={Home} size={13} />（vault 根目录）</>}</span></div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
});

interface TreeNode { name: string; path?: string; isDir: boolean; modified: number; size: number; children: TreeNode[]; }

function TreeItem({
  item, depth, activeFile, onSelect, expanded, setExpanded, onCtx, drag, setDrag, dropDir, setDropDir, onMoveTo,
  renaming, onStartRename, onCommitRename, onCancelRename, extraExts,
}: {
  item: TreeNode; depth: number; activeFile: string; onSelect: (p: string) => void;
  expanded: Set<string>; setExpanded: (s: Set<string> | ((prev: Set<string>) => Set<string>)) => void;
  onCtx: (target: CtxTarget, x: number, y: number) => void;
  drag: CtxTarget | null; setDrag: (t: CtxTarget | null) => void;
  dropDir: string | null; setDropDir: (d: string | null) => void;
  onMoveTo: (t: CtxTarget, dir: string) => void;
  renaming: RenameState | null;
  onStartRename: (t: CtxTarget) => void;
  onCommitRename: (t: RenameState, next: string) => void;
  onCancelRename: (path: string) => void;
  extraExts: readonly string[];
}) {
  const key = item.path || item.name;
  const isCollapsed = item.isDir && !expanded.has(key);
  const indent = depth * 16;
  const isRenaming = renaming?.path === key;
  const self: CtxTarget = { path: key, name: item.name, isDir: item.isDir };

  // 长按（触屏）= 进入原地改名：手机上不用翻右键菜单。
  // 手指轻微滑动（滚动列表）时取消，避免误触发。
  const pressTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pressOrigin = useRef<{ x: number; y: number } | null>(null);
  // 手指长按触发改名后，紧随其后的 contextmenu 要吞掉；鼠标右键仍走菜单
  const touchRenameAt = useRef(0);
  const cancelPress = () => {
    if (pressTimer.current) clearTimeout(pressTimer.current);
    pressTimer.current = undefined;
    pressOrigin.current = null;
  };
  useEffect(() => cancelPress, []);
  const pressProps = {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType === "mouse" || isRenaming) return;
      pressOrigin.current = { x: e.clientX, y: e.clientY };
      pressTimer.current = setTimeout(() => {
        pressTimer.current = undefined;
          // 长按已被我们接管：压住系统长按菜单/文字选择，否则会和输入框抢焦点
          if (navigator.vibrate) { try { navigator.vibrate(8); } catch { /* 忽略 */ } }
          touchRenameAt.current = Date.now();
        onStartRename(self);
      }, 480);
    },
    onPointerMove: (e: React.PointerEvent) => {
      const o = pressOrigin.current;
      if (o && (Math.abs(e.clientX - o.x) > 8 || Math.abs(e.clientY - o.y) > 8)) cancelPress();
    },
    onPointerUp: cancelPress,
    onPointerCancel: cancelPress,
  };

  /** 双击 / F2 也进入原地改名（桌面习惯） */
  const renameProps = {
    onDoubleClick: (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      onStartRename(self);
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "F2") { e.preventDefault(); e.stopPropagation(); onStartRename(self); }
    },
    tabIndex: 0,
  };

  const renameInput = isRenaming ? (
    <InlineRename
      initial={item.name}
      isDir={item.isDir}
      extraExts={extraExts}
      onCommit={(next) => onCommitRename({ path: key, name: item.name, isDir: item.isDir }, next)}
      onCancel={() => {
        // 只有「这一项仍在改名状态」才取消；改名成功后状态已被提交方清空，
        // 卸载触发的 blur 不会误伤刚提交的结果，也不会取消别的行的编辑。
        onCancelRename(key);
      }}
    />
  ) : null;

  const dragProps = {
    draggable: !isRenaming,
    onDragStart: (e: React.DragEvent) => {
      setDrag({ path: key, name: item.name, isDir: item.isDir });
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", key);
    },
    onDragEnd: () => { setDrag(null); setDropDir(null); },
  };

  if (item.isDir) {
    // 拖拽合法性：不能放到自己/自己的子目录里
    const canDrop = drag && (!drag.isDir || !(key === drag.path || key.startsWith(drag.path + "/")));
    return (
      <>
        <div data-nf-dir={item.name}
          style={{ padding: "3px 12px", paddingLeft: 12 + indent, cursor: "pointer", fontSize: 13, color: "var(--nf-text)", fontWeight: 500,
            display: "flex", alignItems: "center", gap: 4,
            background: dropDir === key ? "var(--nf-selected)" : undefined,
            outline: dropDir === key ? "1px dashed var(--nf-accent)" : "none" }}
          onClick={() => setExpanded(prev => {
            const n = new Set(prev);
            if (isCollapsed) n.add(key); else n.delete(key);
            return n;
          })}
          onContextMenu={(e) => {
            e.preventDefault(); e.stopPropagation();
            // 触屏长按已经进入原地改名，不再叠一层右键菜单
            if (Date.now() - touchRenameAt.current < 1200) return;
            onCtx({ path: item.path || item.name, name: item.name, isDir: true }, e.clientX, e.clientY);
          }}
          {...dragProps}
          {...pressProps}
          {...renameProps}
          onDragOver={(e) => {
            if (!canDrop) return;
            e.preventDefault(); e.stopPropagation(); setDropDir(key);
          }}
          onDragLeave={(e) => {
            if (dropDir === key && !(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setDropDir(null);
          }}
          onDrop={(e) => {
            if (!canDrop) return;
            e.preventDefault(); e.stopPropagation();
            const t = drag!;
            setDrag(null); setDropDir(null);
            onMoveTo(t, key);
          }}>
          {isRenaming ? (
            <>{renameInput}</>
          ) : (
            <>
              <span>{isCollapsed ? "▶" : "▼"}</span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}><Icon as={Folder} size={14} /> {item.name}</span>
            </>
          )}
        </div>
        {!isCollapsed && item.children.map(c => (
          <TreeItem key={c.path || c.name} item={c} depth={depth + 1}
            activeFile={activeFile} onSelect={onSelect} expanded={expanded} setExpanded={setExpanded}
            onCtx={onCtx}
            renaming={renaming} onStartRename={onStartRename} onCommitRename={onCommitRename}
            onCancelRename={onCancelRename} extraExts={extraExts}
            drag={drag} setDrag={setDrag} dropDir={dropDir} setDropDir={setDropDir}
            onMoveTo={onMoveTo} />
        ))}
      </>
    );
  }

  const isHtml = /\.html?$/i.test(item.name);
  return (
    <div data-nf-file={item.name}
      style={{ padding: "3px 12px", paddingLeft: 12 + indent, cursor: "pointer", fontSize: 13,
        background: activeFile === item.path ? "var(--nf-selected)" : "transparent", color: "var(--nf-text)", display: "flex", alignItems: "center", gap: 4 }}
      onClick={() => item.path && onSelect(item.path)}
      onContextMenu={(e) => {
        e.preventDefault(); e.stopPropagation();
        if (Date.now() - touchRenameAt.current < 1200) return;
        if (item.path) onCtx({ path: item.path, name: item.name, isDir: false }, e.clientX, e.clientY);
      }}
      {...dragProps}
      {...pressProps}
      {...renameProps}
      onMouseEnter={e => { if (activeFile !== item.path) (e.target as HTMLElement).style.background = "var(--nf-hover)"; }}
      onMouseLeave={e => { if (activeFile !== item.path) (e.target as HTMLElement).style.background = "transparent"; }}>
      <span style={{ display: "inline-flex", color: "var(--nf-muted)" }}>{isHtml ? <Icon as={Globe} size={14} /> : <Icon as={FileText} size={14} />}</span>
      {isRenaming ? (
        renameInput
      ) : (
        <>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>{item.name}</span>
          <span style={{ fontSize: 10, color: "var(--nf-faint)" }}>{fmtTime(item.modified)}</span>
        </>
      )}
    </div>
  );
}

function fmtTime(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

function buildTree(
  files: FileEntry[],
  sortMode: SortMode,
  dirsFirst: boolean,
  extraExts: readonly string[] = [],
): TreeNode[] {
  const visible = files.filter(f => !f.is_dir && isRenderableFile(f.path, extraExts));
  const root: TreeNode[] = [];
  const dirMap = new Map<string, TreeNode>();

  // Ensure a directory node exists; creates parent dirs recursively.
  const ensureDir = (dirPath: string): TreeNode => {
    let existing = dirMap.get(dirPath);
    if (existing) return existing;
    const parts = dirPath.split('/');
    const name = parts[parts.length - 1];
    const parentPath = parts.slice(0, -1).join('/');
    const dirEntry = files.find(f => f.is_dir && f.path === dirPath);
    existing = { name, path: dirPath, isDir: true, modified: dirEntry?.modified || 0, size: 0, children: [] };
    dirMap.set(dirPath, existing);
    if (parentPath) {
      const parent = ensureDir(parentPath);
      parent.children.push(existing);
    } else {
      root.push(existing);
    }
    return existing;
  };

  // 先纳入后端返回的全部目录（包括空目录），否则新建文件夹会“隐身”。
  // 浅层优先，确保父目录先拿到自己的元数据。
  const dirs = files.filter(f => f.is_dir).sort((a, b) =>
    a.path.split("/").length - b.path.split("/").length || a.path.localeCompare(b.path));
  for (const dir of dirs) ensureDir(dir.path);

  for (const file of visible) {
    const parts = file.path.split('/');
    const fileName = parts.pop()!;
    const dirPath = parts.join('/');
    if (dirPath) {
      const parent = ensureDir(dirPath);
      parent.children.push({ name: fileName, path: file.path, isDir: false, modified: file.modified, size: file.size, children: [] });
    } else {
      root.push({ name: fileName, path: file.path, isDir: false, modified: file.modified, size: file.size, children: [] });
    }
  }

  const sortDirs = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => {
      if (dirsFirst && a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      let cmp = 0;
      if (sortMode === "name-asc") cmp = a.name.localeCompare(b.name);
      else if (sortMode === "name-desc") cmp = b.name.localeCompare(a.name);
      else if (sortMode === "modified-desc") cmp = b.modified - a.modified;
      else if (sortMode === "modified-asc") cmp = a.modified - b.modified;
      else if (sortMode === "size-desc") cmp = b.size - a.size;
      else if (sortMode === "size-asc") cmp = a.size - b.size;
      return cmp || a.name.localeCompare(b.name);
    });
    for (const n of nodes) if (n.children.length > 0) sortDirs(n.children);
  };

  sortDirs(root);
  return root;
}

export default FileTree;
