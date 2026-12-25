/**
 * 即输即显的表格测试（jsdom）：
 *  - 整表渲染成真 <table>，对齐行 | --- | 与管道符永远不出现；
 *  - 格内直接编辑：输入实时写回源码行，结构（管道/对齐行）不变；
 *  - 中文输入法组合期间不写回，组合结束提交；
 *  - Tab / Shift-Tab / Enter 格间移动，末格 Tab 自动加行；
 *  - 撤销单元格输入不会破坏表格结构。
 */
import { describe, it, expect, beforeEach } from "vitest";
import { EditorView } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { markdown } from "@codemirror/lang-markdown";
import { GFM } from "@lezer/markdown";
import { nfExtensions } from "./extensions";
import { cellTextToSource, inlineMdToHtml, buildTableLine, liveGridAt, domToMarkdown, estimateColWidths, fitColWidths } from "./liveTable";
import { insertRow } from "./tableEdit";

const TABLE = [
  "| 平台 | 入口 | 用途 |",
  "| --- | :---: | ---: |",
  "| 微信云托管 | cloud.weixin.qq.com | fde-jobs 后端 |",
  "| 云开发 | tcb.cloud.tencent.com | 验证环境 |",
].join("\n");

// 每个用例都在干净的 document 上跑（否则会查到上一个用例残留的表格）
let live: EditorView[] = [];
beforeEach(() => {
  live.forEach(v => v.destroy());
  live = [];
  document.body.innerHTML = "";
});

function makeView(doc: string) {
  // 清掉上一个用例残留的视图 DOM（jsdom 不会自动回收）
  live.forEach(v => v.destroy());
  live = [];
  document.body.innerHTML = "";
  const v = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      extensions: [
        markdown({ extensions: [GFM] }),
        ...nfExtensions({ live: true, lineNumbers: false, getFiles: () => [] }),
      ],
    }),
  });
  live.push(v);
  return v;
}

/** 取当前视图里的单元格（用视图自己的 DOM，避免选到其他用例残留的表） */
function cell(r: number, c: number, view?: EditorView): HTMLTableCellElement {
  const scope: ParentNode = view ? view.dom : document;
  const wrap = scope.querySelector<HTMLElement>(".lp-live-table");
  expect(wrap).toBeTruthy();
  const el = wrap!.querySelector<HTMLTableCellElement>(
    `[data-cell-row="${r}"][data-cell-col="${c}"]`);
  expect(el).toBeTruthy();
  return el!;
}

/** 模拟在格里打字：改 DOM 文本并派发 input 事件 */
function type(el: HTMLElement, text: string) {
  el.textContent = text;
  el.dispatchEvent(new InputEvent("input", { bubbles: true }));
}

function key(el: HTMLElement, k: string, shift = false) {
  const e = new KeyboardEvent("keydown", { key: k, shiftKey: shift, bubbles: true, cancelable: true });
  el.dispatchEvent(e);
  return e;
}

