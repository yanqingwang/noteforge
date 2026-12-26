import { useReducer, useCallback, useState, useEffect, useMemo, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { layoutReducer, createInitialState } from "./layout/LayoutState";
import StatusBar from "./components/StatusBar";
import FileTree from "./components/FileTree";
import EditorPane from "./components/EditorPane";
import type { ViewMode } from "./components/EditorPane";
import { BasesPane } from "./components/BasesPane";
import { resolveWikilink, splitWikilink } from "./editor/wikilink";
import AboutDialog from "./components/AboutDialog";
import SettingsDialog from "./components/SettingsDialog";
import { obsidianRuntime } from "./plugins/obsidianRuntime";
import PluginSettings from "./components/PluginSettings";
import PluginSettingDialog from "./components/PluginSettingDialog";
import OutlinePanel from "./components/OutlinePanel";
import { pluginManager } from "./plugins/PluginManager";
import QuickSwitcher from "./components/QuickSwitcher";
import CommandPalette from "./components/CommandPalette";
import TagPanel, { type TagInfo } from "./components/TagPanel";
import { pushRecent } from "./utils/recent";
import { uiPrompt } from "./utils/uiDialog";
import DropdownMenu, { type MenuItem } from "./components/DropdownMenu";
import { editorBridge } from "./editor/bridge";
import type { EditorView } from "@codemirror/view";
import { appVersion } from "./version";
import type { OutlineItem } from "./editor/bridge";
import { Icon } from "./components/Icon";
import {
  FolderOpen, FilePlus2, Save, Search, Command, PanelLeft,
  Puzzle, Blocks, Settings, Info, Database, Image as ImageIcon, Pin, X, Folder, List, Hash,
  Sparkles, Plus, MoreHorizontal, ChevronDown, SaveAll,
} from "lucide-react";
import {
  GLOBAL_HOTKEY_IDS, hotkeyLabel, matchHotkey, COMMAND_NAMES, type CommandId,
} from "./commands";
import { useEditorCursor } from "./hooks/useEditorCursor";
import BottomDock, { type BottomDockTabId } from "./components/BottomDock";
import MobileSheet from "./components/MobileSheet";
import Toast from "./components/Toast";
import { DragHandle, ImageViewer } from "./components/AppHelpers";
import { clampWidth, clampHeight, findActivePath } from "./utils/layout";
import { buildMenus } from "./appMenus";
import { defaultViewMode, IS_TOUCH } from "./utils/platform";
import { useLayoutTier } from "./hooks/useLayoutTier";
import { ensureNoteFileName, isValidEntryName, remapVaultPath } from "./utils/vaultPath";

export interface FileEntry { path: string; is_dir: boolean; size: number; modified: number; }



function App() {
  const [state, dispatch] = useReducer(layoutReducer, null, createInitialState);
  // 布局档位随折叠/展开/旋转实时变化（手机 / 折叠屏两栏 / 三折·平板三栏）
  const tier = useLayoutTier();
  const isCompact = tier === "compact";
  // 触屏（鸿蒙手机/折叠/平板）统一用新的单行顶栏；桌面 PC 保留旧菜单栏。
  // 细图标栏只在三栏（expanded）出现；两栏（medium）功能进 ⋯ 面板。
  const newBar = IS_TOUCH;
  const showRail = !IS_TOUCH || tier === "expanded";
  const [vaultPath, setVaultPath] = useState(() => localStorage.getItem('nf-last-vault') || "");
  const [vaultConfig, setVaultConfig] = useState<any | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [contentCache, setContentCache] = useState<Record<string, {content:string;html:string}>>({});
  const [showQuickSwitcher, setShowQuickSwitcher] = useState(false);
  const [showCommandPalette, setShowCommandPalette] = useState(false);
  // 移动端「⋯ 更多」底部动作面板
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  // 手机上默认收起侧栏：内容优先，点图标再拉开；宽屏（折叠/平板）列表常驻
  const [sidebarVisible, setSidebarVisible] = useState(!isCompact);
  // 面板宽度可拖拽并持久化（Zed 式可调面板：拖拽只改宽度，不触发布局重排之外的状态）
  const [sidebarWidth, setSidebarWidth] = useState(() =>
    clampWidth(parseInt(localStorage.getItem("nf-sidebar-w") || "", 10) || 260, 180, 520));
  const [rightDockWidth, setRightDockWidth] = useState(() =>
    clampWidth(parseInt(localStorage.getItem("nf-rightdock-w") || "", 10) || 420, 240, 640));
  // 底部 dock（P2）：搜索 / 大纲 / 标签，高度可拖拽并持久化
  const [bottomDockVisible, setBottomDockVisible] = useState(false);
  const [bottomDockTab, setBottomDockTab] = useState<BottomDockTabId>("search");
  const [bottomDockHeight, setBottomDockHeight] = useState(() =>
    clampHeight(parseInt(localStorage.getItem("nf-bottomdock-h") || "", 10) || 200, 120, 480));
  const [aboutOpen, setAboutOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pluginSettingsOpen, setPluginSettingsOpen] = useState(false);
  // 打开某个插件自己的设置页（插件注册了 PluginSettingTab 时才有内容）
  const [pluginSettingFor, setPluginSettingFor] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    return defaultViewMode(localStorage.getItem('nf-view-mode'));
  });
  // 焦点模式 / 打字机模式（全局开关，持久化）
  const [focusMode, setFocusMode] = useState(() => localStorage.getItem('nf-focus-mode') === '1');
  const [typewriterMode, setTypewriterMode] = useState(() => localStorage.getItem('nf-typewriter-mode') === '1');
  useEffect(() => { localStorage.setItem('nf-focus-mode', focusMode ? '1' : '0'); }, [focusMode]);
  useEffect(() => { localStorage.setItem('nf-typewriter-mode', typewriterMode ? '1' : '0'); }, [typewriterMode]);
  // HTML 只是与源码并列的一种显示格式，独立记忆其选择
  const [htmlMode, setHtmlMode] = useState<ViewMode>(
    () => (localStorage.getItem('nf-html-mode') === 'source' ? 'source' : 'html'));
  const [htmlViewFile, setHtmlViewFile] = useState<string | null>(null);
  // .base 走 Bases 面板（Obsidian 的数据库视图），不走编辑器
  const [basesFile, setBasesFile] = useState<string | null>(null);
  // 插件接管的文件（quadrant-chart 的 .mdx 等）在主编辑区渲染，路径用于标题栏
  const [pluginViewFile, setPluginViewFile] = useState<string | null>(null);
  // 主区插件视图容器常驻挂载，运行时用 getter 取（见 mainContainer）
  const mainPluginHostRef = useRef<HTMLDivElement | null>(null);
  // 右侧栏（Obsidian right sidebar 语义）：插件 dock 视图挂这里，参与 flex 布局
  const [rightDockVisible, setRightDockVisible] = useState(false);
  const rightDockRef = useRef<HTMLDivElement | null>(null);
  // 左侧图标条：Obsidian 插件 addRibbonIcon 的落点
  const ribbonRef = useRef<HTMLDivElement | null>(null);
  // ── M6：大纲 / 主题 / 定时同步 ──
  const [sidebarMode, setSidebarMode] = useState<"files" | "outline" | "tags">("files");
  const [outlineItems, setOutlineItems] = useState<OutlineItem[]>([]);
  // 全库标签索引（标签面板 + 编辑器 #tag 补全共用）
  const [tagIndex, setTagIndex] = useState<TagInfo[]>([]);
  const tagRefreshTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // [[note#标题]] / [[note#^block-id]] 打开后待跳转的锚点
  const [pendingAnchor, setPendingAnchor] = useState<{ path: string; anchor: string; nonce: number } | null>(null);
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    localStorage.getItem("nf-theme") === "dark" ? "dark" : "light");
  // 插件的内置命令（editor:save-file / editor:toggle-source 等）要回调宿主动作。
  // 用 ref 中转：既避开闭包过期，又能让声明留在组件顶部（顶层赋值要求先声明）。
  const saveNoteRef = useRef<(() => void) | null>(null);
  const handleSetViewModeRef = useRef<((m: "source" | "preview" | "live") => void) | null>(null);
  const autoSyncTimer = useRef<ReturnType<typeof setInterval>>(undefined);
  const watchSyncTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // null = 尚未读取同步配置；watch_on_change_enabled 生效后为 true
  const watchSyncOn = useRef<boolean | null>(null);
  const renderTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // 冷启动自动打开最近笔记：整个会话只做一次，手动切 vault 不抢焦点
  const didAutoOpenRef = useRef(false);
  // vaultPath 的同步副本：openVault 里 setVaultPath 之后立刻读 readNote 时，
  // 闭包里的 state 还没更新，读这个 ref 才拿得到新库路径。
  const vaultPathRef = useRef(vaultPath);
  vaultPathRef.current = vaultPath;
  // 冷启动时 openVault 可能早于 readNoteRef 赋值（第 ~500 行），先存下目标笔记，
  // 等 readNoteRef 就绪后再消费。
  const pendingAutoOpenRef = useRef<string | null>(null);

  // 变更即同步（watch）：本地保存后延迟去抖触发一次同步
  const scheduleWatchSync = useCallback(async () => {
    if (watchSyncOn.current === null) {
      try {
        const cfg = await invoke<any>("sync_get_config");
        watchSyncOn.current = !!cfg?.watch_on_change_enabled && !!cfg?.server_url && cfg?.server_url !== "filesystem";
      } catch {
        watchSyncOn.current = false;
      }
    }
    if (!watchSyncOn.current) return;
    if (watchSyncTimer.current) clearTimeout(watchSyncTimer.current);
    watchSyncTimer.current = setTimeout(() => {
      invoke("sync_start", { firstPolicy: null })
        .then((r: any) => dispatch({ type: 'SET_STATUS', text: `☁ 变更同步：${r?.uploaded ?? 0}↑ ${r?.downloaded ?? 0}↓` } as any))
        .catch(() => {});
    }, 5000);
  }, []);

  // 主题：document 属性 + 持久化（CSS 由此切换亮暗）
  useEffect(() => {
    document.documentElement.setAttribute("data-nf-theme", theme);
    localStorage.setItem("nf-theme", theme);
  }, [theme]);

  // 定时自动同步：读取 sync-config 的 auto_sync_minutes，vault 打开后生效
  useEffect(() => {
    if (autoSyncTimer.current) { clearInterval(autoSyncTimer.current); autoSyncTimer.current = undefined; }
    if (!vaultPath) return;
    // 设置面板关闭（重新加载配置）后重新评估 watch 开关
    watchSyncOn.current = null;
    let startupTimer: ReturnType<typeof setTimeout> | undefined;
    let minutes = 0;
    invoke<any>("sync_get_config").then((cfg) => {
      minutes = cfg?.auto_sync_minutes || 0;
      if (minutes > 0) {
        autoSyncTimer.current = setInterval(() => {
          invoke("sync_start", { firstPolicy: null })
            .then((r: any) => dispatch({ type: 'SET_STATUS', text: `☁ ${r?.uploaded ?? 0}↑ ${r?.downloaded ?? 0}↓ 冲突 ${r?.conflicts ?? 0}` } as any))
            .catch((e: any) => dispatch({ type: 'SET_STATUS', text: `☁ 自动同步失败: ${e}` } as any));
        }, minutes * 60 * 1000);
      }
      // 启动时同步：等待配置的延迟秒数后再触发一次
      if (cfg?.sync_on_startup) {
        const delaySec = Math.max(0, Number(cfg.startup_sync_delay_seconds ?? 1));
        startupTimer = setTimeout(() => {
          invoke("sync_start", { firstPolicy: null })
            .then((r: any) => dispatch({ type: 'SET_STATUS', text: `☁ 启动同步：${r?.uploaded ?? 0}↑ ${r?.downloaded ?? 0}↓` } as any))
            .catch(() => {});
        }, delaySec * 1000);
      }
    }).catch(() => {});
    return () => {
      if (autoSyncTimer.current) { clearInterval(autoSyncTimer.current); autoSyncTimer.current = undefined; }
      if (startupTimer) clearTimeout(startupTimer);
    };
  }, [vaultPath, settingsOpen]);

  // 全库标签索引：立即重建（打开 vault / 手动刷新）
  const refreshTags = useCallback(() => {
    invoke<TagInfo[]>("list_tags").then(setTagIndex).catch(() => setTagIndex([]));
  }, []);
  // 保存后标签可能变化：防抖重建，避免每次击键都全库扫描
  const scheduleRefreshTags = useCallback(() => {
    if (tagRefreshTimer.current) clearTimeout(tagRefreshTimer.current);
    tagRefreshTimer.current = setTimeout(() => {
      invoke<TagInfo[]>("list_tags").then(setTagIndex).catch(() => {});
    }, 3000);
  }, []);
  // 锚点跳转完成回调（稳定引用，避免 EditorPane 无谓重渲染）
  const consumeAnchor = useCallback(() => setPendingAnchor(null), []);

  const openVault = useCallback(async (path: string) => {
    try {
      dispatch({ type: 'SET_STATUS', text: '正在打开...' } as any);
      const tree: FileEntry[] = await invoke("open_vault", { path });
      // ref 必须先于 setState 写：下面的自动打开会立刻调用 readNote，
      // 它读的是 ref（state 此时还没重渲染）。
      vaultPathRef.current = path;
      setVaultPath(path); setFiles(tree);
      localStorage.setItem('nf-last-vault', path);
      invoke<any>("get_config").then(setVaultConfig).catch(() => {});
      // Load plugins
      pluginManager.loadPlugins(path);
      // Obsidian 兼容插件：加载 .obsidian/plugins 下已启用的插件
      void obsidianRuntime.init({
        vaultPath: () => path,
        // 插件视图打开的文件不在编辑器里，宿主活动文件会为空 —— 用运行时的兜底值
        activeFile: () => activeFileRef.current ?? obsidianRuntime.activeFileFallback(),
        openFile: async (p: string) => { await readNoteRef.current?.(p); },
        saveFile: () => saveNoteRef.current?.(),
        toggleMode: (m) => handleSetViewModeRef.current?.(m),
        openSettings: () => setSettingsOpen(true),
        openPluginSettings: (id: string) => setPluginSettingFor(id),
        // 插件视图统一挂到运行时自持的右侧停靠面板（noteforge 没有 Obsidian 的右侧栏）
        ensureViewContainer: async (type: string) => obsidianRuntime.containerFor(type),
        // 插件接管的文件（.mdx 象限图等）渲染在主编辑区，与 .html 同一位置；
        // 容器常驻挂载，运行时随时能拿到 ref。
        mainContainer: () => mainPluginHostRef.current,
        // 右侧栏容器：dock 视图挂这里（flex 布局，不覆盖中间区）
        rightDockContainer: () => rightDockRef.current,
        setRightDockVisible: (v: boolean) => setRightDockVisible(v),
        ribbonContainer: () => ribbonRef.current,
      }).catch((e) => console.warn("[plugin] 加载失败", e));
      // 状态栏只显示库名 + 文件数，避免把本机绝对路径常驻在界面上
      const vaultName = path.split("/").filter(Boolean).pop() ?? path;
      dispatch({ type: 'SET_STATUS', text: `已打开「${vaultName}」 · ${tree.filter(f => !f.is_dir).length} 篇` } as any);
      refreshTags();
      // 冷启动自动打开上次笔记（或欢迎笔记）：打开即见内容，不必再点文件树。
      if (!didAutoOpenRef.current) {
        didAutoOpenRef.current = true;
        const recent = (() => {
          try {
            const arr = JSON.parse(localStorage.getItem("nf-recent-files") || "[]");
            return Array.isArray(arr) ? arr.find((p: any) => typeof p === "string" && tree.some(f => f.path === p)) : null;
          } catch { return null; }
        })();
        const first = tree.find(f => !f.is_dir && /\.md$/i.test(f.path) && /欢迎|welcome|README/i.test(f.path))
          ?? tree.find(f => !f.is_dir && /\.md$/i.test(f.path));
        const target = recent || first;
        if (target) {
          const tp = typeof target === "string" ? target : target.path;
          if (readNoteRef.current) {
            void readNoteRef.current(tp);
          } else {
            pendingAutoOpenRef.current = tp;
          }
        }
      }
    } catch (e: any) { dispatch({ type: 'SET_STATUS', text: `打开失败: ${e}` } as any); }
  }, [refreshTags]);

  // Auto-open last vault on startup
  // 默认库：宿主的 setBaseDir 可能在 UI 起来后才落地，null 时短暂重试几次。
  const openDefaultVault = useCallback(async () => {
    for (let i = 0; i < 4; i++) {
      try {
        const p = await invoke<string | null>("get_default_vault");
        if (p) { await openVault(p); return; }
      } catch { /* 宿主未就绪，继续重试 */ }
      await new Promise((r) => setTimeout(r, 250));
    }
  }, [openVault]);

  useEffect(() => {
    if (!initialized) {
      setInitialized(true);
      // 让首帧先画出来：冷启动时 open_vault 要扫整个 vault，首次还可能弹系统
      // 目录授权框；先渲染空状态，用户能看到窗口在响应，而不是一片白。
      const last = localStorage.getItem('nf-last-vault');
      if (last) {
        // 上次的 vault 已被清掉（重装 / 换设备）时不要卡在空状态，回落到默认库
        openVault(last).catch(() => {
          localStorage.removeItem('nf-last-vault');
          void openDefaultVault();
        });
      } else {
        // 首次启动（鸿蒙等无原生目录选择器的环境）：向宿主要默认 vault。
        // 桌面版没有这个命令，返回 null，保持空状态引导用户点「打开」。
        void openDefaultVault();
      }
    }
  }, [initialized, openVault]);

  const readNote = useCallback(async (notePath: string) => {
    // 用 ref 读 vault：openVault 里 setVaultPath 之后立刻调用本函数时，
    // React 还没重渲染，闭包里的 vaultPath 仍是旧值（冷启动为 ""）。
    const vp = vaultPathRef.current;
    if (!vp) { dispatch({ type: 'SET_STATUS', text: '没有打开 Vault' } as any); return; }
    // 手机上打开笔记即收起抽屉，内容优先
    if (isCompact) setSidebarVisible(false);
    // 同笔记锚点跳转：[[#标题]] / [[#^block-id]]（无文件目标）
    {
      const parts0 = splitWikilink(notePath);
      if (!parts0.target && parts0.subpath && activeFileRef.current) {
        setPendingAnchor({ path: activeFileRef.current, anchor: parts0.subpath, nonce: Date.now() });
        return;
      }
    }
    // 统一 wikilink 解析：完整路径 → 路径后缀 → 文件名（忽略大小写）→ 唯一模糊；
    // 别名/锚点不参与匹配，歧义时不再盲跳到某个文件。
    const hasExt = /\.(md|markdown|html?)$/i.test(notePath);
    const hit = hasExt
      ? { path: notePath }
      : resolveWikilink(notePath, files as unknown as { path: string; is_dir?: boolean }[]);
    if (!hit.path) {
      const { target } = splitWikilink(notePath);
      dispatch({
        type: 'SET_STATUS',
        text: hit.ambiguous
          ? `⚠ 链接「${target}」有多个同名文件，请写完整路径`
          : `❌ 未找到链接目标: ${target}`,
      } as any);
      return;
    }
    const resolved = hit.path;
    // 打开非 .base 文件时收起 Bases 面板（两个视图不同时占主区）
    if (!/\.base$/i.test(resolved)) setBasesFile(null);
    // 打开非插件接管文件时收起主区插件视图
    if (!obsidianRuntime.viewTypeForExtension((resolved.lastIndexOf(".") > 0
      ? resolved.slice(resolved.lastIndexOf(".") + 1) : "").toLowerCase())) {
      setPluginViewFile(null);
    }
    if (hit.ambiguous && hit.ambiguous.length > 1) {
      dispatch({ type: 'SET_STATUS', text: `跳转: ${resolved}（同名 ${hit.ambiguous.length} 个，取最浅路径）` } as any);
    } else {
      dispatch({ type: 'SET_STATUS', text: `跳转: ${resolved}` } as any);
    }
    // 插件用 registerExtensions 声明接管的自定义扩展名（如 quadrant-chart 的 .mdx）
    // 要走插件自己的视图，否则只会看到一坨 YAML/二进制。
    const dot = resolved.lastIndexOf(".");
    const ext = dot > 0 ? resolved.slice(dot + 1).toLowerCase() : "";
    if (ext) {
      const viewType = obsidianRuntime.viewTypeForExtension(ext);
      if (viewType) {
        // 主区渲染：与 .html 走 HtmlViewer 同一位置，占主编辑区而非右侧停靠面板
        setBasesFile(null);
        setHtmlViewFile(null);
        setPluginViewFile(resolved);
        dispatch({ type: 'SET_STATUS', text: `打开: ${resolved}（${viewType} 视图）` } as any);
        // 等主区容器这一帧挂载出来再挂视图
        await new Promise<void>((r) => requestAnimationFrame(() => r()));
        await obsidianRuntime.openView(viewType, { file: resolved }, "main");
        obsidianRuntime.notifyFileOpen(resolved);
        return;
      }
    }
    // .base 是 Bases 数据库视图：走自己的面板，编辑器渲染不了它的语义
    if (/\.base$/i.test(resolved)) {
      setBasesFile(resolved);
      setHtmlViewFile(null);
      obsidianRuntime.notifyFileOpen(resolved);
      dispatch({ type: 'SET_STATUS', text: `打开: ${resolved}（Bases 视图）` } as any);
      return;
    }
    // .html 作为普通文件走编辑器（源码/HTML 两种并列格式在 EditorPane 内切换）
    // 其他附件（图片、PDF）仍走独立查看面板
    if (!resolved.endsWith(".md") && !/\.html?$/i.test(resolved)) {
      setHtmlViewFile(resolved);
      obsidianRuntime.notifyFileOpen(resolved);
      return;
    }
    // Skip if already loaded
    if (contentCache[resolved]) {
      const c = contentCache[resolved];
      dispatch({ type: 'OPEN_FILE', path: resolved, content: c.content, html: c.html } as any);
      obsidianRuntime.notifyFileOpen(resolved);
      pushRecent("nf-recent-files", resolved);
      const sub = splitWikilink(notePath).subpath;
      if (sub) setPendingAnchor({ path: resolved, anchor: sub, nonce: Date.now() });
      return;
    }
    try {
      dispatch({ type: 'SET_STATUS', text: `加载: ${resolved}` } as any);
      const note = await invoke("read_note", { notePath: resolved }) as any;
      setContentCache(c => ({ ...c, [resolved]: { content: note.content, html: note.html } }));
      dispatch({ type: 'OPEN_FILE', path: resolved, content: note.content, html: note.html } as any);
      obsidianRuntime.notifyFileOpen(resolved);
      pushRecent("nf-recent-files", resolved);
      const sub = splitWikilink(notePath).subpath;
      if (sub) setPendingAnchor({ path: resolved, anchor: sub, nonce: Date.now() });
    } catch (e: any) { dispatch({ type: 'SET_STATUS', text: `读取失败: ${e}` } as any); }
  }, [vaultPath, contentCache, files, isCompact]);

  // 折叠屏合上/展开、旋转时同步列表显隐：宽屏让列表常驻，窄屏收回成抽屉。
  // 只在档位真正变化时动，不覆盖用户手动开关。
  const prevTierRef = useRef(tier);
  useEffect(() => {
    if (prevTierRef.current === tier) return;
    prevTierRef.current = tier;
    setSidebarVisible(!isCompact);
    // 分栏在手机上没法用：切到窄屏时若正处分栏，退回即输即显
    if (isCompact && viewMode === "split") { setViewMode("live"); localStorage.setItem('nf-view-mode', 'live'); }
  }, [tier, isCompact, viewMode]);

  const handleBrowse = useCallback(async () => {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({ directory: true, multiple: false });
      if (selected) openVault(selected as string);
    } catch {
      // 鸿蒙等无原生目录选择器的环境：回落到宿主提供的默认 vault
      try {
        const p = await invoke<string | null>("get_default_vault");
        if (p) openVault(p);
      } catch { /* 桌面版没有这个命令，保持当前 vault */ }
    }
  }, [openVault]);

  const activeFile = findActivePath(state.main);
  const cursorInfo = useEditorCursor(activeFile);
  // HTML 是与源码并列的显示格式，不占独立 block
  const htmlActive = !!activeFile && /\.html?$/i.test(activeFile);
  const paneMode: ViewMode = htmlActive ? htmlMode : viewMode;
  const handleSetMode = (m: ViewMode) => {
    if (htmlActive) {
      const next = m === "html" ? "html" : "source";
      setHtmlMode(next);
      localStorage.setItem('nf-html-mode', next);
    } else {
      setViewMode(m);
      localStorage.setItem('nf-view-mode', m);
    }
  };
  handleSetViewModeRef.current = (m) => handleSetMode(m);
  const cache = activeFile ? contentCache[activeFile] : null;

  // ── 外部文件变更：本地磁盘改动后自动刷新显示内容 ──────────────────
  // 只在「编辑器无未保存修改」时覆盖，避免冲掉用户正在输入的内容。
  const lastStampRef = useRef<Record<string, string>>({});
  const treeSigRef = useRef("");
  useEffect(() => {
    if (!vaultPath) return;
    let stopped = false;

    const pollNote = async () => {
      if (stopped) return;
      const file = activeFile;
      if (!file) return;
      try {
        const stamp = await invoke<{ mtime_ms: number; size: number }>("stat_note", { notePath: file });
        const key = `${stamp.mtime_ms}:${stamp.size}`;
        const last = lastStampRef.current[file];
        lastStampRef.current[file] = key;
        if (!last || last === key) return;
        // 磁盘已变：先看编辑器有没有未保存修改
        if (editorBridge.isDirty?.()) {
          dispatch({ type: 'SET_STATUS', text: `⚠ ${file} 已在磁盘更新（当前有未保存修改，保存后生效）` } as any);
          return;
        }
        const note = await invoke<any>("read_note", { notePath: file });
        if (stopped) return;
        setContentCache(c => ({ ...c, [file]: { content: note.content, html: note.html } }));
        dispatch({ type: 'OPEN_FILE', path: file, content: note.content, html: note.html } as any);
        dispatch({ type: 'SET_STATUS', text: `🔄 已从磁盘刷新: ${file}` } as any);
      } catch {
        /* 文件可能被删除或暂时不可读，忽略 */
      }
    };

    const pollTree = async () => {
      if (stopped) return;
      try {
        const tree = await invoke<FileEntry[]>("get_file_tree", {});
        if (stopped) return;
        const sig = tree.map(f => f.path).join("\u0001");
        if (sig === treeSigRef.current) return;
        treeSigRef.current = sig;
        setFiles(tree);
      } catch { /* ignore */ }
    };

    const noteTimer = setInterval(pollNote, 3000);
    const treeTimer = setInterval(pollTree, 15000);
    void pollTree();
    return () => {
      stopped = true;
      clearInterval(noteTimer);
      clearInterval(treeTimer);
    };
  }, [vaultPath, activeFile]);

  const noteCount = files.filter(f => !f.is_dir).length;

  // ── Menu actions (stable references) ──────────────────────────────
  const newNote = useCallback(async () => {
    if (!vaultPath) { dispatch({ type: 'SET_STATUS', text: '请先打开 Vault' } as any); return; }
    const name = await uiPrompt({
      title: '新建笔记',
      value: 'new-note.md',
      placeholder: '文件名，例如 新笔记.md',
    });
    if (!name) return;
    if (!isValidEntryName(name)) {
      dispatch({ type: 'SET_STATUS', text: '⚠ 名称不能为空且不能含路径分隔符' } as any);
      return;
    }
    const fileName = ensureNoteFileName(name);
    try {
      await invoke("create_note", { notePath: fileName });
      const tree: any[] = await invoke("get_file_tree", {});
      setFiles(tree as FileEntry[]);
      dispatch({ type: 'SET_STATUS', text: `已创建: ${fileName}` } as any);
      void readNoteRef.current?.(fileName);
    } catch(e: any) { dispatch({ type: 'SET_STATUS', text: `创建失败: ${e}` } as any); }
  }, [vaultPath]);

  const saveNote = useCallback(async () => {
    if (!vaultPath || !activeFile) { dispatch({ type: 'SET_STATUS', text: '没有需要保存的文件' } as any); return; }
    // 优先走编辑器自身保存（最新文档 + 原子写 + 脏标记），避免缓存滞后丢字
    if (editorBridge.requestSave && editorBridge.activeFile === activeFile) {
      editorBridge.requestSave();
      void scheduleWatchSync();
      return;
    }
    try {
      await invoke("write_note", { notePath: activeFile, content: cache?.content ?? editorBridge.latestDoc ?? "" });
      dispatch({ type: 'SET_STATUS', text: `已保存: ${activeFile}` } as any);
      void scheduleWatchSync();
      scheduleRefreshTags();
    } catch(e: any) { dispatch({ type: 'SET_STATUS', text: `保存失败: ${e}` } as any); }
  }, [vaultPath, activeFile, cache, scheduleWatchSync, scheduleRefreshTags]);
  // 插件运行时的 saveFile 走这个 ref；必须在 return 之前赋值（原赋值在 return 之后，永不可达）。
  saveNoteRef.current = () => { void saveNote(); };

  // ── 全局快捷键：单一真源 commands.ts（菜单标注、命令面板、keydown 同源） ──
  // （编辑器已处理的按键让其自行 preventDefault）
  const newNoteRef = useRef(newNote);
  // 插件运行时需要在 openVault 时就拿到「打开文件」能力，而 readNote 定义在其后 —— 用 ref 中转
  const readNoteRef = useRef<((p: string) => Promise<void>) | null>(null);
  const activeFileRef = useRef<string | null>(null);
  activeFileRef.current = activeFile;
  newNoteRef.current = newNote;
  // 必须在这里赋值：只在「打开 Vault」对话框路径里赋值，会让自动恢复的 vault
  // 一直没有打开文件的能力（插件 openFile / 跳转静默失效）
  readNoteRef.current = readNote;
  // 冷启动时 openVault 抢在 ref 赋值之前跑完的情况：这里补开待打开的笔记
  if (pendingAutoOpenRef.current) {
    const tp = pendingAutoOpenRef.current;
    pendingAutoOpenRef.current = null;
    // 推下一帧再打开：避免在 render 体里调用 setState 触发的副作用
    setTimeout(() => void readNote(tp), 0);
  }
  // 动作表放在 ref 里，keydown 只注册一次，不受闭包过期影响
  const hotkeyActionRef = useRef<Partial<Record<CommandId, () => void>>>({});
  hotkeyActionRef.current = {
    'quick-switcher': () => setShowQuickSwitcher(true),
    'command-palette': () => setShowCommandPalette(true),
    'save': () => editorBridge.requestSave?.(),
    'new-note': () => newNoteRef.current(),
    'toggle-focus-mode': () => setFocusMode(v => !v),
    'toggle-typewriter-mode': () => setTypewriterMode(v => !v),
    'toggle-bottom-dock': () => setBottomDockVisible(v => !v),
    'settings': () => setSettingsOpen(true),
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      for (const id of GLOBAL_HOTKEY_IDS) {
        if (matchHotkey(e, id)) {
          const fn = hotkeyActionRef.current[id];
          if (fn) { e.preventDefault(); fn(); return; }
        }
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  const reopenVault = useCallback(async () => {
    if (!vaultPath) return;
    try {
      dispatch({ type: 'SET_STATUS', text: '重新加载...' } as any);
      const tree: FileEntry[] = await invoke("get_file_tree", {});
      treeSigRef.current = tree.map(f => f.path).join("\u0001");
      setFiles(tree);
      // 设置保存后会触发本刷新：一并重取 vault 配置，让图片插入/渲染设置热生效
      invoke<any>("get_config").then(setVaultConfig).catch(() => {});
      dispatch({ type: 'SET_STATUS', text: `已刷新: ${vaultPath}` } as any);
    } catch (e: any) { dispatch({ type: 'SET_STATUS', text: `刷新失败: ${e}` } as any); }
  }, [vaultPath]);

  const vaultStats = useCallback(async () => {
    try { const s: any = await invoke("vault_stats", {}); dispatch({ type: 'SET_STATUS', text: s } as any); } catch(e: any) { dispatch({ type: 'SET_STATUS', text: `失败: ${e}` } as any); }
  }, []);

  // 文件树增删改后的静默刷新（不动状态栏，不打扰）
  const refreshTree = useCallback(async () => {
    if (!vaultPath) return;
    try {
      const tree: FileEntry[] = await invoke("get_file_tree", {});
      treeSigRef.current = tree.map(f => f.path).join("\u0001");
      setFiles(tree);
    } catch { /* 下一次轮询会补上 */ }
  }, [vaultPath]);

  // 文件/文件夹改名或移动后，标签页、缓存和各类“当前文件”状态一起换到新路径。
  // 否则旧标签下一次自动保存会把旧目录重新写出来（中文路径同样会触发）。
  const handlePathRenamed = useCallback((from: string, to: string, isDir: boolean) => {
    const activeOld = activeFileRef.current;
    const activeNew = activeOld ? remapVaultPath(activeOld, from, to, isDir) : "";
    const activeAffected = !!activeOld && activeNew !== activeOld;
    const liveDoc = activeAffected && editorBridge.activeFile === activeOld
      ? editorBridge.latestDoc
      : null;

    if (activeAffected && renderTimer.current) {
      clearTimeout(renderTimer.current);
      renderTimer.current = undefined;
    }

    dispatch({ type: "RENAME_PATH", from, to, isDir });
    setContentCache((prev) => {
      let changed = false;
      const next: typeof prev = {};
      for (const [key, value] of Object.entries(prev)) {
        const mapped = remapVaultPath(key, from, to, isDir);
        if (mapped !== key) changed = true;
        next[mapped] = value;
      }
      if (liveDoc !== null) {
        next[activeNew] = { content: liveDoc, html: next[activeNew]?.html ?? "" };
        changed = true;
      }
      return changed ? next : prev;
    });
    setHtmlViewFile((p) => (p ? remapVaultPath(p, from, to, isDir) : p));
    setBasesFile((p) => (p ? remapVaultPath(p, from, to, isDir) : p));
    setPluginViewFile((p) => (p ? remapVaultPath(p, from, to, isDir) : p));
    setPendingAnchor((a) => (a
      ? { ...a, path: remapVaultPath(a.path, from, to, isDir) }
      : a));

    if (liveDoc !== null) {
      invoke<string>("render_markdown", { content: liveDoc })
        .then((html) => {
          setContentCache((c) => {
            const cur = c[activeNew];
            return cur?.content === liveDoc
              ? { ...c, [activeNew]: { content: liveDoc, html } }
              : c;
          });
        })
        .catch(() => { /* 下次编辑会再次触发渲染 */ });
    }
  }, []);

  const menus = buildMenus({
    theme,
    focusMode,
    typewriterMode,
    bottomDockVisible,
    browse: () => handleBrowse(),
    newNote,
    saveNote,
    vaultStats,
    copySelection: () => {
      const view = editorBridge.view as EditorView | null;
      if (!view) return;
      const { from, to } = view.state.selection.main;
      if (from === to) return;
      const text = view.state.sliceDoc(from, to);
      try { void navigator.clipboard?.writeText(text); } catch { /* 剪贴板不可用 */ }
    },
    generateTestVault: () => {
      if (!vaultPath) { dispatch({ type: 'SET_STATUS', text: '请先打开 Vault' } as any); return; }
      (async () => {
        const profile = await uiPrompt({
          title: '生成测试库',
          message: '可选：smoke / stress / crosslink / topo-complex',
          value: 'smoke',
        });
        if (!profile) return;
        try {
          const seed = Date.now();
          const out = await uiPrompt({ title: '输出路径', value: `${vaultPath}_test` });
          if (out) {
            const result: any = await invoke("generate_vault", { profile, seed, out });
            dispatch({ type: 'SET_STATUS', text: result } as any);
          }
        } catch(e: any) { dispatch({ type: 'SET_STATUS', text: `生成失败: ${e}` } as any); }
      })();
    },
    setMode: handleSetMode,
    toggleSidebar: () => setSidebarVisible(s => !s),
    showSidebar: (m) => { setSidebarVisible(true); setSidebarMode(m); },
    toggleTheme: () => setTheme(t => t === "dark" ? "light" : "dark"),
    toggleFocusMode: () => setFocusMode(v => !v),
    toggleTypewriterMode: () => setTypewriterMode(v => !v),
    toggleBottomDock: () => setBottomDockVisible(v => !v),
    openQuickSwitcher: () => setShowQuickSwitcher(true),
    openCommandPalette: () => setShowCommandPalette(true),
    openSettings: () => setSettingsOpen(true),
    openAbout: () => setAboutOpen(true),
    quit: () => { getCurrentWindow().close(); },
  });
  const { file: fileMenu, edit: editMenu, view: viewMenu, tools: toolsMenu, help: helpMenu, quickActions } = menus;

  // 插件是异步加载的：订阅运行时，否则命令面板的 useMemo 拿不到后注册的插件命令
  const [pluginTick, setPluginTick] = useState(0);
  useEffect(() => obsidianRuntime.subscribe(() => setPluginTick((n) => n + 1)), []);
  // 插件接管的扩展名（如 quadrant-chart 的 .mdx）—— 文件树与快速切换器要放它们进来，
  // 否则这些文件在 UI 里根本不存在。依赖 pluginTick：插件启停/安装后自动重算。
  const pluginExts = useMemo(
    // base 是宿主自带的视图类型，也要放进文件树/切换器，否则 .base 文件在 UI 里不存在
    () => [...new Set(["base", ...obsidianRuntime.registeredExtensions()])],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pluginTick],
  );
  // AI 助手（vault-agent）是否就绪：工具栏与命令面板据此显示入口
  const aiReady = useMemo(
    () => obsidianRuntime.list().some((p) => p.id === "vault-agent" && p.loaded),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pluginTick],
  );
  // 插件错误常驻状态栏：错误只在瞬时状态提示里一闪而过，用户很难注意到
  const pluginErrors = useMemo(
    () => obsidianRuntime.list().filter((p) => p.enabled && p.error).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pluginTick],
  );
  // 带当前笔记/选区上下文问 AI：预填输入框而不自动发送，用户可先补一句再回车
  const askAiContext = useCallback(() => {
    let selected = "";
    const view = editorBridge.view as { state?: { selection?: { main?: { from: number; to: number } }; doc?: { sliceString?: (a: number, b: number) => string } } } | null;
    const sel = view?.state?.selection?.main;
    if (sel && sel.to > sel.from && sel.to - sel.from <= 4000) {
      selected = view?.state?.doc?.sliceString?.(sel.from, sel.to) ?? "";
    }
    const prompt = selected.trim()
      ? `请分析下面这段内容（来自当前笔记 [[${activeFileRef.current ?? ""}]]）：\n\n> ${selected.trim().replace(/\n/g, "\n> ")}\n\n`
      : activeFileRef.current
        ? `请帮我梳理当前笔记 [[${activeFileRef.current}]] 的要点：\n`
        : "";
    void obsidianRuntime.askAi(prompt);
  }, []);

  const commands = useMemo(() => {
    const base: { id: string; name: string; shortcut?: string; action: () => void }[] = [
      { id: 'open-vault', name: COMMAND_NAMES['open-vault'], action: () => handleBrowse() },
      ...(obsidianRuntime.list().some((p) => p.id === "vault-agent" && p.loaded)
        ? [
            { id: 'open-ai-agent', name: '问 AI 助手（内置）', action: () => obsidianRuntime.commands().find((c) => c.id === "vault-agent:open-agent")?.run() },
            { id: 'ask-ai-context', name: '就当前笔记 / 选中内容问 AI', action: askAiContext },
          ]
        : []),
      { id: 'quick-switcher', name: COMMAND_NAMES['quick-switcher'], shortcut: hotkeyLabel('quick-switcher'), action: () => setShowQuickSwitcher(true) },
      { id: 'command-palette', name: COMMAND_NAMES['command-palette'], shortcut: hotkeyLabel('command-palette'), action: () => setShowCommandPalette(true) },
      { id: 'toggle-sidebar', name: COMMAND_NAMES['toggle-sidebar'], action: () => setSidebarVisible(s => !s) },
      { id: 'vault-stats', name: COMMAND_NAMES['vault-stats'], action: vaultStats },
      { id: 'new-note', name: COMMAND_NAMES['new-note'], shortcut: hotkeyLabel('new-note'), action: newNote },
      { id: 'save', name: COMMAND_NAMES['save'], shortcut: hotkeyLabel('save'), action: () => void saveNote() },
      { id: 'toggle-focus-mode', name: `${focusMode ? "关闭" : "开启"}焦点模式`, shortcut: hotkeyLabel('toggle-focus-mode'), action: () => setFocusMode(v => !v) },
      { id: 'toggle-typewriter-mode', name: `${typewriterMode ? "关闭" : "开启"}打字机模式`, shortcut: hotkeyLabel('toggle-typewriter-mode'), action: () => setTypewriterMode(v => !v) },
      { id: 'toggle-theme', name: COMMAND_NAMES['toggle-theme'], action: () => setTheme(t => t === "dark" ? "light" : "dark") },
      { id: 'toggle-bottom-dock', name: COMMAND_NAMES['toggle-bottom-dock'], shortcut: hotkeyLabel('toggle-bottom-dock'), action: () => setBottomDockVisible(v => !v) },
      { id: 'bottom-search', name: COMMAND_NAMES['bottom-search'], action: () => { setBottomDockTab('search'); setBottomDockVisible(true); } },
      { id: 'bottom-outline', name: COMMAND_NAMES['bottom-outline'], action: () => { setBottomDockTab('outline'); setBottomDockVisible(true); } },
      { id: 'bottom-tags', name: COMMAND_NAMES['bottom-tags'], action: () => { setBottomDockTab('tags'); setBottomDockVisible(true); } },
      { id: 'reopen-vault', name: COMMAND_NAMES['reopen-vault'], action: () => void reopenVault() },
      { id: 'plugin-manager', name: COMMAND_NAMES['plugin-manager'], action: () => setPluginSettingsOpen(true) },
      { id: 'settings', name: COMMAND_NAMES['settings'], shortcut: hotkeyLabel('settings'), action: () => setSettingsOpen(true) },
    ];
    // Plugin commands
    for (const pc of pluginManager.getCommands()) {
      base.push({ id: `plugin-${pc.id}`, name: pc.name, action: pc.callback });
    }
    // Obsidian 兼容插件命令
    for (const oc of obsidianRuntime.commands()) {
      base.push({ id: `obsidian-plugin-${oc.id}`, name: oc.name, action: oc.run });
    }
    return base;
    // pluginTick 是失效触发器：插件注册/注销后要让 memo 重算，不是被读取的值
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handleBrowse, vaultStats, newNote, saveNote, reopenVault, pluginTick, focusMode, typewriterMode]);

  // 「工具」菜单里的插件区：只保留管理入口。
  // 命令走命令面板（Ctrl+P）；插件视图并入「插件管理 / 市场」对话框的已安装列表，
  // 不再在菜单里铺长列表（命令+视图铺开既丑又难找）。
  const pluginToolsMenu: MenuItem[] = useMemo(() => {
    return [
      { divider: true },
      { label: "插件管理 / 市场…", action: () => setPluginSettingsOpen(true) },
      { label: "重新加载插件", action: () => void obsidianRuntime.reload() },
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="nf-app">
      {/* ── 工具栏（菜单 + 快捷按钮合并一行；macOS 左侧让出红绿灯） ── */}
      {newBar ? (
        <div className={isCompact ? "nf-toolbar" : "nf-toolbar nf-wide"}>
          <button className="nf-ib" onClick={() => { setSidebarVisible(v => !v); setSidebarMode("files"); }}
            title="文件">{isCompact ? <Icon as={Folder} size={21} /> : <Icon as={PanelLeft} size={21} />}</button>
          <button className="nf-title" onClick={() => setShowQuickSwitcher(true)} title="快速切换">
            <span>{activeFile || "未打开笔记"}</span>
            <Icon as={ChevronDown} size={14} />
          </button>
          <div className="nf-spacer" />
          <div className="nf-pill">
            <select value={viewMode} onChange={e => handleSetMode(e.target.value as ViewMode)} title="视图模式">
              <option value="live">即输即显</option>
              <option value="source">源码</option>
              <option value="preview">预览</option>
              {!isCompact && <option value="split">分栏</option>}
            </select>
            <Icon as={ChevronDown} size={13} />
          </div>
          <button className="nf-ib" onClick={() => void newNote()} title="新建笔记"><Icon as={Plus} size={21} /></button>
          <button className="nf-ib" onClick={() => setMobileSheetOpen(true)} title="更多">
            <Icon as={MoreHorizontal} size={21} />
          </button>
        </div>
      ) : (
      <div className="nf-toolbar">
        <span className="nf-brand">NoteForge</span>
        {/* 窄屏专用的文件抽屉入口：桌面端由 CSS 隐藏 */}
        <button className="nf-btn nf-compact-only" onClick={() => { setSidebarVisible(v => !v); setSidebarMode("files"); }}
          title="文件"><Icon as={Folder} /></button>
        <DropdownMenu label="文件" items={fileMenu} />
        <DropdownMenu label="编辑" items={editMenu} />
        <DropdownMenu label="视图" items={viewMenu} />
        <DropdownMenu label="工具" items={[...toolsMenu, ...pluginToolsMenu]} />
        <DropdownMenu label="帮助" items={helpMenu} />
        <div className="nf-divider-v" />
        <button className="nf-btn" onClick={() => handleBrowse()} title="打开 Vault"><Icon as={FolderOpen} /></button>
        <button className="nf-btn" onClick={newNote} title="新建笔记"><Icon as={FilePlus2} /></button>
        <button className="nf-btn" onClick={saveNote} title="保存 (Ctrl+S)"><Icon as={Save} /></button>
        <div className="nf-divider-v" />
        <button className="nf-btn" onClick={() => setShowQuickSwitcher(true)} title="快速切换 (Ctrl+O)"><Icon as={Search} /></button>
        <button className="nf-btn" onClick={() => setShowCommandPalette(true)} title="命令面板 (Ctrl+P)"><Icon as={Command} /></button>
        {/* AI 助手：vault-agent 内置插件的一等入口（随应用分发，未安装则不显示） */}
        {aiReady && (
          <button className="nf-btn nf-btn-ai" onClick={() => obsidianRuntime.commands().find((c) => c.id === "vault-agent:open-agent")?.run()}
            title="AI 助手（内置）"><Icon as={Sparkles} /></button>
        )}
        <div className="nf-divider-v" />
        <button className="nf-btn" onClick={() => setSidebarVisible(s => !s)} title="切换侧栏"><Icon as={PanelLeft} /></button>
        <DropdownMenu label="..." items={aiReady
          ? [{ label: "就当前笔记 / 选中内容问 AI", action: askAiContext }, { divider: true }, ...quickActions]
          : quickActions} />
        <div className="nf-spacer" />
        {vaultPath && <span className="nf-muted" style={{ fontSize: 12, marginRight: 8 }}>{noteCount} 篇笔记</span>}
        {activeFile && <span className="nf-muted" style={{ fontSize: 12 }}>{activeFile}</span>}
        <span className="nf-muted" style={{ fontSize: 11, cursor: "pointer", display: "inline-flex", marginLeft: 6 }}
          onClick={() => { void appVersion().then(v => dispatch({ type: 'SET_STATUS', text: `NoteForge v${v}` } as any)); }}><Icon as={Info} size={13} /></span>
      </div>
      )}

      {/* ── 主区域 ── */}
      <div style={{ display: "flex", flex: 1, overflow: "hidden" }}>
        {/* 最左侧图标栏：关键操作的快捷方式（鼠标悬停显示文字） */}
        {showRail && (
        <div className="nf-rail">
          <button className="nf-rail-btn" title="文件 / 大纲（切换侧栏）"
            onClick={() => { setSidebarVisible(v => !v); setSidebarMode("files"); }}><Icon as={PanelLeft} size={17} /></button>
          <button className="nf-rail-btn" title="快速切换 (Ctrl+O)" onClick={() => setShowQuickSwitcher(true)}><Icon as={Search} size={17} /></button>
          <button className="nf-rail-btn" title="命令面板 (Ctrl+P)" onClick={() => setShowCommandPalette(true)}><Icon as={Command} size={17} /></button>
          <div title="插件工具（命令 / 视图）">
            <DropdownMenu label={<Icon as={Puzzle} size={17} />} items={[...toolsMenu, ...pluginToolsMenu]} />
          </div>
          <div ref={ribbonRef} className="nf-plugin-ribbon" />
          <div className="nf-spacer" />
          <button className="nf-rail-btn" title="插件管理 / 市场…" onClick={() => setPluginSettingsOpen(true)}><Icon as={Blocks} size={17} /></button>
          <button className="nf-rail-btn" title="设置" onClick={() => setSettingsOpen(true)}><Icon as={Settings} size={17} /></button>
        </div>
        )}
        {sidebarVisible && files.length > 0 && (
          <>
          {/* 窄屏侧栏是覆盖式抽屉：加一层遮罩，点空白处收起（桌面上 CSS 隐藏） */}
          {isCompact && <div className="nf-sidebar-scrim" onClick={() => setSidebarVisible(false)} />}
          <div className="nf-sidebar" style={{ width: sidebarWidth, minWidth: 180, flexShrink: 0, overflow: "hidden" }}>
            {isCompact && (
              <div className="nf-drawer-head">
                <span>我的笔记</span>
                <button className="nf-ib" onClick={() => setSidebarVisible(false)} title="关闭">
                  <Icon as={X} size={20} />
                </button>
              </div>
            )}
            <div className="nf-sidebar-tabs">
              <button className="nf-sidebar-tab" data-active={sidebarMode === "files"} onClick={() => setSidebarMode("files")}>
                <Icon as={Folder} size={14} /> 文件
              </button>
              <button className="nf-sidebar-tab" data-active={sidebarMode === "outline"} onClick={() => setSidebarMode("outline")}>
                <Icon as={List} size={14} /> 大纲
              </button>
              <button className="nf-sidebar-tab" data-active={sidebarMode === "tags"} onClick={() => setSidebarMode("tags")}>
                <Icon as={Hash} size={14} /> 标签
              </button>
              <button className="nf-sidebar-tab nf-sidebar-close" onClick={() => setSidebarVisible(false)} title="收起侧栏">
                <Icon as={X} size={14} />
              </button>
            </div>
            {sidebarMode === "files"
              ? <FileTree key={vaultPath} files={files} activeFile={activeFile || ""} onSelect={readNote} vaultPath={vaultPath} extraExts={pluginExts}
                  focusFiles={isCompact}
                  onPathRenamed={handlePathRenamed}
                  onFsChange={() => void refreshTree()} onStatus={(msg) => dispatch({ type: 'SET_STATUS', text: msg } as any)} />
              : sidebarMode === "outline"
              ? <OutlinePanel items={outlineItems} dark={theme === "dark"} />
              : <TagPanel tags={tagIndex} dark={theme === "dark"} activeFile={activeFile || ""}
                  onSelect={readNote} onRefresh={refreshTags} />}
            {isCompact && sidebarMode === "files" && (
              <button className="nf-fab" onClick={() => void newNote()} title="新建笔记">
                <Icon as={Plus} size={26} />
              </button>
            )}
          </div>
          <DragHandle side="left"
            onResize={(dx) => setSidebarWidth(w => clampWidth(w + dx, 180, 520))}
            onEnd={() => { setSidebarWidth(w => { localStorage.setItem("nf-sidebar-w", String(w)); return w; }); }} />
          </>
        )}
        {/* 中间主区：flex:1 表示左右侧栏显隐时自动伸缩，所有内容视图（编辑器/Bases/主区插件）都在这里 */}
        <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", minWidth: 0, minHeight: 0 }}>
          {basesFile && (
            <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", minHeight: 0 }}>
              <div className="nf-pane-title">
                <span style={{ display: "inline-flex" }}><Icon as={Database} size={13} /></span>
                <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{basesFile}</span>
                <button className="nf-pane-close" onClick={() => setBasesFile(null)} title="关闭"><Icon as={X} size={13} /></button>
              </div>
              <BasesPane basePath={basesFile} onNavigate={readNote}
                onStatus={(m) => dispatch({ type: 'SET_STATUS', text: m } as any)} />
            </div>
          )}
          {pluginViewFile && (
            <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", minHeight: 0 }}>
              <div className="nf-pane-title">
                <span style={{ display: "inline-flex" }}><Icon as={Puzzle} size={13} /></span>
                <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{pluginViewFile}</span>
                <button className="nf-pane-close" onClick={() => setPluginViewFile(null)} title="关闭"><Icon as={X} size={13} /></button>
              </div>
              {/* 常驻挂载：运行时按需往这里塞视图 DOM，所以空的时候也要渲染这个 div
                  contain:paint + transform:translateZ(0) 强制为 position:fixed 的子元素建立
                  containing block —— 这是真正能把 fixed 元素限制在容器内的方法
                  （position:relative 对 fixed 无效）。防止插件里的 zoom bar、tooltip、
                  弹层等 fixed 元素溢出到侧栏/工具栏区域，表现为「打开文件就全屏」。 */}
              <div ref={mainPluginHostRef} style={{
                flex: 1, overflow: "auto", minHeight: 0, position: "relative",
                contain: "paint", transform: "translateZ(0)", isolation: "isolate",
              }} />
            </div>
          )}
          {!basesFile && !pluginViewFile && (
          <EditorPane content={cache?.content || ""} previewHtml={cache?.html || ""}
            activeFile={activeFile || ""} files={files} onNavigate={readNote}
            theme={theme}
            onOutline={setOutlineItems}
            htmlFile={htmlActive ? activeFile : null}
            vaultConfig={vaultConfig} vaultPath={vaultPath}
            mode={paneMode} onSetMode={handleSetMode}
            tags={tagIndex}
            focusMode={focusMode}
            typewriterMode={typewriterMode}
            pendingAnchor={pendingAnchor}
            onAnchorConsumed={consumeAnchor}
            onNewNote={newNote}
            onQuickOpen={() => setShowQuickSwitcher(true)}
            onStatus={(msg) => {
              dispatch({ type: 'SET_STATUS', text: msg } as any);
              // 编辑器自动保存/桥接保存成功后，防抖重建标签索引
              if (msg.includes("已保存")) scheduleRefreshTags();
            }}
            onContentChange={(newContent) => {
              if (!activeFile) return;
              // 防抖 250ms：降低 render_markdown 乱序回写压力（编辑器侧另有 echo 守卫兜底）
              if (renderTimer.current) clearTimeout(renderTimer.current);
              renderTimer.current = setTimeout(() => {
                const file = activeFile;
                invoke<string>("render_markdown", { content: newContent })
                  .then((html: string) => {
                    setContentCache(c => ({ ...c, [file]: { content: newContent, html } }));
                  })
                  .catch(() => {
                    setContentCache(c => ({ ...c, [file]: { content: newContent, html: "" } }));
                  });
              }, 250);
            }} />
          )}
          {htmlViewFile && !pluginViewFile && (
            <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
              <div className="nf-pane-title">
                <span style={{ display: "inline-flex" }}><Icon as={ImageIcon} size={13} /></span>
                <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{htmlViewFile}</span>
                <button className="nf-pane-close" onClick={() => setHtmlViewFile(null)} title="关闭"><Icon as={X} size={13} /></button>
              </div>
              <ImageViewer filePath={htmlViewFile} />
            </div>
          )}
        </div>

        {/* 右侧栏（Obsidian right sidebar 语义）：插件 dock 视图挂这里，参与 flex 布局不覆盖内容 */}
        {rightDockVisible && (
          <DragHandle side="right"
            onResize={(dx) => setRightDockWidth(w => clampWidth(w - dx, 240, 640))}
            onEnd={() => { setRightDockWidth(w => { localStorage.setItem("nf-rightdock-w", String(w)); return w; }); }} />
        )}
        {rightDockVisible && (
          <div ref={rightDockRef} className="nf-right-sidebar" style={{
            width: rightDockWidth, flexShrink: 0, overflow: "hidden",
          }}>
            <div className="nf-pane-title">
              <span style={{ display: "inline-flex" }}><Icon as={Pin} size={13} /></span>
              <span className="nf-dock-title" style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}></span>
              <button className="nf-pane-close" onClick={() => obsidianRuntime.closeView()} title="关闭"><Icon as={X} size={13} /></button>
            </div>
          </div>
        )}
      </div>

      {/* ── 底部 dock（P2）：搜索 / 大纲 / 标签 ── */}
      {bottomDockVisible && (
        <BottomDock
          tab={bottomDockTab}
          onTabChange={setBottomDockTab}
          onClose={() => setBottomDockVisible(false)}
          height={bottomDockHeight}
          onResize={(dy) => setBottomDockHeight(h => clampHeight(h - dy, 120, 480))}
          onResizeEnd={() => setBottomDockHeight(h => { localStorage.setItem("nf-bottomdock-h", String(h)); return h; })}
          vaultPath={vaultPath}
          activeFile={activeFile}
          outlineItems={outlineItems}
          tags={tagIndex}
          dark={theme === "dark"}
          onOpenNote={(p) => { void readNote(p); }}
          onRefreshTags={refreshTags}
        />
      )}

      {/* ── 状态栏 ── */}
      {!IS_TOUCH && (
      <StatusBar text={(state as any).statusText || "就绪"}
        cursor={cursorInfo}
        mode={viewMode === "live" ? "即输即显" : viewMode === "source" ? "源码" : viewMode === "preview" ? "预览" : "分栏"}
        wordCount={cursorInfo?.words}
        pluginErrors={pluginErrors}
        onPluginErrorsClick={() => setPluginSettingsOpen(true)}
        right={
          <>
            <button className="nf-toggle" data-on={focusMode}
              onClick={() => setFocusMode(v => !v)} title={`焦点模式 (Ctrl+Shift+F)：仅当前段落正常显示${focusMode ? "（已开启）" : ""}`}>焦点模式</button>
            <button className="nf-toggle" data-on={typewriterMode}
              onClick={() => setTypewriterMode(v => !v)} title={`打字机模式 (Ctrl+Shift+Y)：光标行垂直居中${typewriterMode ? "（已开启）" : ""}`}>打字机模式</button>
          </>
        } />
      )}

      {IS_TOUCH && (
        <>
          <Toast text={(state as any).statusText || ""} nonce={(state as any).statusNonce || 0} />
          <MobileSheet open={mobileSheetOpen} onClose={() => setMobileSheetOpen(false)} groups={[
            { items: [
              { label: "快速切换", hint: "搜索笔记", icon: <Icon as={Search} size={20} />, action: () => setShowQuickSwitcher(true) },
              { label: "命令面板", icon: <Icon as={Command} size={20} />, action: () => setShowCommandPalette(true) },
            ] },
            { title: "菜单", items: [
              { label: "文件", icon: <Icon as={Folder} size={20} />, action: () => {}, submenu: fileMenu },
              { label: "编辑", icon: <Icon as={Save} size={20} />, action: () => {}, submenu: editMenu },
              { label: "视图", icon: <Icon as={PanelLeft} size={20} />, action: () => {}, submenu: viewMenu },
              { label: "工具", icon: <Icon as={Puzzle} size={20} />, action: () => {}, submenu: [...toolsMenu, ...pluginToolsMenu] },
              { label: "帮助", icon: <Icon as={Info} size={20} />, action: () => {}, submenu: helpMenu },
              { label: "保存", icon: <Icon as={SaveAll} size={20} />, action: saveNote },
            ] },
            { title: "插件与设置", items: [
              { label: "插件管理 / 市场…", icon: <Icon as={Blocks} size={20} />, action: () => setPluginSettingsOpen(true) },
              { label: "设置", icon: <Icon as={Settings} size={20} />, action: () => setSettingsOpen(true) },
            ] },
          ]} />
        </>
      )}

      {showQuickSwitcher && files.length > 0 && (
        <QuickSwitcher extraExts={pluginExts} files={files} onSelect={(p) => readNote(p)}
          onClose={() => setShowQuickSwitcher(false)} />
      )}
      {showCommandPalette && (
        <CommandPalette commands={commands} onClose={() => setShowCommandPalette(false)} />
      )}
      <AboutDialog open={aboutOpen} onClose={() => setAboutOpen(false)} />
      {pluginSettingFor && (
        <PluginSettingDialog
          pluginId={pluginSettingFor}
          dark={theme === "dark"}
          onClose={() => setPluginSettingFor(null)}
        />
      )}
      {pluginSettingsOpen && vaultPath && (
        <div style={{ position: "fixed", inset: 0, background: "var(--nf-overlay)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 10000 }}>
          <div className="nf-popover" style={{ width: "min(860px, 94vw)", height: "min(660px, 88vh)", display: "flex", flexDirection: "column", overflow: "hidden" }}>
            <PluginSettings
              vaultPath={vaultPath}
              dark={theme === "dark"}
              onChanged={() => void obsidianRuntime.reload()}
              onClose={() => setPluginSettingsOpen(false)}
              onOpenPluginSettings={(id) => setPluginSettingFor(id)}
              onOpenView={(type) => void obsidianRuntime.openView(type)}
            />
          </div>
        </div>
      )}
      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} onVaultReopen={reopenVault}
        onSyncStatus={(msg) => dispatch({ type: 'SET_STATUS', text: msg } as any)} />
    </div>
  );
}


export default App;
