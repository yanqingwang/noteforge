/**
 * 编辑器主题（extensions.ts 的调色板表）：锁住亮/暗两套关键色。
 * 配色改动必须是有意的，否则这里会红。
 */
import { describe, it, expect } from "vitest";
import { lpThemeStyles } from "./extensions";

type Styles = Record<string, Record<string, unknown>>;
const light = lpThemeStyles(false) as unknown as Styles;
const dark = lpThemeStyles(true) as unknown as Styles;

describe("编辑器主题调色板", () => {
  it("亮色主题用 GitHub 风格底色", () => {
    expect(light["&"].backgroundColor).toBe("#fefefe");
    expect(light["&"].color).toBe("#24292f");
    expect(light[".cm-gutters"].backgroundColor).toBe("#fafafa");
  });

  it("暗色主题用深底浅字", () => {
    expect(dark["&"].backgroundColor).toBe("#1e1e1e");
    expect(dark["&"].color).toBe("#d4d4d4");
    expect(dark[".cm-gutters"].backgroundColor).toBe("#252526");
  });

  it("亮暗两套取值不同（不是同一个值被复用）", () => {
    expect(light["&"].backgroundColor).not.toBe(dark["&"].backgroundColor);
    expect(light[".lp-link"].color).not.toBe(dark[".lp-link"].color);
  });

  it("选区高亮保留 !important（否则被 CM 默认样式盖掉）", () => {
    expect(String(light[".cm-selectionBackground"].backgroundColor)).toContain("!important");
    expect(String(dark[".cm-selectionBackground"].backgroundColor)).toContain("!important");
  });

  it("表格 / 引用 / 分隔线的边框色两套都有定义", () => {
    for (const t of [light, dark]) {
      expect(String(t[".lp-quote"].borderLeft)).toMatch(/^3px solid #/);
      expect(String(t[".lp-hr"].borderTop)).toMatch(/^1px solid #/);
      expect(String(t[".lp-live-table th, .lp-live-table td"].border)).toMatch(/^1px solid #/);
    }
  });
});
