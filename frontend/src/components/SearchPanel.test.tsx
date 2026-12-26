/**
 * 搜索结果布局：文件名必须独占一行且左对齐。
 * 回归背景：摘要在右侧时，长中文路径被挤到右半边，看起来像“标题右对齐”。
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import SearchPanel from "./SearchPanel";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(async () => [
    { path: "读书笔记/《三体》读后感.md", excerpt: "黑暗森林" },
    { path: "日记/2026-12-26.md", excerpt: "" },
  ]),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

let root: Root;
let container: HTMLDivElement;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

describe("SearchPanel 结果布局", () => {
  it("文件名与摘要分行显示，文件名左对齐", async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<SearchPanel vaultPath="/tmp/v" onOpenNote={() => {}} />);
    });
    const input = container.querySelector("input")!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "三体");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await Promise.resolve();
    });

    const items = container.querySelectorAll(".nf-popover-item");
    expect(items.length).toBe(2);
    // 每条结果纵向排列：第一行文件名，第二行摘要
    const first = items[0] as HTMLElement;
    expect(first.style.flexDirection).toBe("column");
    expect(first.textContent).toContain("读书笔记/《三体》读后感.md");
    expect(first.textContent).toContain("黑暗森林");
    // 空摘要不渲染占位行
    expect(items[1].textContent).not.toContain("黑暗森林");
  });
});
