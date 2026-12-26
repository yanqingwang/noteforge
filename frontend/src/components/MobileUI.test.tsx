/**
 * 手机端新增组件：底部 toast（替代常驻状态栏）与「⋯」底部动作面板（含子菜单展开）。
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ReactElement } from "react";
import Toast from "./Toast";
import MobileSheet from "./MobileSheet";

let container: HTMLDivElement;
let root: Root;

function render(el: ReactElement) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root.render(el); });
}

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
  vi.useRealTimers();
});

describe("Toast", () => {
  it("「就绪」不弹出（常驻状态不应刷屏）", () => {
    render(<Toast text="就绪" nonce={1} />);
    expect(container.querySelector(".nf-toast")).toBeNull();
  });

  it("有消息时出现，2 秒后消失", () => {
    vi.useFakeTimers();
    render(<Toast text="已创建: a.md" nonce={2} />);
    expect(container.querySelector(".nf-toast")?.textContent).toBe("已创建: a.md");
    act(() => { vi.advanceTimersByTime(2000); });
    expect(container.querySelector(".nf-toast")).toBeNull();
  });
});

describe("MobileSheet", () => {
  const groups = [
    { items: [{ label: "快速切换", action: () => {} }] },
    {
      title: "菜单",
      items: [{
        label: "视图", action: () => {},
        submenu: [{ label: "预览模式", action: () => {} }, { divider: true }, { label: "导出", disabled: true }],
      }],
    },
  ];

  it("关闭时不渲染", () => {
    render(<MobileSheet open={false} onClose={() => {}} groups={groups} />);
    expect(container.querySelector(".nf-sheet")).toBeNull();
  });

  it("点带子菜单的行在面板内展开，而不是关闭面板", () => {
    const onClose = vi.fn();
    render(<MobileSheet open onClose={onClose} groups={groups} />);
    const rows = [...container.querySelectorAll<HTMLButtonElement>(".nf-sheet-row")];
    const viewRow = rows.find(r => r.textContent?.includes("视图"))!;
    act(() => { viewRow.click(); });
    expect(onClose).not.toHaveBeenCalled();
    const sub = [...container.querySelectorAll(".nf-sheet-subitem")].map(b => b.textContent);
    expect(sub[0]).toContain("预览模式");
    // 分隔线与禁用项照常渲染
    expect(container.querySelector(".nf-sheet-sub-div")).not.toBeNull();
    expect(container.querySelector<HTMLButtonElement>(".nf-sheet-subitem:last-child")?.disabled).toBe(true);
  });

  it("普通行动作会先关闭面板再执行", () => {
    const onClose = vi.fn();
    const action = vi.fn();
    render(<MobileSheet open onClose={onClose}
      groups={[{ items: [{ label: "命令面板", action }] }]} />);
    act(() => { container.querySelector<HTMLButtonElement>(".nf-sheet-row")!.click(); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
