/**
 * 应用侧插件运行时：扫描 `<vault>/.obsidian/plugins/*`、加载启用的插件、
 * 把它们的命令/视图/设置页交给 UI。
 *
 * 与 Obsidian 一致的取舍：
 * - 插件代码在同一个 webview 里执行（拿到完整 app/vault/CM API）
 * - 插件设置与数据存在 Obsidian 的约定位置，两边共享同一个 vault 互不影响
 */

import { invoke } from "@tauri-apps/api/core";
import { createCmModules } from "./obsidian/cm-modules";
import { renderSettingTab } from "./obsidian/settingDefs";
import { createObsidianApi, type ObsidianApi, type PluginRegistry } from "./obsidian/index";
import { createTauriHost, createEditorAdapter } from "./obsidian/host-tauri";
import { createElectronStub, createNodeBuiltins, evaluatePlugin, setHostPlatform, setRunGit, withNodePrefixAliases } from "./loader";
import { editorBridge } from "../editor/bridge";

export interface PluginSummary {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  enabled: boolean;
  loaded: boolean;
  error: string | null;
  commands: string[];
  views: string[];
  hasSettings: boolean;
  /** 随应用分发（vault-agent 等）：产物只读、可禁用不可卸载 */
  builtin?: boolean;
  /** 来源：内置（随应用打包）或用户在 vault 里安装的 */
  source?: "builtin" | "user";
}

export interface RuntimeOptions {
  vaultPath: () => string;
  activeFile: () => string | null;
  openFile: (path: string) => Promise<void>;
  /** 宿主内置命令：保存 / 切视图模式 / 打开设置 */
  saveFile?: () => void;
  /** 打开某个插件自己的设置页（UI 层提供模态框） */
  openPluginSettings?: (pluginId: string) => void;
  toggleMode?: (mode: "source" | "preview" | "live") => void;
  openSettings?: () => void;
  /** 打开某个插件视图（UI 层负责把容器交进来） */
  ensureViewContainer: (type: string) => Promise<HTMLElement | null>;
  /**
   * 主区容器（同步 getter）。
   *
   * 文件树/快速切换器里点开的插件接管文件（如 quadrant-chart 的 .mdx）
   * 渲染在**主编辑区**，跟 .html 走 HtmlViewer 一个位置；
   * 而命令面板里打开的插件视图仍停靠右侧面板（那是 Obsidian 的右侧栏语义）。
   */
  mainContainer?: () => HTMLElement | null;
  /**
   * 右侧栏容器（同步 getter）。
   *
   * 有则把 dock 视图挂进去（挤压中间主区，不覆盖），没有才回退到 position:fixed 浮层。
   * 宿主通过 setRightDockVisible 控制右侧栏显隐。
   */
  rightDockContainer?: () => HTMLElement | null;
  /** 右侧栏显隐回调（有视图打开时显示，全部关闭时隐藏） */
  setRightDockVisible?: (visible: boolean) => void;
  /**
   * 左侧图标条（Obsidian ribbon）挂载点（同步 getter）。
   * 不提供时 addRibbonIcon 会落到游离的 workspace.containerEl 上，图标不可见。
   */
  ribbonContainer?: () => HTMLElement | null;
}

class ObsidianRuntime {
  private api: ObsidianApi | null = null;
  private plugins = new Map<string, PluginSummary>();
  private containers = new Map<string, HTMLElement>();
  private styleEls: HTMLElement[] = [];
  private opts: RuntimeOptions | null = null;
  private loading: Promise<void> | null = null;
  private listChange: (() => void) | null = null;
  /** 上一次建索引的统计（状态栏提示用） */
  private indexInfo = { files: 0, ms: 0, source: "js" as "host" | "js" };

  /** UI 订阅插件列表变化 */
  subscribe(fn: () => void): () => void {
    this.listChange = fn;
    return () => {
      if (this.listChange === fn) this.listChange = null;
    };
  }

  private notify(): void {
    this.listChange?.();
  }

  getApi(): ObsidianApi | null {
    return this.api;
  }

  /** 索引统计（UI 显示「已索引 N 个文件，用时 Xms」） */
  indexStats(): { files: number; ms: number; source: "host" | "js" } {
    return this.indexInfo;
  }

