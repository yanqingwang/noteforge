/**
 * StatusBar：插件加载失败徽标只在实际有错误时出现，且点击能进插件管理。
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ReactElement } from "react";
import StatusBar from "./StatusBar";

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
});

describe("StatusBar 插件错误徽标", () => {
  it("没有插件错误时不显示徽标", () => {
    render(<StatusBar text="就绪" pluginErrors={0} />);
    expect(container.querySelector(".nf-status-error")).toBeNull();
  });

  it("有插件错误时常驻显示徽标并响应点击", () => {
    const onClick = vi.fn();
    render(<StatusBar text="就绪" pluginErrors={2} onPluginErrorsClick={onClick} />);
    const badge = container.querySelector<HTMLButtonElement>(".nf-status-error");
    expect(badge).toBeTruthy();
    expect(badge!.textContent).toContain("2 个插件加载失败");
    act(() => { badge!.click(); });
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
