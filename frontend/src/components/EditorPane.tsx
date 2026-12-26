import { useCallback, useEffect, useMemo, useRef, useState, memo } from "react";
import { EditorView, keymap, lineNumbers as cmLineNumbers, highlightActiveLine, drawSelection, dropCursor } from "@codemirror/view";
import { EditorState, Compartment } from "@codemirror/state";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { searchKeymap, highlightSelectionMatches, search } from "@codemirror/search";
import { mdLanguage } from "../editor/markdownLang";
import { nfExtensions, DEFAULT_ATTACH_CONFIG } from "../editor/extensions";
import type { AttachConfig } from "../editor/extensions";
import { makeImageSrcResolver } from "../editor/imageSrc";
import { Icon } from "./Icon";
import { FileText } from "lucide-react";
import { editorBridge, EchoTracker, emitCursor } from "../editor/bridge";
import type { OutlineItem } from "../editor/bridge";
import { extractOutline } from "../editor/bridge";
import { hotkeyLabel } from "../commands";
import HtmlViewer from "./HtmlViewer";
import { resolveVaultPath } from "../utils/htmlAssets";
import { resolveWikilink } from "../editor/wikilink";
import { findAnchorPos } from "../editor/anchor";
import { IS_TOUCH } from "../utils/platform";

type ViewMode = "source" | "preview" | "split" | "live" | "html";

/** 待跳转锚点（[[note#标题]] / [[note#^block-id]] 打开后由 App 下发） */
export interface PendingAnchor {
  path: string;
  anchor: string;
  nonce: number;
}

interface EditorPaneProps {
  content: string;
  previewHtml: string;
  activeFile: string;
  files?: { path: string }[];
  onNavigate?: (path: string) => void;
  mode?: ViewMode;
  onSetMode?: (m: ViewMode) => void;
  onContentChange?: (content: string) => void;
  /** 自动保存 / 状态提示回调（可选） */
  onStatus?: (msg: string) => void;
  /** 文档大纲变化回调（M6 大纲面板） */
  onOutline?: (items: OutlineItem[]) => void;
  /** 亮/暗主题 */
  theme?: "light" | "dark";
  /** 当前激活文件是 .html：额外提供「HTML」显示格式，与源码并列切换 */
  htmlFile?: string | null;
  /** vault 配置（图片插入语法 / 附件目录 / 渲染加载方式） */
  vaultConfig?: any;
  /** vault 绝对路径（asset 渲染模式需要） */
  vaultPath?: string;
  /** 全库标签（#tag 自动补全数据源） */
  tags?: { tag: string }[];
  /** 打开文件后待跳转的锚点 */
  pendingAnchor?: PendingAnchor | null;
  /** 锚点跳转完成（或未找到）后的回调 */
  onAnchorConsumed?: () => void;
  /** 焦点模式：仅光标所在块正常显示 */
  focusMode?: boolean;
  /** 打字机模式：光标行垂直居中 */
  typewriterMode?: boolean;
  /** 空状态快捷入口（未打开笔记时显示） */
  onNewNote?: () => void;
  onQuickOpen?: () => void;
}

export type { ViewMode };

const AUTO_SAVE_MS = 2000;