  list(): PluginSummary[] {
    const api = this.api;
    // 命令/视图是插件 onload 里注册的；Excalidraw 这类还会异步补注册（首帧 0 条、
    // 就绪后 80 条）。summary 里存的是加载那一刻的快照，直接读会让插件管理显示
    // 「命令 0」像坏了 —— 这里按当前注册表刷新，UI 读到的永远是真实数量。
    for (const p of this.plugins.values()) {
      if (!p.loaded) continue;
      const plugin = api?.registry.get(p.id);
      if (!plugin) continue;
      p.commands = plugin.getCommands().map((c) => c.name ?? c.id);
      const own = new Set(plugin.getRegisteredViews?.() ?? []);
      p.views = api?.workspace.registeredViewTypes().filter((t) => own.has(t)) ?? p.views;
    }
    return [...this.plugins.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  get(id: string): PluginSummary | undefined {
    return this.plugins.get(id);
  }

  /**
   * 宿主命令（CommandPalette 用），id 形如 `vault-agent:open-chat`。
   * 另附每个「有设置页」的插件一条打开设置的命令 —— 设置入口不能只藏在面板里，
   * 命令面板是最快的路径（也是能被自动化验证的路径）。
   */
  commands(): Array<{ id: string; name: string; run: () => void }> {
    const api = this.api;
    if (!api) return [];
    const out: Array<{ id: string; name: string; run: () => void }> = [];
    const registry = api.app.commands.commands;
    for (const cmd of Object.values(registry)) {
      if (!cmd.callback) continue;
      // 宿主核心命令（editor:save-file 等）名称与菜单一致，不加「[插件]」前缀；
      // 只有插件自己 addCommand 的命令才加，否则命令面板里核心命令会被当成插件命令。
      const isCore = (cmd as { nfCore?: boolean }).nfCore === true;
      out.push({
        id: cmd.id,
        name: isCore ? (cmd.name ?? cmd.id) : `[插件] ${cmd.name ?? cmd.id}`,
        run: () => {
          void cmd.callback?.();
        },
      });
    }
    const openSettings = this.opts?.openPluginSettings;
    if (openSettings) {
      for (const p of this.list()) {
        if (!p.enabled || !p.hasSettings) continue;
        out.push({
          id: `plugin-settings:${p.id}`,
          // 带插件 id 是为了能只用 ASCII 过滤（命令面板搜索）
          name: `[插件] ${p.name} 设置 (${p.id})`,
          run: () => openSettings(p.id),
        });
      }
    }
    return out;
  }

  /** 插件注册的设置页（设置对话框用）。 */
  settingTabsOf(id: string): Array<{ name: string; el: HTMLElement; pluginId: string }> {
    const api = this.api;
    if (!api) return [];
    const plugin = api.registry.get(id);
    if (!plugin) return [];
    const tabs = plugin.getSettingTabs() as Array<{
      containerEl?: HTMLElement;
      contentEl?: HTMLElement;
      display?: () => void;
    }>;
    const out = [];
    for (const tab of tabs) {
      const el = tab.containerEl;
      if (!el) continue;
      // 只清内容区，不能清 containerEl：
      // contentEl 是 containerEl 的子元素（Obsidian 语义），清 containerEl 会把它整个摘下来，
      // 插件随后往这个游离节点里画界面 —— 对话框里就一片空白。
      const body = tab.contentEl ?? el;
      body.replaceChildren();
      if (body !== el && !el.contains(body)) el.appendChild(body);
      // 声明式（1.13）与命令式两条路都在这里，兼容测试 harness 用的是同一个函数。
      const rows = renderSettingTab(tab, body);
      // 判空要看整个 containerEl：插件可能画在 containerEl，也可能画在 contentEl
      const rendered =
        el.childElementCount > (body === el ? 0 : 1) || body.childElementCount > 0;
      if (rows === 0 && !rendered) {
        // 静默空白也要让用户看见，否则会误判成「插件没有设置项」
        const hint = document.createElement("div");
        hint.textContent = "（插件设置页没有渲染出任何配置项）";
        hint.style.cssText = "color:#888;font-size:12px;padding:8px 0";
        body.appendChild(hint);
      }
      out.push({ name: `${plugin.manifest.name} 设置`, el, pluginId: id });
    }
    return out;
  }

  /**
   * 登记视图容器。key 要按区域隔离：主区与停靠区可能同时开着同一视图类型
   * （例如命令面板开着侧栏象限图、文件树又点开一个），共用一个 key 会互相覆盖。
   */
  private registerContainer(type: string, el: HTMLElement | null, area: "dock" | "main" = "dock"): HTMLElement | null {
    const key = area === "main" ? `main:${type}` : type;
    if (el) this.containers.set(key, el);
    return this.containers.get(key) ?? null;
  }

  /** 最近一次「打开文件」通知到的路径（插件视图打开的文件也要算当前文件）。 */
  private activePath: string | null = null;

  /** 视图自己的标题（getDisplayText），停靠面板优先用它。 */
  private viewTitles = new Map<string, string>();

  /** app.getActiveFile() 的兜底：宿主活动文件为空时用这个（插件视图打开的场景）。 */
  activeFileFallback(): string | null {
    return this.activePath;
  }
  private dock: HTMLElement | null = null;
  private dockBody: HTMLElement | null = null;
  private dockTitle: HTMLElement | null = null;
  private viewChange: ((type: string | null) => void) | null = null;

  /** 订阅「当前打开的插件视图」（侧栏面板用它显示状态）。 */
  onViewChange(fn: (type: string | null) => void): () => void {
    this.viewChange = fn;
    return () => {
      if (this.viewChange === fn) this.viewChange = null;
    };
  }

  /**
   * 停靠面板（Obsidian 右侧栏语义）。
   *
   * 优先使用宿主提供的右侧栏容器（`opts.rightDockContainer`）——这样 dock 参与
   * 主区域 flex 布局，中间主区自动伸缩，不会以浮层形式盖住内容。
   * 宿主没提供时回退到 position:fixed 浮层（独立运行 / 测试环境用）。
   */
  private ensureDock(type: string): HTMLElement | null {
    const host = this.opts?.rightDockContainer?.();
    if (!host) {
      // 宿主已注册右侧栏，只是这一刻还没挂载（React 下一帧才渲染）：
      // 不能落到下面的浮层，否则会盖住内容；返回 null 让容器在挂载后再建。
      if (this.opts?.rightDockContainer) return null;
    } else {
      // 宿主右侧栏模式：从已有结构里拿/建 body
      let body = host.querySelector<HTMLElement>(".nf-dock-body");
      let titleEl = host.querySelector<HTMLElement>(".nf-dock-title");
      if (!body) {
        body = document.createElement("div");
        body.className = "nf-dock-body";
        Object.assign(body.style, {
          flex: "1",
          overflow: "auto",
          padding: "8px",
          // 三重保险，把 position:fixed 的插件元素限制在面板内：
          // 1. contain:paint 为 fixed 子元素建立 containing block（现代浏览器）
          // 2. transform:translateZ(0) 同上（兼容老浏览器）
          // 3. isolation:isolate 建立独立层叠上下文，防止 z-index 泄漏
          contain: "paint",
          transform: "translateZ(0)",
          isolation: "isolate",
        } as Partial<CSSStyleDeclaration>);
        const bar = host.querySelector(".nf-dock-bar");
        if (bar) bar.after(body);
        else host.appendChild(body);
      }
      if (!titleEl) {
        titleEl = host.querySelector<HTMLElement>(".nf-dock-title");
      }
      if (titleEl) titleEl.textContent = viewTitle(type);
      this.opts?.setRightDockVisible?.(true);
      this.dock = host;
      this.dockBody = body;
      this.dockTitle = titleEl ?? null;
      return body;
    }
    // fallback：fixed 浮层模式（无宿主右侧栏时）
    if (!this.dock || !this.dockBody) {
      const dock = document.createElement("div");
      dock.className = "nf-plugin-dock";
      Object.assign(dock.style, {
        position: "fixed",
        top: "46px",
        right: "0",
        bottom: "22px",
        width: "380px",
        maxWidth: "46vw",
        background: "var(--background-primary, #fff)",
        borderLeft: "1px solid var(--background-modifier-border, #ddd)",
        boxShadow: "-6px 0 24px rgba(0,0,0,.14)",
        zIndex: "9000",
        display: "flex",
        flexDirection: "column",
      } as Partial<CSSStyleDeclaration>);
      const bar = document.createElement("div");
      Object.assign(bar.style, {
        display: "flex",
        alignItems: "center",
        gap: "8px",
        padding: "6px 10px",
        borderBottom: "1px solid var(--background-modifier-border, #ddd)",
        font: "12px sans-serif",
      } as Partial<CSSStyleDeclaration>);
      const title = document.createElement("span");
      title.style.flex = "1";
      const close = document.createElement("button");
      close.textContent = "✕";
      close.title = "关闭";
      Object.assign(close.style, { border: "none", background: "transparent", cursor: "pointer", fontSize: "13px", color: "inherit" } as Partial<CSSStyleDeclaration>);
      close.addEventListener("click", () => this.closeView());
      bar.append(title, close);
      const body = document.createElement("div");
      body.style.flex = "1";
      body.style.overflow = "auto";
      body.style.padding = "8px";
      // 同上：三重保险限制 position:fixed 元素在面板内
      body.style.contain = "paint";
      (body.style as any).transform = "translateZ(0)";
      (body.style as any).isolation = "isolate";
      dock.append(bar, body);
      document.body.appendChild(dock);
      this.dock = dock;
      this.dockBody = body;
      this.dockTitle = title;
    }
    if (this.dockTitle) this.dockTitle.textContent = viewTitle(type);
    return this.dockBody;
  }

  closeView(): void {
    const api = this.api;
    const type = this.currentView;
    if (api && type) {
      const leaf = api.workspace.getMostRecentLeaf();
      if (leaf?.view) leaf.view.onunload?.();
    }
    // 宿主右侧栏模式：隐藏而非销毁，下次打开可复用
    const host = this.opts?.rightDockContainer?.();
    if (host) {
      this.opts?.setRightDockVisible?.(false);
      if (this.dockBody) this.dockBody.replaceChildren();
    } else {
      this.dock?.remove();
      this.dock = null;
      this.dockBody = null;
      this.dockTitle = null;
    }
    this.currentView = null;
    this.viewChange?.(null);
  }

  private currentView: string | null = null;

  /**
   * 给某个视图类型返回真实 DOM 容器（同步）。
   * 插件常自己走 `getRightLeaf().setViewState({type})` 这条路（不经过 openView），
   * 所以 WorkspaceLeaf 必须能从宿主这里拿到已挂载的容器，否则视图渲染在游离节点上、
   * 屏幕上什么都看不到。
   *
   * area="main"  → 宿主主编辑区（文件树点开的 .mdx 象限图走这里）
   * area="dock"  → 右侧停靠面板（命令面板打开的插件视图，Obsidian 右侧栏语义）
   */
  containerFor(type: string, area: "dock" | "main" = "dock"): HTMLElement | null {
    const key = area === "main" ? `main:${type}` : type;
    const existing = this.containers.get(key);
    if (existing?.isConnected) return existing;
    const host = area === "main" ? this.opts?.mainContainer?.() ?? null : this.ensureDock(type);
    if (!host) return null;
    const el = document.createElement("div");
    el.className = "nf-plugin-view";
    el.dataset.pluginView = type;
    // 给每个插件视图容器建立独立的 containing block + 层叠上下文：
    // position:fixed 的子元素会被限制在容器内，不会溢出到侧栏/工具栏区域
    // （表现为「打开文件就全屏」）。
    Object.assign(el.style, {
      width: "100%",
      height: "100%",
      contain: "paint",
      transform: "translateZ(0)",
      isolation: "isolate",
      position: "relative",
      overflow: "hidden",
    } as Partial<CSSStyleDeclaration>);
    host.replaceChildren(el);
    this.containers.set(key, el);
    return el;
  }

  /**
   * 某个扩展名是否被插件接管（Plugin.registerExtensions）。
   * 宿主打开文件前要先问它，否则 .mdx 这类自定义格式会被当附件/源码打开。
   */
  /** 已被插件接管的扩展名（宿主用它决定文件树/切换器里显示哪些文件）。 */
  registeredExtensions(): string[] {
    return this.api?.workspace.registeredExtensions() ?? [];
  }

  viewTypeForExtension(ext: string): string | null {
    return this.api?.workspace.viewTypeForExtension(ext) ?? null;
  }

  /**
   * 打开一个文件并让插件知道（Obsidian 的 file-open 事件）。
   *
   * 不少插件靠这个事件接管文件打开流程 —— quadrant-chart 就在里面把 .mdx
   * 转成图表视图。宿主不触发，插件的自动打开逻辑就完全不生效。
   */
  notifyFileOpen(path: string): void {
    const api = this.api;
    if (!api) return;
    const file = api.vault.getAbstractFileByPath?.(path);
    if (!file) return;
    this.activePath = path;
    try {
      api.workspace.trigger("file-open", file);
    } catch (e) {
      console.error("[plugin] file-open 监听器抛错", e);
    }
  }

  /**
   * 打开插件视图。state 会传给视图的 setState。
   *
   * area="main"：渲染进宿主主编辑区（文件树点开的 .mdx 等插件接管文件）
   * area="dock"：渲染进右侧停靠面板（命令面板打开的视图）
   */
  async openView(type: string, state?: Record<string, unknown>, area: "dock" | "main" = "dock"): Promise<void> {
    const api = this.api;
    if (!api) return;
    // main 区由宿主常驻挂载的容器提供；dock 区优先用宿主容器，否则回落到自持停靠面板
    let el =
      area === "main"
        ? this.containerFor(type, "main") ?? this.ensureDock(type)
        : (await this.opts?.ensureViewContainer?.(type)) ?? this.ensureDock(type);
    // 宿主的右侧栏此刻还没挂载（工具栏直接调 openView 的常见时序）：先让它显形，
    // 下一帧再取容器，而不是拿着 null 去 replaceChildren 抛错。
    if (!el && area === "dock") {
      this.opts?.setRightDockVisible?.(true);
      for (let i = 0; i < 8 && !el; i++) {
        await new Promise((r) => requestAnimationFrame(() => r(null)));
        el = (await this.opts?.ensureViewContainer?.(type)) ?? this.ensureDock(type);
      }
    }
    if (!el) {
      console.warn(`[plugin] 视图 ${type} 的容器还没挂载`);
      return;
    }
    this.registerContainer(type, el, area);
    const leaf = api.workspace.getLeaf(true);
    leaf.type = type;
    leaf.containerEl = el;
    const factory = api.workspace.getViewFactory(type);
    if (!factory) {
      console.warn(`[plugin] 视图 ${type} 未注册`);
      return;
    }
    try {
      if (state) {
        // 带 state 时走 Obsidian 的正规路径：setViewState 会 setState → onOpen，
        // FileView 子类靠这一步把 state.file 解析成 this.file。
        await leaf.setViewState({ type, active: true, state });
        const v = leaf.view as { app?: unknown; contentElHost?: HTMLElement } | null;
        if (v) {
          v.app = api.app;
          if (v.contentElHost) el.replaceChildren(v.contentElHost);
        }
      } else {
      const view = factory(leaf);
      view.app = api.app;
      leaf.view = view;
      await view.onOpen();
      el.replaceChildren(view.contentElHost);
      }
      api.workspace.revealLeaf(leaf);
      this.currentView = type;
      // 标题用视图自己的 displayText（如「象限图示例」），比"插件视图 · chart"有信息量
      try {
        const label = leaf.getDisplayText?.();
        if (label && label !== type) this.viewTitles.set(type, label);
      } catch {
        /* 视图没实现 getDisplayText 就用兜底标题 */
      }
      // 只有停靠区才改停靠面板标题；主区视图不该动侧栏的标题
      if (area === "dock" && this.dockTitle) {
        this.dockTitle.textContent = this.viewTitles.get(type) ?? viewTitle(type);
      }
      this.viewChange?.(type);
    } catch (e) {
      el.replaceChildren();
      const pre = document.createElement("pre");
      pre.textContent = `视图打开失败：${e instanceof Error ? e.message : String(e)}`;
      pre.style.color = "#c33";
      pre.style.whiteSpace = "pre-wrap";
      el.appendChild(pre);
      console.error("[plugin] 视图打开失败", e);
    }
  }

  /**
   * 打开内置 AI Vault 面板并把一段追问预填进输入框（不自动发送，用户可先看/改）。
   * 用于「就当前笔记 / 选中内容问 AI」这类带上下文的一等入口。
   */
  async askAi(prompt: string): Promise<void> {
    const cmd = this.commands().find((c) => c.id === "vault-agent:open-agent");
    if (!cmd) return;
    cmd.run();
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      const ta = document.querySelector<HTMLTextAreaElement>("textarea.va-input");
      if (!ta) continue;
      ta.value = prompt;
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      ta.focus();
      ta.setSelectionRange(prompt.length, prompt.length);
      return;
    }
  }

  /** 重新扫描并加载（安装/启用/禁用后调用）。 */
  async reload(): Promise<void> {
    if (this.loading) await this.loading;
    this.loading = this.doReload();
    await this.loading;
    this.loading = null;
  }

  private async doReload(): Promise<void> {
    const opts = this.opts;
    if (!opts) return;
    const vaultRoot = opts.vaultPath();

    // 宿主真实平台 + 受限 git 执行：喂给兼容层（os.platform() / child_process.execFile("git")）
    try {
      const h = await invoke<{ os: string; arch: string; homedir: string }>("host_os");
      if (h?.os) setHostPlatform(h);
    } catch (e) {
      console.warn("[plugin] host_os 不可用，平台信息回落到默认", e);
    }
    setRunGit(async (args) => {
      const r = await invoke<{ status: number; stdout: string; stderr: string }>("run_git", { vaultRoot, args });
      return r;
    });

    // 卸载旧插件（含它们的样式）
    await this.api?.unloadAll();
    for (const el of this.styleEls) el.remove();
    this.styleEls = [];
    this.plugins.clear();

    const cm = createCmModules();
    if (!this.api) {
      const host = createTauriHost({
        vaultPath: opts.vaultPath,
        activeFile: opts.activeFile,
        openFile: opts.openFile,
        container: (t) => this.registerContainer(t, null),
      });
      const name = vaultRoot.split("/").filter(Boolean).pop() ?? "vault";
      this.api = createObsidianApi(host, {
        name,
        coreHooks: {
          saveFile: opts.saveFile,
          toggleMode: opts.toggleMode,
          openSettings: opts.openSettings,
        },
        workspaceHooks: {
          activeFile: opts.activeFile,
          openFile: opts.openFile,
          ribbonContainer: opts.ribbonContainer,
          // 插件自己 setViewState 时，WorkspaceLeaf 会来这里要已挂载的容器。
          // 命令打开视图（vault-agent、日历类插件）走的是 getRightLeaf().setViewState()，
          // 主区容器不适用 —— 按需建出右侧停靠面板，否则视图渲染在游离节点上看不见。
          getLeafContainer: (type) => {
            const existing = this.containers.get(type);
            if (existing?.isConnected) return existing;
            // 只有插件注册过的视图类型才需要停靠容器。
            // getRightLeaf() 会先造一个 type="empty" 的占位 leaf 并 reveal，
            // 给它建容器会在停靠区留下一层空壳，真正的内容再叠一层。
            if (!this.api?.workspace.getViewFactory(type)) return null;
            // 宿主右侧栏此刻还没挂载：先让它显形（React 下一帧渲染），
            // 再把视图交给它 —— 否则视图会挂在游离节点上、屏幕上什么都没有。
            if (this.opts?.rightDockContainer) {
              this.opts.setRightDockVisible?.(true);
            }
            const el = this.ensureDock(type);
            if (el) this.registerContainer(type, el, "dock");
            return el;
          },
          viewOpened: (type, label) => {
            this.currentView = type;
            if (label) this.viewTitles.set(type, label);
            if (this.dockTitle) this.dockTitle.textContent = this.viewTitles.get(type) ?? viewTitle(type);
            this.viewChange?.(type);
          },
          editor: () => createEditorAdapter((editorBridge.view as never) ?? null),
          editorFile: () => null,
        },
      });
    } else {
      // 视图仓库跨 vault 复用：容器表要跟着清（停靠面板下次打开时重建）
      this.containers.clear();
      this.dock?.remove();
      this.dock = null;
      this.dockBody = null;
      this.dockTitle = null;
    }
    const api = this.api;
    // vault 查询方法是同步的（Obsidian 语义），索引必须先就绪，
    // 否则插件 onload 里的 getMarkdownFiles() 会拿到空数组还不报错 —— 最难查的一类问题。
    await api.vault.ensure();
    this.indexInfo = await api.setupBases();
    if (this.indexInfo.files) {
      console.info(`[index] ${this.indexInfo.files} 个文件，用时 ${this.indexInfo.ms}ms（${this.indexInfo.source === "host" ? "Rust" : "JS"}）`);
    }

    let installed: Array<{
      id: string;
      name: string;
      version: string;
      author: string;
      description: string;
      enabled: boolean;
      has_main: boolean;
      bytes: number;
      builtin?: boolean;
      source?: string;
    }> = [];
    // 内置插件目录（随应用打包）。拿不到就只加载用户插件。
    let builtinDir: string | null = null;
    try {
      builtinDir = await invoke<string | null>("builtin_plugins_dir_cmd");
    } catch {
      builtinDir = null;
    }
    try {
      installed = await invoke("list_plugins", { vaultRoot, builtinDir });
    } catch (e) {
      console.warn("[plugin] list_plugins 失败", e);
    }

    const requireMap: Record<string, Record<string, unknown>> = {
      obsidian: api.module,
      electron: {},
      ...cm,
      ...nodeStubs(),
    };

    for (const meta of installed) {
      const summary: PluginSummary = {
        id: meta.id,
        name: meta.name,
        version: meta.version,
        author: meta.author,
        description: meta.description,
        enabled: meta.enabled,
        loaded: false,
        error: null,
        commands: [],
        views: [],
        hasSettings: false,
        builtin: meta.builtin === true,
        source: meta.builtin ? "builtin" : "user",
      };
      this.plugins.set(meta.id, summary);
      if (!meta.enabled) continue;
      if (!meta.has_main) {
        summary.error = "缺少 main.js（安装不完整）";
        continue;
      }
      try {
        summary.loaded = await this.loadOne(meta.id, api, requireMap);
        const plugin = api.registry.get(meta.id);
        if (plugin) {
          summary.commands = plugin.getCommands().map((c) => c.name ?? c.id);
          // 只算本插件注册的视图：注册表是全插件共享的，取全局会把别的插件的视图
          // 也算到每个插件头上（界面上每行都显示同一串视图类型）。
          const own = new Set(plugin.getRegisteredViews?.() ?? []);
          summary.views = api.workspace.registeredViewTypes().filter((t) => own.has(t));
          summary.hasSettings = plugin.getSettingTabs().length > 0;
        }
      } catch (e) {
        summary.error = e instanceof Error ? e.message : String(e);
      }
    }
    this.notify();
  }

  private async loadOne(id: string, api: ObsidianApi, requireMap: Record<string, Record<string, unknown>>) {
    const dir = `.obsidian/plugins/${id}`;
    const [manifestText, mainCode] = await Promise.all([
      invoke<string>("read_file", { path: `${dir}/manifest.json` }),
      invoke<string>("read_file", { path: `${dir}/main.js` }),
    ]);
    const manifest = JSON.parse(manifestText) as Record<string, unknown>;

    // styles.css 是插件自己的样式（Obsidian 也是直接注入）
    try {
      const css = await invoke<string>("read_file", { path: `${dir}/styles.css` });
      const style = document.createElement("style");
      style.dataset.noteforgePlugin = id;
      style.textContent = css;
      document.head.appendChild(style);
      this.styleEls.push(style);
    } catch {
      /* 没有 styles.css 是正常的 */
    }

    const ev = evaluatePlugin(mainCode, { filename: `${dir}/main.js`, requireMap });
    if (ev.error) throw new Error(`加载失败：${ev.error.message}`);
    const PluginClass = ev.defaultExport as (new (app: unknown, manifest: unknown) => { onload?(): void }) | undefined;
    if (typeof PluginClass !== "function") throw new Error("main.js 没有导出插件类");
    const instance = new PluginClass(api.app, manifest);
    // 用目录名登记：Obsidian 的插件 id 就是目录名，manifest.id 未必一致
    api.registry.add(instance as never, id);
    // Obsidian 的时序：先把组件标为 loaded，再调插件自己的 onload
    (instance as { onload?: () => void; _loaded?: boolean })._loaded = true;
    await instance.onload?.();
    return true;
  }

  /** 首次初始化（打开 vault 时调用）。 */
  async init(opts: RuntimeOptions): Promise<void> {
    this.opts = opts;
    await this.reload();
  }

  dispose(): void {
    void this.api?.unloadAll();
    for (const el of this.styleEls) el.remove();
    this.styleEls = [];
    this.plugins.clear();
    this.api = null;
    this.containers.clear();
    this.dock?.remove();
    this.dock = null;
    this.dockBody = null;
    this.dockTitle = null;
    this.currentView = null;
  }
}

/** node 内建模块的浏览器垫片（与 harness 共用同一份实现，避免行为分叉）。 */
function nodeStubs(): Record<string, Record<string, unknown>> {
  const electron = createElectronStub();
  return { ...withNodePrefixAliases(createNodeBuiltins()), electron, "node:electron": electron };
}

function viewTitle(type: string): string {
  const tail = type.includes("-") ? type.split("-").pop() : type;
  return `插件视图 · ${tail}`;
}

export const obsidianRuntime = new ObsidianRuntime();
export type { PluginRegistry };
