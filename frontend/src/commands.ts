/**
 * 快捷键 / 命令 / 菜单的单一真源（P1）。
 *
 * 之前 Ctrl+O / Ctrl+P / Ctrl+Shift+F 等字符串散落在 App.tsx 的
 * keydown handler、下拉菜单、quickActions、commands 四处；改一个键位要同步四处。
 * 现在全部从 HOTKEYS 派生：hotkeyLabel() 给菜单/命令面板显示，matchHotkey() 给
 * keydown 判定。命令面板里显示的快捷键也只来自这里。
 */

export type CommandId =
  | 'open-vault'
  | 'quick-switcher'
  | 'command-palette'
  | 'toggle-sidebar'
  | 'vault-stats'
  | 'new-note'
  | 'save'
  | 'toggle-focus-mode'
  | 'toggle-typewriter-mode'
  | 'toggle-theme'
  | 'toggle-bottom-dock'
  | 'bottom-search'
  | 'bottom-outline'
  | 'bottom-tags'
  | 'reopen-vault'
  | 'plugin-manager'
  | 'settings'
  | 'about'
  | 'quit';

export interface Hotkey {
  key: string;             // KeyboardEvent.key.toLowerCase()
  ctrl?: boolean;          // ctrlKey 或 metaKey 都算
  shift?: boolean;
  alt?: boolean;
}

/** 全局快捷键表：唯一真源。 */
export const HOTKEYS: Readonly<Record<CommandId, Hotkey | undefined>> = {
  'open-vault': undefined,          // 用文件选择器，不绑全局键
  'quick-switcher': { key: 'o', ctrl: true },
  'command-palette': { key: 'p', ctrl: true },
  'toggle-sidebar': undefined,
  'vault-stats': undefined,
  'new-note': { key: 'n', ctrl: true },
  'save': { key: 's', ctrl: true },
  'toggle-focus-mode': { key: 'f', ctrl: true, shift: true },
  'toggle-typewriter-mode': { key: 'y', ctrl: true, shift: true },
  'toggle-theme': undefined,
  'toggle-bottom-dock': { key: 'j', ctrl: true },
  'bottom-search': undefined,
  'bottom-outline': undefined,
  'bottom-tags': undefined,
  'reopen-vault': undefined,        // Ctrl+R 会让 webview 重载，不绑定
  'plugin-manager': undefined,
  'settings': { key: ',', ctrl: true },
  'about': undefined,
  'quit': { key: 'F4', alt: true },
};

/** 命令显示名（命令面板用；带状态前缀的由 App 运行时覆写）。 */
export const COMMAND_NAMES: Readonly<Record<CommandId, string>> = {
  'open-vault': '打开 Vault',
  'quick-switcher': '快速切换器',
  'command-palette': '命令面板',
  'toggle-sidebar': '切换侧栏',
  'vault-stats': 'Vault 统计',
  'new-note': '新建笔记',
  'save': '保存',
  'toggle-focus-mode': '切换焦点模式',
  'toggle-typewriter-mode': '切换打字机模式',
  'toggle-theme': '切换亮/暗主题',
  'toggle-bottom-dock': '切换底部面板',
  'bottom-search': '底部面板：搜索',
  'bottom-outline': '底部面板：大纲',
  'bottom-tags': '底部面板：标签',
  'reopen-vault': '重新加载 Vault',
  'plugin-manager': '插件管理 / 市场',
  'settings': '设置',
  'about': '关于 NoteForge',
  'quit': '退出',
};

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** 把 Hotkey 渲染成菜单/命令面板里的可读文本。 */
export function hotkeyLabel(id: CommandId): string | undefined {
  const h = HOTKEYS[id];
  if (!h) return undefined;
  const parts: string[] = [];
  if (h.ctrl) parts.push(isMac ? '⌘' : 'Ctrl');
  if (h.alt) parts.push('Alt');
  if (h.shift) parts.push('Shift');
  parts.push(h.key.length === 1 ? h.key.toUpperCase() : h.key);
  return parts.join('+');
}

/** keydown 事件是否命中某命令（ctrl 同时接受 metaKey）。 */
export function matchHotkey(e: KeyboardEvent, id: CommandId): boolean {
  const h = HOTKEYS[id];
  if (!h) return false;
  const mod = h.ctrl ? (e.ctrlKey || e.metaKey) : !e.ctrlKey && !e.metaKey;
  if (!mod) return false;
  if (!!h.shift !== e.shiftKey) return false;
  if (!!h.alt !== e.altKey) return false;
  return e.key.toLowerCase() === h.key.toLowerCase();
}

/** 需要遍历全局 keydown 的命令顺序（先注册的先判定）。
 *  只绑定 App 原本就处理的键位 + 底部面板 / 设置两个新增项；
 *  Ctrl+R 会让 webview 重载，Alt+F4 由窗口系统处理，均不在此绑定。 */
export const GLOBAL_HOTKEY_IDS: readonly CommandId[] = [
  'quick-switcher', 'command-palette', 'save', 'new-note',
  'toggle-focus-mode', 'toggle-typewriter-mode', 'toggle-bottom-dock', 'settings',
];