const EditorPane = memo(function EditorPane({
  content, previewHtml, activeFile, files = [], onNavigate, mode: externalMode, onSetMode, onContentChange, onStatus, onOutline, theme = "light", htmlFile = null, vaultConfig = null, vaultPath = "",
  tags = [], pendingAnchor = null, onAnchorConsumed, focusMode = false, typewriterMode = false,
  onNewNote, onQuickOpen,
}: EditorPaneProps) {
  // 触屏（手机/折叠/平板）统一用新的单行顶栏，标题与视图切换在顶栏里，
  // 编辑器自身那行 28px 标题条省掉；桌面 PC 保留。
  const compact = IS_TOUCH;
  const hostRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const liveComp = useRef(new Compartment());
  // 外部未传 mode 时的兜底内部状态
  const [internalMode, setInternalMode] = useState<ViewMode>(() => {
    const saved = localStorage.getItem('nf-view-mode');
    return (saved === "source" || saved === "preview" || saved === "split" || saved === "live") ? saved : "split";
  });
  const mode = externalMode ?? internalMode;
  const setMode = onSetMode ?? setInternalMode;
  // HTML 只是一种显示格式，与源码并列；切走（打开 md）时回落到源码
  const isHtmlFile = !!htmlFile;
  const showHtml = isHtmlFile && mode === "html";
  const effectiveMode: ViewMode = isHtmlFile && mode === "html" ? "source" : mode;

  // 最新 props 的 ref 镜像（避免重建 EditorView）
  const cbRef = useRef({ content, activeFile, onContentChange, onNavigate, onStatus, files, onOutline, theme, vaultConfig, vaultPath });
  cbRef.current = { content, activeFile, onContentChange, onNavigate, onStatus, files, onOutline, theme, vaultConfig, vaultPath };
  const modeRef = useRef(mode);
  modeRef.current = mode;
  // 标签列表热更新（tagIndex 变化不重建 EditorView）
  const tagsRef = useRef(tags);
  tagsRef.current = tags;
  const getTags = useCallback(() => tagsRef.current.map(t => t.tag), []);

  // wikilink 解析（live 装饰与预览共用）：判断链接目标是否存在
  const resolveLink = useCallback((target: string) =>
    resolveWikilink(target, cbRef.current.files as unknown as { path: string; is_dir?: boolean }[]).path !== null, []);

  // 图片/附件插入配置（getter 读 cbRef：改配置后无需重建 EditorView）
  const getAttachConfig = useCallback((): AttachConfig => {
    const c = cbRef.current.vaultConfig || {};
    return {
      dir: c.attachment_dir || DEFAULT_ATTACH_CONFIG.dir,
      subfolder: c.attachment_subfolder !== false,
      linkStyle: c.attachment_link_style || "wikilink",
      nameStyle: c.attachment_name_style || "timestamp",
      linkFormat: c.attachment_link_format || "absolute",
      convertWebp: !!c.attachment_convert_webp,
    };
  }, []);
  const getActiveFile = useCallback(() => cbRef.current.activeFile || "", []);

  // 图片 src 解析（data URL / asset URL）；兼容三种链接写法：
  // 先按 vault 相对，再按「vault 内唯一文件名」，最后按「相对当前笔记目录」。
  const resolveImageSrc = useMemo(() => {
    const base = makeImageSrcResolver(() => ({
      mode: (cbRef.current.vaultConfig?.image_render_mode) || "data",
      vaultPath: cbRef.current.vaultPath || "",
    }));
    const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
    return async (target: string): Promise<string> => {
      const raw = target.replace(/^\.\//, "");
      const cands = [raw];
      if (!raw.includes("/")) {
        const hits = (cbRef.current.files ?? []).filter(f => f.path.split("/").pop() === raw);
        if (hits.length === 1) cands.push(hits[0].path);
      }
      const noteRel = resolveVaultPath(target, dirOf(cbRef.current.activeFile || ""));
      if (noteRel && !cands.includes(noteRel)) cands.push(noteRel);
      let lastErr: unknown;
      for (const c of cands) {
        try { return await base(c); } catch (e) { lastErr = e; }
      }
      throw lastErr ?? new Error(`未找到附件: ${target}`);
    };
  }, []);
  const dirtyRef = useRef(false);
  // 文档字数缓存（仅在内容变化时重算，选区移动直接复用）
  const wordCountRef = useRef(0);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // 编辑器 echo 指纹（乱序安全）：App 异步渲染回写的任何近期旧值都不回灌
  const echoTracker = useRef(new EchoTracker());
  // 当前已加载的文件（区分文件切换与同文件外部修改）
  const fileRef = useRef<string>("");

  const doSave = async () => {
    const view = viewRef.current;
    const file = cbRef.current.activeFile;
    if (!view || !file || !dirtyRef.current) return;
    try {
      await import("@tauri-apps/api/core").then(({ invoke }) =>
        invoke("write_note", { notePath: file, content: view.state.doc.toString() }));
      dirtyRef.current = false;
      cbRef.current.onStatus?.(`✅ 已保存: ${file}`);
    } catch (e) {
      cbRef.current.onStatus?.(`❌ 保存失败: ${e}`);
    }
  };

  const scheduleAutoSave = () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(doSave, AUTO_SAVE_MS);
  };

  const emitOutline = (docStr: string) => {
    cbRef.current.onOutline?.(extractOutline(docStr));
  };
  /** 计算当前光标 / 选区信息并广播 */
  const emitCursorInfo = (view: EditorView) => {
    const main = view.state.selection.main;
    const head = main.head;
    const line = view.state.doc.lineAt(head);
    const words = wordCountRef.current;
    emitCursor({
      line: line.number,
      col: head - line.from + 1,
      selected: Math.abs(main.to - main.from),
      words,
    });
  };

  /**
   * 统计文档字数：中日韩字符逐字计数，其余字母/数字按连续词计数。
   */
  const countWords = (docStr: string) => {
    const m = docStr.match(/[\p{Script=Han}]|[\p{L}\p{N}_]+/gu);
    return m ? m.length : 0;
  };

  // ── 创建 EditorView（一次） ──
  useEffect(() => {
    if (!hostRef.current) return;
    const isLive = () => modeRef.current === "live";
    const view = new EditorView({
      parent: hostRef.current,
      state: EditorState.create({
        doc: cbRef.current.content || "",
        extensions: [
          mdLanguage(),
          history(),
          drawSelection(),
          dropCursor(),
          EditorView.lineWrapping,
          highlightActiveLine(),
          highlightSelectionMatches(),
          search(),
          cmLineNumbers(),
          keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
          // 可重组部分：live 装饰（含主题/快捷键/补全）
          liveComp.current.of(nfExtensions({
            live: isLive(), lineNumbers: !isLive(), getFiles: () => cbRef.current.files.map(f => f.path),
            getTags, focus: focusMode, typewriter: typewriterMode,
            theme: cbRef.current.theme, resolveLink, getAttachConfig, getActiveFile, resolveImageSrc,
          })),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) {
              dirtyRef.current = true;
              const docStr = u.state.doc.toString();
              echoTracker.current.mark(docStr);
              editorBridge.latestDoc = docStr;
              wordCountRef.current = countWords(docStr);
              cbRef.current.onContentChange?.(docStr);
              emitOutline(docStr);
              scheduleAutoSave();
            }
            if (u.docChanged || u.selectionSet) {
              emitCursorInfo(u.view);
            }
          }),
          keymap.of([
            { key: "Mod-s", preventDefault: true, run: () => { doSave(); return true; } },
          ]),
        ],
      }),
    });
    viewRef.current = view;
    editorBridge.view = view;
    // 桥接：App 的保存按钮用最新文档，避免 React 缓存滞后
    editorBridge.requestSave = () => doSave();
    editorBridge.isDirty = () => dirtyRef.current;
    // 注册大纲跳转监听
    const jumpListener = (item: OutlineItem) => {
      const v = viewRef.current;
      if (!v) return;
      const pos = Math.min(item.pos, v.state.doc.length);
      v.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
      v.focus();
    };
    editorBridge.jumpListeners.push(jumpListener);
    // 初始大纲
    emitOutline(view.state.doc.toString());
    // 初始光标信息
    wordCountRef.current = countWords(view.state.doc.toString());
    emitCursorInfo(view);
    return () => {
      view.destroy();
      viewRef.current = null;
      if (editorBridge.view === view) editorBridge.view = null;
      editorBridge.requestSave = null;
      editorBridge.isDirty = null;
      editorBridge.jumpListeners = editorBridge.jumpListeners.filter(f => f !== jumpListener);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── 模式切换：reconfigure live 装饰与行号 ──
  const prevModeRef = useRef(mode);
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const isLive = mode === "live";
    view.dispatch({
      effects: liveComp.current.reconfigure(nfExtensions({
        live: isLive, lineNumbers: !isLive, getFiles: () => cbRef.current.files.map(f => f.path),
        getTags, focus: focusMode, typewriter: typewriterMode,
        theme: cbRef.current.theme, resolveLink, getAttachConfig, getActiveFile, resolveImageSrc,
      })),
    });
    // 模式真正变化时把焦点交还编辑器（点工具栏按钮后可直接继续输入）；
    // theme/vaultConfig 热更新路径不抢焦点。
    if (mode !== prevModeRef.current) {
      prevModeRef.current = mode;
      if (!showHtml) view.focus();
    }
  }, [mode, theme, vaultConfig, resolveImageSrc, showHtml, focusMode, typewriterMode, getTags, resolveLink, getAttachConfig, getActiveFile]);

  // ── 外部内容变化（文件切换 / 缓存加载）→ 全文替换 ──
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const docStr = view.state.doc.toString();
    const isFileSwitch = activeFile !== fileRef.current;

    if (isFileSwitch) {
      // 真正的文件切换：加载外部内容
      fileRef.current = activeFile;
      echoTracker.current.reset(activeFile ? content : undefined);
      if (activeFile && docStr !== content) {
        view.dispatch({ changes: { from: 0, to: docStr.length, insert: content } });
      }
      editorBridge.latestDoc = content;
      editorBridge.activeFile = activeFile;
      emitOutline(content);
      dirtyRef.current = false;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      // 打开文件后把焦点交给编辑器（否则 QuickSwitcher 关闭后焦点留在 body，
      // 键盘快捷键与表格工具条等编辑器内交互都失效）
      if (activeFile) view.focus();
      return;
    }

    // 同一文件：App 异步渲染的回写（含乱序到达的旧值）一律丢弃
    if (echoTracker.current.isEcho(content) || docStr === content) return;
    // 到这里才是同文件的真正外部修改（如磁盘重载）：允许覆盖
    view.dispatch({ changes: { from: 0, to: docStr.length, insert: content } });
    echoTracker.current.reset(content);
    editorBridge.latestDoc = content;
    emitOutline(content);
    dirtyRef.current = false;
    if (saveTimer.current) clearTimeout(saveTimer.current);
  }, [content, activeFile]);

  // ── 锚点跳转：[[note#标题]] / [[note#^block-id]] 打开后滚动定位 ──
  // 声明在「外部内容变化」effect 之后 —— 同一提交内先把文档替换好，再来定位。
  useEffect(() => {
    if (!pendingAnchor || pendingAnchor.path !== activeFile) return;
    const view = viewRef.current;
    if (!view) return;
    // 内容尚未加载进编辑器（异步 read 途中）时等下一轮
    const docStr = view.state.doc.toString();
    if (docStr !== content) return;
    const pos = findAnchorPos(docStr, pendingAnchor.anchor);
    if (pos !== null) {
      view.dispatch({
        selection: { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: "center" }),
      });
      view.focus();
    } else {
      cbRef.current.onStatus?.(`⚠ 未找到锚点: ${pendingAnchor.anchor}`);
    }
    onAnchorConsumed?.();
  }, [pendingAnchor, content, activeFile, onAnchorConsumed]);

  // ── wikilink / data-note 点击跳转（文档级委托，live 装饰与预览共用） ──
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const t = (e.target as HTMLElement).closest('[data-note]') as HTMLElement | null;
      if (t) {
        e.preventDefault();
        const path = t.getAttribute('data-note');
        if (path) cbRef.current.onNavigate?.(path);
      }
    };
    document.addEventListener('click', handler);
    return () => document.removeEventListener('click', handler);
  }, []);

  // ── split 模式滚动同步（编辑器 → 预览） ──
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const scroller = view.scrollDOM;
    let syncing = false;
    const onScroll = () => {
      if (syncing || modeRef.current !== "split") return;
      const pr = previewRef.current;
      if (!pr) return;
      const pct = scroller.scrollHeight > scroller.clientHeight
        ? scroller.scrollTop / (scroller.scrollHeight - scroller.clientHeight) : 0;
      syncing = true;
      pr.scrollTop = pct * (pr.scrollHeight - pr.clientHeight);
      syncing = false;
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, []);

  // ── preview/split 预览面板：wikilink 样式 + 未解析标记 ──
  useEffect(() => {
    const host = previewRef.current;
    if (!host) return;
    host.querySelectorAll('a[data-note]').forEach(a => {
      a.classList.add('wikilink');
      const target = a.getAttribute('data-note') || '';
      const ok = resolveLink(target);
      a.classList.toggle('wikilink-missing', !ok);
      if (ok) a.removeAttribute('title'); else a.setAttribute('title', '未找到该文件');
    });
  }, [previewHtml, mode, files, resolveLink]);

  // ── preview/split 预览面板：把 data-embed / 相对 src 解析为可加载的 URL ──
  // `nf-render` 产出的 `![[img]]` → <img data-embed="…">；标准 `![](… )` → <img src="…">。
  // 具体路径写法（绝对/相对/仅文件名）交给 resolveImageSrc 统一解析。
  useEffect(() => {
    const host = previewRef.current;
    if (!host) return;
    let cancelled = false;
    host.querySelectorAll("img").forEach(img => {
      const embed = img.getAttribute("data-embed");
      if (embed) img.removeAttribute("data-embed");
      const raw = embed ?? img.getAttribute("src") ?? "";
      if (!raw || /^(?:data:|blob:|https?:|asset:)/i.test(raw) || raw.startsWith("#")) return;
      // 已解析过同一个目标就不再重复 IPC（预览会随输入反复重渲染）
      if (img.dataset.nfKey === raw) return;
      img.dataset.nfKey = raw;
      resolveImageSrc(raw)
        .then(url => { if (!cancelled) img.setAttribute("src", url); })
        .catch(() => { if (!cancelled) img.setAttribute("title", `未找到附件: ${raw}`); });
    });
    return () => { cancelled = true; };
  }, [previewHtml, mode, activeFile, resolveImageSrc, vaultConfig]);

  // 组件卸载前保存
  useEffect(() => () => { if (saveTimer.current) clearTimeout(saveTimer.current); }, []);

  // 预览模式隐藏编辑器后恢复时，让 CM6 重新测量尺寸
  useEffect(() => {
    if (effectiveMode !== "preview" && !showHtml) viewRef.current?.requestMeasure();
  }, [mode, showHtml, effectiveMode]);

  return (
    // minHeight: 0 —— 本组件根节点是 App 中间主区（列向 flex）的子项。不写就取
    // min-height:auto（内容高度下限），编辑区一高就把整根 flex 链撑开，.cm-editor
    // 的 height:100% 落在 auto 高度上等于没写，.cm-scroller 拿不到确定高度 →
    // 不成滚动容器 → 外层 overflow:hidden 只裁不滚（表现：滚轮滚不动编辑区）。
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0 }}>
      {/* Tab bar */}
      {!compact && (
      <div style={{ display: "flex", alignItems: "center", padding: "0 8px", height: 28, flexShrink: 0, background: "var(--nf-surface)", borderBottom: "1px solid var(--nf-border)", gap: 4 }}>
        <span style={{ flex: 1, fontSize: 12, color: "var(--nf-muted)", display: "flex", alignItems: "center", gap: 5, minWidth: 0 }}>
          <Icon as={FileText} size={13} /> <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{activeFile || "未打开笔记"}</span>
        </span>
        <div className="view-mode-bar" style={{ display: "flex", gap: 2, background: "var(--nf-panel)", borderRadius: 4, padding: 2 }}>
          {/* HTML 文件：只给「源码 / HTML」两种并列格式 */}
          {isHtmlFile ? (["source", "html"] as ViewMode[]).map(m => (
            <button key={m} onClick={() => setMode(m)}
              style={{ padding: "1px 8px", lineHeight: "18px", border: "none", borderRadius: 3, cursor: "pointer", fontSize: 11,
                background: mode === m ? "var(--nf-bg)" : "transparent", boxShadow: mode === m ? "0 1px 2px var(--nf-overlay)" : "none" }}>
              {m === "html" ? "HTML" : "源码"}
            </button>
          )) : (["source", "split", "live", "preview"] as ViewMode[]).map(m => (
            <button key={m} onClick={() => setMode(m)}
              style={{ padding: "1px 8px", lineHeight: "18px", border: "none", borderRadius: 3, cursor: "pointer", fontSize: 11,
                background: mode === m ? "var(--nf-bg)" : "transparent", boxShadow: mode === m ? "0 1px 2px var(--nf-overlay)" : "none" }}>
              {m === "source" ? "源码" : m === "preview" ? "预览" : m === "live" ? "即输即显" : "分栏"}
            </button>
          ))}
        </div>
      </div>
      )}

      {/* Editor area —— minHeight: 0：列向 flex 子项必须能被压到视口高度，
          否则它的内容（CM6 整篇文档）会把这条链整体撑高，滚轮永远滚不动 */}
      <div style={{ flex: 1, display: "flex", overflow: "hidden", position: "relative", minHeight: 0 }}>
        {/* 宿主 div 常驻：mode 切换只控制显隐，避免卸载导致 CM6 DOM 脱离文档。
            minHeight: 0 同上——它是「编辑区」这一行向 flex 的子项，高度要能被压到
            视口范围内，CM6 才会真的出内部滚动条。 */}
        <div ref={hostRef} style={{
          flex: 1, minWidth: 0, minHeight: 0, overflow: "hidden",
          display: showHtml || effectiveMode === "preview" ? "none" : "block",
        }} />
        {!activeFile && effectiveMode !== "preview" && !showHtml && (
          <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center",
            justifyContent: "center", color: "var(--nf-muted)", background: "var(--nf-bg)" }}>
            <div style={{ textAlign: "center", maxWidth: 360, lineHeight: 1.7 }}>
              <div style={{ fontSize: 40, opacity: 0.25, marginBottom: 6 }}>✦</div>
              <div style={{ fontSize: 15, color: "var(--nf-text)", fontWeight: 500, marginBottom: 10 }}>从一个想法开始</div>
              <div style={{ fontSize: 12.5 }}>
                {compact
                  ? "点左上角文件图标打开笔记，或直接新建"
                  : <>左侧选一篇笔记，或按
                    <span className="nf-shortcut" style={{ margin: "0 3px" }}>{hotkeyLabel("quick-switcher") ?? "Ctrl+O"}</span>
                    快速打开</>}
              </div>
              {!compact && (
                <div style={{ fontSize: 12.5, marginTop: 4 }}>
                  新建笔记
                  <span className="nf-shortcut" style={{ margin: "0 3px" }}>{hotkeyLabel("new-note") ?? "Ctrl+N"}</span>
                  · 命令面板
                  <span className="nf-shortcut" style={{ margin: "0 3px" }}>{hotkeyLabel("command-palette") ?? "Ctrl+P"}</span>
                </div>
              )}
              {(onNewNote || onQuickOpen) && (
                <div style={{ display: "flex", justifyContent: "center", gap: 8, marginTop: 16 }}>
                  {onNewNote && <button className="nf-btn nf-btn-primary" onClick={onNewNote}>＋ 新建笔记</button>}
                  {onQuickOpen && <button className="nf-btn" onClick={onQuickOpen}>快速打开…</button>}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Preview pane */}
        {!isHtmlFile && (effectiveMode === "preview" || effectiveMode === "split") && (
          <div ref={previewRef} style={{
            width: effectiveMode === "split" ? "50%" : "100%",
            borderLeft: effectiveMode === "split" ? "1px solid var(--nf-border)" : "none",
            overflowY: "auto", padding: 16, scrollbarGutter: "stable"
          }} className="markdown-body"
            dangerouslySetInnerHTML={{ __html: previewHtml }} />
        )}

        {/* HTML 显示格式：与源码共用同一区域，不单独占 block */}
        {showHtml && htmlFile && (
          <HtmlViewer filePath={htmlFile} onStatus={onStatus} />
        )}
      </div>

      <style>{`
        .markdown-body a[data-note], .markdown-body a.wikilink {
          color: var(--nf-accent); background: var(--nf-accent-bg); border-radius: 3px; padding: 1px 4px; text-decoration: none; cursor: pointer;
        }
        .markdown-body a[data-note]:hover { background: var(--nf-selected); text-decoration: underline; }
        .cm-editor { height: 100%; overflow: hidden; }
        .cm-editor.cm-focused { outline: none; }
        /* scrollbar-gutter: stable —— 滚动条出现/消失不再引起内容横向跳动 */
        .cm-scroller { overflow: auto !important; scrollbar-gutter: stable; }
      `}</style>
    </div>
  );
});

export default EditorPane;
