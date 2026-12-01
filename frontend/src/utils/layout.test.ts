/**
 * 布局计算工具（utils/layout.ts）：面板尺寸夹取与活动标签页定位。
 */
import { describe, it, expect } from "vitest";
import { clampWidth, clampHeight, findActivePath } from "./layout";

describe("layout", () => {
  it("宽度夹取到区间内", () => {
    expect(clampWidth(500, 240, 640)).toBe(500);
    expect(clampWidth(100, 240, 640)).toBe(240);
    expect(clampWidth(900, 240, 640)).toBe(640);
  });

  it("非有限值退化为下限", () => {
    expect(clampWidth(NaN, 240, 640)).toBe(240);
    expect(clampHeight(Infinity)).toBe(120);
    expect(clampHeight(NaN)).toBe(120);
  });

  it("底部 dock 高度夹取在 120–480", () => {
    expect(clampHeight(200)).toBe(200);
    expect(clampHeight(50)).toBe(120);
    expect(clampHeight(9999)).toBe(480);
  });

  it("findActivePath 命中当前激活标签页的路径", () => {
    const tree = {
      tabs: [{ view: { path: "a.md" } }, { view: { path: "b.md" } }],
      activeIndex: 1,
    };
    expect(findActivePath(tree)).toBe("b.md");
  });

  it("findActivePath 递归子节点", () => {
    const tree = { children: [{ tabs: [{ view: { path: "deep/note.md" } }] }] };
    expect(findActivePath(tree)).toBe("deep/note.md");
  });

  it("findActivePath 对空树返回 null", () => {
    expect(findActivePath(null)).toBeNull();
    expect(findActivePath(undefined)).toBeNull();
    expect(findActivePath({})).toBeNull();
    expect(findActivePath({ tabs: [] })).toBeNull();
    expect(findActivePath({ tabs: [{ view: {} }] })).toBeNull();
  });
});