describe("live 模式表格渲染", () => {
  it("整张表格渲染成真 <table>，含表头与列对齐", () => {
    const view = makeView("段落\n\n" + TABLE);
    view.dispatch({ selection: { anchor: 1 } });
    const table = document.querySelector(".lp-live-table table")!;
    expect(table.querySelectorAll("thead th").length).toBe(3);
    expect(table.querySelectorAll("tbody tr").length).toBe(2);
    expect([...table.querySelectorAll("thead th")].map(th => th.getAttribute("data-align")))
      .toEqual(["left", "center", "right"]);
    expect(table.textContent).not.toContain("---");
    expect(view.state.doc.toString()).toContain("| 微信云托管 | cloud.weixin.qq.com | fde-jobs 后端 |");
    view.destroy();
  });

  it("每个单元格都可直接编辑（contenteditable）", () => {
    const view = makeView(TABLE);
    expect(cell(0, 0, view).getAttribute("contenteditable")).toBe("true");
    expect(cell(2, 2, view).getAttribute("contenteditable")).toBe("true");
    view.destroy();
  });

  it("光标进入表格后仍保持 <table> 外观（不再退回源码）", () => {
    const view = makeView("段落\n\n" + TABLE);
    view.dispatch({ selection: { anchor: view.state.doc.line(3).from + 4 } });
    const table = document.querySelector(".lp-live-table table")!;
    expect(table).toBeTruthy();
    expect(table.textContent).not.toContain("---");
    view.destroy();
  });

  it("表格位于文档第一行时也渲染成 <table>", () => {
    const view = makeView(TABLE);
    expect(document.querySelector(".lp-live-table table")).toBeTruthy();
    view.destroy();
  });

  it("格内输入实时写回源码，表格结构不变", () => {
    const view = makeView(TABLE);
    type(cell(2, 0, view), "腾讯云开发");
    const doc = view.state.doc;
    const rows = doc.toString().split("\n");
    // 写回的是被编辑的那一行（DOM 第 2 行 ↔ 文档第 4 行）
    expect(doc.line(4).text).toBe("| 腾讯云开发 | tcb.cloud.tencent.com | 验证环境 |");
    expect(rows[1]).toBe("| --- | :---: | ---: |");
    expect(rows[2]).toBe("| 微信云托管 | cloud.weixin.qq.com | fde-jobs 后端 |");
    view.destroy();
  });

  it("格内输入 `|` 会转义，不会把表格拆坏", () => {
    const view = makeView(TABLE);
    type(cell(2, 0, view), "a | b");
    expect(view.state.doc.toString()).toContain("| a \\| b |");
    // 管道数量不变：首尾 2 + 中间 2
    const line = view.state.doc.line(3).text;
    expect(line.match(/\|/g)!.length).toBe(4);
    view.destroy();
  });

  it("中文输入法组合期间不写回，组合结束才提交", () => {
    const view = makeView(TABLE);
    const el = cell(2, 0, view);
    el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    el.textContent = "腾";
    el.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
    expect(view.state.doc.line(4).text).toContain("云开发");
    el.textContent = "腾讯";
    el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "腾讯" }));
    expect(view.state.doc.line(4).text).toContain("| 腾讯 |");
    view.destroy();
  });

  it("Tab 移到下一格，Shift-Tab 回到上一格", () => {
    const view = makeView(TABLE);
    const e = key(cell(2, 0, view), "Tab");
    expect(e.defaultPrevented).toBe(true);
    expect((document.activeElement as HTMLElement | null)?.dataset.cellCol).toBe("1");
    key(document.activeElement as HTMLElement, "Tab", true);
    expect((document.activeElement as HTMLElement | null)?.dataset.cellCol).toBe("0");
    view.destroy();
  });

  it("末格 Tab 自动新增一行并进入新行首格", async () => {
    const view = makeView(TABLE);
    key(cell(2, 2, view), "Tab");
    expect(view.state.doc.toString().split("\n").filter(l => l.startsWith("|")).length).toBe(5);
    await new Promise(r => setTimeout(r, 0));
    expect(document.querySelectorAll(".lp-live-table tbody tr").length).toBe(3);
    expect((document.activeElement as HTMLElement | null)?.dataset.cellRow).toBe("3");
    view.destroy();
  });

  it("Enter 移到下一行同列", async () => {
    const view = makeView(TABLE);
    key(cell(2, 1, view), "Enter");
    await new Promise(r => setTimeout(r, 0));
    const a = document.activeElement as HTMLElement | null;
    expect(a?.dataset.cellRow).toBe("3");
    expect(a?.dataset.cellCol).toBe("1");
    view.destroy();
  });

  it("外部改表格后 widget 随之更新（行列变化重绘）", () => {
    const view = makeView(TABLE);
    const last = view.state.doc.line(4);
    view.dispatch({ changes: { from: last.to, insert: "\n| 新行 | x | y |" } });
    expect(document.querySelectorAll(".lp-live-table tbody tr").length).toBe(3);
    expect(document.querySelector(".lp-live-table")!.textContent).toContain("新行");
    view.destroy();
  });

  it("工具条按正在编辑的格插行（源码光标固定在表头行时也不能插错位置）", async () => {
    const view = makeView(TABLE);
    // 点最后一行的中间格（按格中心，避开右侧 4px 的拖宽热区）
    const el = cell(2, 1, view);
    const rect = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent("mousedown", {
      bubbles: true, cancelable: true, clientX: rect.left + 2, clientY: rect.top + 2,
    }));
    await new Promise(r => setTimeout(r, 0));
    expect(el.isConnected).toBe(true);
    // 光标（编辑器侧）此时停在表头行：行列号必须取「正在编辑的格」
    const grid = liveGridAt(view);
    expect(grid).toEqual({ row: 2, col: 1 });
    // 工具条「＋行↓」= 表格下方：在中间行编辑时也落到末行之后
    insertRow(view, "below", { row: 3, col: 1 });
    const rows = view.state.doc.toString().split("\n").filter(l => l.startsWith("|"));
    expect(rows.length).toBe(5);
    expect(rows[3]).toBe("| 云开发 | tcb.cloud.tencent.com | 验证环境 |");
    expect(rows[4]).toBe("|  |  |  |");
    view.destroy();
  });

  it("多行粘贴：末列起粘贴自动加行且逐行写对（先加行后写回曾整体错位）", () => {
    const view = makeView(TABLE);
    const el = cell(2, 2, view);
    // jsdom 的 preventDefault 会拦掉 mousedown 的默认聚焦：直接聚焦 + 派发 focusin
    el.focus();
    el.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    // jsdom 没有 DataTransfer：给个只有 getData 的最小桩
    const dt = { getData: () => "x1\nx2\ny|z" } as unknown as DataTransfer;
    // jsdom 也没有 ClipboardEvent：用普通 Event 挂上 clipboardData
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: dt });
    el.dispatchEvent(paste);
    const rows = view.state.doc.toString().split("\n").filter(l => l.startsWith("|"));
    expect(rows[1]).toBe("| --- | :---: | ---: |");
    expect(rows[3]).toBe("| 云开发 | tcb.cloud.tencent.com | x1 |");
    expect(rows[4]).toBe("|  |  | x2 |");
    expect(rows[5]).toBe("|  |  | y\\|z |");
    view.destroy();
  });
});

