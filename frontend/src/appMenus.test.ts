/**
 * 菜单数据（appMenus.ts）的结构与动作绑定。
 * 菜单是纯数据：改错一个 action 会让按钮点不动，这里把结构和回调都钉住。
 */
import { describe, it, expect, vi } from "vitest";
import type { MenuItem } from "./components/DropdownMenu";
import { buildMenus, type MenuContext } from "./appMenus";

function ctx(over: Partial<MenuContext> = {}): MenuContext {
  return {
    theme: "light",
    focusMode: false,
    typewriterMode: false,
    bottomDockVisible: false,
    browse: vi.fn(),
    newNote: vi.fn(),
    saveNote: vi.fn(),
    vaultStats: vi.fn(),
    copySelection: vi.fn(),
    generateTestVault: vi.fn(),
    setMode: vi.fn(),
    toggleSidebar: vi.fn(),
    showSidebar: vi.fn(),
    toggleTheme: vi.fn(),
    toggleFocusMode: vi.fn(),
    toggleTypewriterMode: vi.fn(),
    toggleBottomDock: vi.fn(),
    openQuickSwitcher: vi.fn(),
    openCommandPalette: vi.fn(),
    openSettings: vi.fn(),
    openAbout: vi.fn(),
    quit: vi.fn(),
    ...over,
  };
}

function label(items: MenuItem[], text: string): MenuItem | undefined {
  return items.find(i => i.label?.includes(text));
}
describe("buildMenus", () => {
  it("产出六组菜单", () => {
    const m = buildMenus(ctx());
    expect(m.file.length).toBeGreaterThan(0);
    expect(m.edit.length).toBeGreaterThan(0);
    expect(m.view.length).toBeGreaterThan(0);
    expect(m.tools.length).toBeGreaterThan(0);
    expect(m.help.length).toBeGreaterThan(0);
    expect(m.quickActions.length).toBeGreaterThan(0);
  });

  it("文件菜单的动作接到上下文回调", () => {
    const c = ctx();
    const m = buildMenus(c);
    label(m.file, "打开 Vault")?.action?.();
    label(m.file, "新建笔记")?.action?.();
    label(m.file, "保存")?.action?.();
    label(m.file, "退出")?.action?.();
    expect(c.browse).toHaveBeenCalled();
    expect(c.newNote).toHaveBeenCalled();
    expect(c.saveNote).toHaveBeenCalled();
    expect(c.quit).toHaveBeenCalled();
  });

  it("视图菜单切主题时文案跟着变", () => {
    const light = buildMenus(ctx({ theme: "light" }));
    const dark = buildMenus(ctx({ theme: "dark" }));
    expect(light.view.find(i => i.label?.includes("切换暗色主题"))).toBeTruthy();
    expect(dark.view.find(i => i.label?.includes("切换亮色主题"))).toBeTruthy();
  });

  it("底部面板菜单项带 Ctrl+J 且勾选状态跟随", () => {
    const off = buildMenus(ctx({ bottomDockVisible: false }));
    const on = buildMenus(ctx({ bottomDockVisible: true }));
    expect(label(off.view, "底部面板")?.shortcut).toBe("Ctrl+J");
    expect(label(off.view, "底部面板")?.label?.startsWith("✓ ")).toBe(false);
    expect(label(on.view, "底部面板")?.label?.startsWith("✓ ")).toBe(true);
  });

  it("视图模式菜单把四种模式都接上 setMode", () => {
    const c = ctx();
    const m = buildMenus(c);
    label(m.view, "源码模式")?.action?.();
    label(m.view, "分栏模式")?.action?.();
    label(m.view, "即输即显")?.action?.();
    label(m.view, "预览模式")?.action?.();
    expect(c.setMode).toHaveBeenNthCalledWith(1, "source");
    expect(c.setMode).toHaveBeenNthCalledWith(2, "split");
    expect(c.setMode).toHaveBeenNthCalledWith(3, "live");
    expect(c.setMode).toHaveBeenNthCalledWith(4, "preview");
  });

  it("侧栏菜单能切到文件 / 大纲", () => {
    const c = ctx();
    const m = buildMenus(c);
    label(m.view, "侧栏：文件")?.action?.();
    label(m.view, "侧栏：大纲")?.action?.();
    expect(c.showSidebar).toHaveBeenNthCalledWith(1, "files");
    expect(c.showSidebar).toHaveBeenNthCalledWith(2, "outline");
  });

  it("工具与帮助菜单接到对应回调", () => {
    const c = ctx();
    const m = buildMenus(c);
    label(m.tools, "设置")?.action?.();
    label(m.tools, "生成测试库")?.action?.();
    label(m.tools, "Vault 统计")?.action?.();
    label(m.help, "关于 NoteForge")?.action?.();
    expect(c.openSettings).toHaveBeenCalled();
    expect(c.generateTestVault).toHaveBeenCalled();
    expect(c.vaultStats).toHaveBeenCalled();
    expect(c.openAbout).toHaveBeenCalled();
  });

  it("编辑菜单的复制接到 copySelection", () => {
    const c = ctx();
    const m = buildMenus(c);
    label(m.edit, "复制")?.action?.();
    expect(c.copySelection).toHaveBeenCalled();
  });

  it("分隔线不带动作，未实现项标记为禁用", () => {
    const m = buildMenus(ctx());
    for (const items of Object.values(m)) {
      for (const it of items) {
        expect(Boolean(it.divider && it.action), "分隔线不能带 action").toBe(false);
        expect(Boolean(it.divider && it.label), "分隔线不能带 label").toBe(false);
      }
    }
    expect(label(m.edit, "撤销")?.disabled).toBe(true);
    expect(label(m.file, "导出为 PDF")?.disabled).toBe(true);
  });

  it("有 label 的项必须有 action 或 disabled（不能是死项）", () => {
    const m = buildMenus(ctx());
    for (const items of Object.values(m)) {
      for (const it of items) {
        if (!it.label) continue;
        expect(!!it.action || it.disabled === true, `${it.label} 是死项`).toBe(true);
      }
    }
  });
});
