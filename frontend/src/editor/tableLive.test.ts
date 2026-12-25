/**
 * 即输即显的表格渲染测试（jsdom）：
 *  - 整张表格渲染成真正的 <table>（按列自适应宽度、按对齐行声明对齐），
 *    不再是一行行横向对齐不了的裸管道符；
 *  - 对齐行 | --- | 不作为可见行出现；
 *  - 文档内容保持不变；光标进出表格时表格始终保持 <table> 外观。
 */
import { describe, it, expect } from "vitest";
import { EditorView } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { markdown } from "@codemirror/lang-markdown";
import { GFM } from "@lezer/markdown";
import { nfExtensions } from "./extensions";

const TABLE = [
  "| 平台 | 入口 | 用途 |",
  "| --- | :---: | ---: |",
  "| 微信云托管 | cloud.weixin.qq.com | fde-jobs 后端 |",
  "| 云开发 | tcb.cloud.tencent.com | 验证环境 |",
].join("\n");

function makeView(doc: string) {
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      extensions: [
        markdown({ extensions: [GFM] }),
        ...nfExtensions({ live: true, lineNumbers: false, getFiles: () => [] }),
      ],
    }),
  });
  return view;
}

describe("live 模式表格渲染", () => {
  it("整张表格渲染成真 <table>，含表头与列对齐", () => {
    const view = makeView("段落\n\n" + TABLE);
    view.dispatch({ selection: { anchor: 1 } });
    const table = document.querySelector(".lp-live-table table");
    expect(table).toBeTruthy();
    expect(table!.querySelectorAll("thead th").length).toBe(3);
    expect(table!.querySelectorAll("tbody tr").length).toBe(2);
    expect(table!.querySelectorAll("tbody td").length).toBe(6);
    expect([...table!.querySelectorAll("thead th")].map(th => th.getAttribute("data-align")))
      .toEqual(["left", "center", "right"]);
    expect(table!.textContent).not.toContain("---");
    expect(document.querySelectorAll(".lp-trow").length).toBe(0);
    expect(view.state.doc.toString()).toContain("| 微信云托管 | cloud.weixin.qq.com | fde-jobs 后端 |");
    view.destroy();
  });

  it("光标进入表格后仍保持 <table> 外观（不再退回源码）", () => {
    const view = makeView("段落\n\n" + TABLE);
    const tableFrom = view.state.doc.line(3).from;
    view.dispatch({ selection: { anchor: tableFrom + 4 } });
    expect(document.querySelector(".lp-live-table table")).toBeTruthy();
    expect(document.querySelectorAll(".lp-trow").length).toBe(0);
    expect(document.querySelector(".lp-live-table table")!.textContent).not.toContain("---");
    view.destroy();
  });

  it("表格位于文档第一行时也渲染成 <table>", () => {
    const view = makeView(TABLE);
    expect(view.state.selection.main.head).toBe(0);
    expect(document.querySelector(".lp-live-table table")).toBeTruthy();
    expect(document.querySelectorAll(".lp-trow").length).toBe(0);
    view.destroy();
  });

  it("转义竖线不会把单元格拆错", () => {
    const escaped = "段落\n\n" + ["| A | B |", "| --- | --- |", "| a \\| b | c |"].join("\n");
    const view = makeView(escaped);
    const cells = document.querySelectorAll(".lp-live-table tbody td");
    expect(cells[0].textContent).toBe("a | b");
    expect(cells[1].textContent).toBe("c");
    view.destroy();
  });

  it("在单元格里改数据后文档同步更新（结构不变）", () => {
    const view = makeView(TABLE);
    const cell = view.state.doc.line(4);          // | 云开发 | tcb... | ... |
    const idx = cell.text.indexOf("云开发");
    expect(idx).toBeGreaterThan(-1);
    view.dispatch({ changes: { from: cell.from + idx, to: cell.from + idx + 3, insert: "腾讯云开发" } });
    expect(view.state.doc.toString()).toContain("| 腾讯云开发 |");
    // 管道符数量不变（表格结构没被破坏）
    expect((cell.text.match(/\|/g) || []).length).toBe(4);
    view.destroy();
  });

  it("含转义竖线 \\| 的单元格不会被拆错", () => {
    const view = makeView(["| A | B |", "| --- | --- |", "| a \\| b | c |"].join("\n"));
    expect(() => view.dispatch({ selection: { anchor: 1 } })).not.toThrow();
    expect(view.state.doc.toString()).toContain("a \\| b");
    view.destroy();
  });
});