describe("表格源码工具", () => {
  it("cellTextToSource 转义竖线、换行变空格", () => {
    expect(cellTextToSource("a|b\nc")).toBe("a\\|b c");
  });

  it("buildTableLine 保留首尾竖线与缩进", () => {
    expect(buildTableLine("| a | b |", ["x", "y"])).toBe("| x | y |");
    expect(buildTableLine("  | a | b", ["x", "y"])).toBe("  | x | y");
  });

  it("inlineMdToHtml 渲染常用行内格式并转义 HTML", () => {
    expect(inlineMdToHtml("**粗** *斜* `c` <x>"))
      .toBe("<strong>粗</strong> <em>斜</em> <code class=\"lp-inline-code\">c</code> &lt;x&gt;");
    expect(inlineMdToHtml("[a](u)")).toBe("<a class=\"lp-link\" href=\"u\">a</a>");
  });

  it("domToMarkdown 把渲染态 DOM 还原成源码（格内编辑不破坏格式）", () => {
    const box = document.createElement("div");
    box.innerHTML = inlineMdToHtml("**粗** *斜* `c` ~~删~~ ==高== [链](https://e.com)");
    expect(domToMarkdown(box)).toBe("**粗** *斜* `c` ~~删~~ ==高== [链](https://e.com)");
    // 纯文本原样返回；嵌套加粗无法安全还原时返回 null（调用方退回纯文本）
    box.innerHTML = "普通文字";
    expect(domToMarkdown(box)).toBe("普通文字");
    box.innerHTML = "<strong>a<strong>b</strong></strong>";
    expect(domToMarkdown(box)).toBeNull();
  });

  it("estimateColWidths：短内容整段放一行，中文按全角宽度计", () => {
    const w = estimateColWidths([["目标", "可靠性"], ["多平台岗位采集", "A"]]);
    // 首列 7 个汉字 ≈ 14 单位；比英文同长度的列宽
    expect(w[0]).toBeGreaterThan(w[1]);
    // 首列宽度足够放下最长那段（不折成「LinkedI/n」）
    expect(w[0]).toBeGreaterThanOrEqual(7 * 7.6);
  });

  it("estimateColWidths：长段落按目标行数折行，不会把单段撑到极宽", () => {
    const long = "用户协议明确禁止自动化抓取；公开数据抓取在美国不构成未授权访问，但违反合同仍可被追究";
    const short = "LinkedIn";
    const w = estimateColWidths([[short, long]]);
    // 长段落的列宽远小于「整段一行」的宽度
    expect(w[1]).toBeLessThan(long.length * 7.6);
    // 也不至于挤成很多行：约为内容总量 ÷ 目标行数（约 14 个汉字一行）
    expect(w[1]).toBeGreaterThan(200);
  });

  it("fitColWidths：按比例铺满可用宽度，余量补给最宽列", () => {
    const out = fitColWidths([100, 300], 800);
    expect(out.reduce((a, b) => a + b, 0)).toBe(800);
    expect(out[1]).toBeGreaterThan(out[0]);
    // 估算总和已超过可用宽度：原样返回，交给外层横向滚动
    expect(fitColWidths([500, 600], 800)).toEqual([500, 600]);
  });
});
