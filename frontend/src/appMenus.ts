/**
 * 应用菜单与快捷操作（纯数据）。
 *
 * 从 App.tsx 抽出：菜单结构是数据，不该和 vault 加载、插件运行时这些逻辑混在一个
 * 900 行的大组件里。所有动作都从上下文注入，这里不做任何业务判断。
 *
 * 快捷键文案统一取自 commands.ts 的 HOTKEYS（单一真源），改键位只改那一处。
 */
import { hotkeyLabel } from "./commands";
import type { MenuItem } from "./components/DropdownMenu";
import type { ViewMode } from "./components/EditorPane";

export type SidebarMode = "files" | "outline" | "tags";

export interface MenuContext {
  /** 当前主题，用于菜单项文案（「☀ 切换亮色主题」/「🌙 切换暗色主题」） */
  theme: "light" | "dark";
  focusMode: boolean;
  typewriterMode: boolean;
  bottomDockVisible: boolean;
  browse: () => void;
  newNote: () => void;
  saveNote: () => void;
  vaultStats: () => void;
  /** 复制选区到系统剪贴板（编辑器视图不在组件里，由调用方注入） */
  copySelection: () => void;
  /** 生成测试库：逻辑留在 App（要 prompt / invoke），这里只挂入口 */
  generateTestVault: () => void;
  setMode: (m: ViewMode) => void;
  toggleSidebar: () => void;
  showSidebar: (mode: SidebarMode) => void;
  toggleTheme: () => void;
  toggleFocusMode: () => void;
  toggleTypewriterMode: () => void;
  toggleBottomDock: () => void;
  openQuickSwitcher: () => void;
  openCommandPalette: () => void;
  openSettings: () => void;
  openAbout: () => void;
  quit: () => void;
}

export interface AppMenus {
  file: MenuItem[];
  edit: MenuItem[];
  view: MenuItem[];
  tools: MenuItem[];
  help: MenuItem[];
  /** 工具栏右键 / 快捷入口用的紧凑操作集 */
  quickActions: MenuItem[];
}

/** 构造下拉菜单与快捷操作。纯函数：同样的上下文 ⇒ 同样的菜单。 */
export function buildMenus(ctx: MenuContext): AppMenus {
  const file: MenuItem[] = [
    { label: "打开 Vault", action: ctx.browse },
    { label: "新建笔记", shortcut: hotkeyLabel("new-note"), action: ctx.newNote },
    { divider: true },
    { label: "保存", shortcut: hotkeyLabel("save"), action: ctx.saveNote },
    { divider: true },
    { label: "导出为 PDF", disabled: true },
    { label: "导出为 HTML", disabled: true },
    { divider: true },
    { label: "退出", shortcut: hotkeyLabel("quit"), action: ctx.quit },
  ];

  const edit: MenuItem[] = [
    { label: "撤销", shortcut: "Ctrl+Z", disabled: true },
    { label: "重做", shortcut: "Ctrl+Y", disabled: true },
    { divider: true },
    { label: "剪切", shortcut: "Ctrl+X", disabled: true },
    { label: "复制", shortcut: "Ctrl+C", action: ctx.copySelection },
    { label: "粘贴", shortcut: "Ctrl+V", disabled: true },
    { divider: true },
    { label: "查找", shortcut: "Ctrl+F", disabled: true },
    { label: "替换", shortcut: "Ctrl+H", disabled: true },
  ];

  const view: MenuItem[] = [
    { label: "切换侧栏", action: ctx.toggleSidebar },
    { label: "侧栏：文件", action: () => ctx.showSidebar("files") },
    { label: "侧栏：大纲", action: () => ctx.showSidebar("outline") },
    { divider: true },
    {
      label: ctx.theme === "dark" ? "☀ 切换亮色主题" : "🌙 切换暗色主题",
      action: ctx.toggleTheme,
    },
    { divider: true },
    { label: "源码模式", action: () => ctx.setMode("source") },
    { label: "分栏模式", action: () => ctx.setMode("split") },
    { label: "即输即显", action: () => ctx.setMode("live") },
    { label: "预览模式", action: () => ctx.setMode("preview") },
    { divider: true },
    {
      label: `${ctx.focusMode ? "✓ " : ""}焦点模式`,
      shortcut: hotkeyLabel("toggle-focus-mode"),
      action: ctx.toggleFocusMode,
    },
    {
      label: `${ctx.typewriterMode ? "✓ " : ""}打字机模式`,
      shortcut: hotkeyLabel("toggle-typewriter-mode"),
      action: ctx.toggleTypewriterMode,
    },
    {
      label: `${ctx.bottomDockVisible ? "✓ " : ""}底部面板`,
      shortcut: hotkeyLabel("toggle-bottom-dock"),
      action: ctx.toggleBottomDock,
    },
    { divider: true },
    { label: "快速切换器", shortcut: hotkeyLabel("quick-switcher"), action: ctx.openQuickSwitcher },
    { label: "命令面板", shortcut: hotkeyLabel("command-palette"), action: ctx.openCommandPalette },
    { divider: true },
    { label: "图谱视图", disabled: true },
  ];

  const tools: MenuItem[] = [
    { label: "设置", shortcut: hotkeyLabel("settings"), action: ctx.openSettings },
    { label: "生成测试库", action: ctx.generateTestVault },
    { label: "检查链接", disabled: true },
    { label: "Vault 统计", action: ctx.vaultStats },
  ];

  const help: MenuItem[] = [
    { label: "关于 NoteForge", action: ctx.openAbout },
    { label: "版本信息", action: ctx.openAbout },
  ];

  const quickActions: MenuItem[] = [
    { label: "打开 Vault", action: ctx.browse },
    { label: "新建笔记", shortcut: hotkeyLabel("new-note"), action: ctx.newNote },
    { divider: true },
    { label: "保存", shortcut: hotkeyLabel("save"), action: ctx.saveNote },
    { divider: true },
    { label: "切换侧栏", action: ctx.toggleSidebar },
    { label: "底部面板", shortcut: hotkeyLabel("toggle-bottom-dock"), action: ctx.toggleBottomDock },
    { label: "快速切换", shortcut: hotkeyLabel("quick-switcher"), action: ctx.openQuickSwitcher },
    { label: "命令面板", shortcut: hotkeyLabel("command-palette"), action: ctx.openCommandPalette },
    { divider: true },
    { label: "Vault 统计", action: ctx.vaultStats },
  ];

  return { file, edit, view, tools, help, quickActions };
}
