/**
 * 底部 dock 组件测试：页签渲染与切换、关闭回调、按页签渲染对应面板。
 */
import { describe, it, expect, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ReactElement } from "react";
import BottomDock from "./BottomDock";

let container: HTMLDivElement;
let root: Root;

function render(el: ReactElement) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root.render(el); });
}

afterEach(() => {
  try { act(() => root.unmount()); } catch { /* 已卸载 */ }
  container?.remove();
});

function props(over: Partial<React.ComponentProps<typeof BottomDock>> = {}) {
  return {
    tab: "search" as const,
    onTabChange: () => {},
    onClose: () => {},
    height: 200,
    onResize: () => {},
    onResizeEnd: () => {},
    vaultPath: "/vault",
    activeFile: null,
    outlineItems: [],
    tags: [],
    dark: false,
    onOpenNote: () => {},
    onRefreshTags: () => {},
    ...over,
  };
}

function tabs(): HTMLElement[] {
  return Array.from(container.querySelectorAll(".nf-dock-tab")) as HTMLElement[];
}

describe("BottomDock", () => {
  it("渲染三个页签并标记当前页签", () => {
    render(<BottomDock {...props({ tab: "outline" })} />);
    expect(tabs().map(t => t.textContent)).toEqual(["搜索", "大纲", "标签"]);
    expect(tabs()[1].dataset.active).toBe("true");
    expect(tabs()[0].dataset.active).toBe("false");
  });

  it("点击页签回调 onTabChange", () => {
    const seen: string[] = [];
    render(<BottomDock {...props({ onTabChange: t => seen.push(t) })} />);
    act(() => { tabs()[2].click(); });
    expect(seen).toEqual(["tags"]);
  });

  it("关闭按钮回调 onClose", () => {
    let closed = 0;
    render(<BottomDock {...props({ onClose: () => { closed += 1; } })} />);
    const btn = container.querySelector(".nf-pane-close") as HTMLElement;
    act(() => { btn.click(); });
    expect(closed).toBe(1);
  });

  it("按当前页签渲染对应面板", () => {
    render(<BottomDock {...props({ tab: "tags", tags: [{ tag: "AI", count: 2, files: ["a.md"] }] })} />);
    expect(container.textContent || "").toContain("AI");
  });

  it("搜索页签渲染搜索输入框", () => {
    render(<BottomDock {...props({ tab: "search" })} />);
    const input = container.querySelector("input") as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(input.placeholder).toContain("搜索");
  });
});
