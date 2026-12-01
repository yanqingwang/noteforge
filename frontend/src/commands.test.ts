/**
 * 快捷键单一真源（commands.ts）的边界行为：
 * 修饰键匹配、菜单文案、注册表自洽性。
 * 这些是「菜单上写着 Ctrl+X、实际按了没反应」这类问题的守门测试。
 */
import { describe, it, expect } from "vitest";
import { HOTKEYS, COMMAND_NAMES, GLOBAL_HOTKEY_IDS, hotkeyLabel, matchHotkey, type CommandId } from "./commands";

function key(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent("keydown", init);
}

describe("commands", () => {
  it("Ctrl+O 命中快速切换器，大小写不敏感", () => {
    expect(matchHotkey(key({ key: "o", ctrlKey: true }), "quick-switcher")).toBe(true);
    expect(matchHotkey(key({ key: "O", ctrlKey: true }), "quick-switcher")).toBe(true);
    expect(matchHotkey(key({ key: "o" }), "quick-switcher")).toBe(false);
  });

  it("mac 的 metaKey 与 Ctrl 等价", () => {
    expect(matchHotkey(key({ key: "p", metaKey: true }), "command-palette")).toBe(true);
    expect(matchHotkey(key({ key: "p", metaKey: true }), "quick-switcher")).toBe(false);
  });

  it("Shift 修饰不匹配时不会误触", () => {
    // 焦点模式需要 Ctrl+Shift+F
    expect(matchHotkey(key({ key: "f", ctrlKey: true }), "toggle-focus-mode")).toBe(false);
    expect(matchHotkey(key({ key: "f", ctrlKey: true, shiftKey: true }), "toggle-focus-mode")).toBe(true);
    // Ctrl+Shift+F 不应被别的命令顺手接走
    expect(matchHotkey(key({ key: "f", ctrlKey: true, shiftKey: true }), "quick-switcher")).toBe(false);
  });

  it("底部面板与设置的键位互相独立", () => {
    expect(matchHotkey(key({ key: "j", ctrlKey: true }), "toggle-bottom-dock")).toBe(true);
    expect(matchHotkey(key({ key: ",", ctrlKey: true }), "settings")).toBe(true);
    expect(matchHotkey(key({ key: "j", ctrlKey: true }), "quick-switcher")).toBe(false);
    expect(matchHotkey(key({ key: ",", ctrlKey: true }), "command-palette")).toBe(false);
  });

  it("没有键位的命令永不命中、也不显示快捷键文案", () => {
    expect(matchHotkey(key({ key: "o", ctrlKey: true }), "open-vault")).toBe(false);
    expect(hotkeyLabel("open-vault")).toBeUndefined();
  });

  it("菜单文案按修饰键顺序拼接", () => {
    expect(hotkeyLabel("quick-switcher")).toBe("Ctrl+O");
    expect(hotkeyLabel("toggle-focus-mode")).toBe("Ctrl+Shift+F");
    expect(hotkeyLabel("quit")).toBe("Alt+F4");
  });

  it("全局绑定表里的命令必须定义了键位（否则永不触发）", () => {
    for (const id of GLOBAL_HOTKEY_IDS) {
      expect(HOTKEYS[id], `${id} 缺少键位定义`).toBeDefined();
    }
  });

  it("每个命令都有显示名", () => {
    for (const id of Object.keys(COMMAND_NAMES) as CommandId[]) {
      expect(COMMAND_NAMES[id].trim().length, `${id} 缺少显示名`).toBeGreaterThan(0);
    }
  });

  it("命令表与显示名表一一对应", () => {
    const hotkeyIds = Object.keys(HOTKEYS).sort();
    const nameIds = Object.keys(COMMAND_NAMES).sort();
    expect(hotkeyIds).toEqual(nameIds);
  });
});
