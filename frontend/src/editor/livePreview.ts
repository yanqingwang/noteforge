/**
 * Live Preview 装饰插件（Typora/MarkText 风格，ED-02）。
 *
 * 规则：非光标所在行隐藏语法标记并渲染样式；光标行回显源码。
 * 语义渲染仍以 comrak 为准绳（preview/split pane），本插件只负责视觉。
 */
import { ViewPlugin, Decoration, WidgetType, EditorView } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import type { DecorationSet, ViewUpdate } from "@codemirror/view";
import { RangeSet } from "@codemirror/state";
import { StateField, type EditorState, type Extension } from "@codemirror/state";
import type { SyntaxNodeRef } from "@lezer/common";
import { highlightCode } from "./highlight";
import { splitWikilink } from "./wikilink";

// ── Widgets ─────────────────────────────────────────────────────────

/** `[[target|alias]]` → 可点击胶囊（点击由文档级 data-note 委托处理） */
class WikilinkWidget extends WidgetType {
  target: string;
  display: string;
  resolved: boolean;
  constructor(target: string, display: string, resolved = true) {
    super();
    this.target = target;
    this.display = display;
    this.resolved = resolved;
  }
  eq(other: WikilinkWidget) {
    return other.target === this.target && other.display === this.display
      && other.resolved === this.resolved;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = this.resolved ? "lp-wikilink" : "lp-wikilink lp-wikilink-missing";
    // data-note 只放文件目标：#标题/^块 与别名不参与文件匹配
    span.setAttribute("data-note", this.target);
    if (!this.resolved) span.title = "未找到该文件";
    span.textContent = this.display;
    return span;
  }
  ignoreEvent() { return false; }
}

type ImageSrcResolver = (rel: string) => Promise<string>;

/** Live Preview 可选注入项。 */
export interface LivePreviewOpts {
  /** wikilink 目标是否存在于 vault */
  resolveLink?: (t: string) => boolean;
  /** 图片 src 解析（data URL / asset URL） */
  resolveImageSrc?: ImageSrcResolver;
}

/** 未注入 resolver 时的兜底：base64 data URL（保持原有行为） */
function defaultImageSrc(rel: string): Promise<string> {
  return import("@tauri-apps/api/core").then(({ invoke }) => invoke<string>("read_file_data", { path: rel }));
}

/** `![[img.png]]` / `![alt](img.png)` → 内联图片预览 */
class EmbedImageWidget extends WidgetType {
  target: string;
  private resolve: ImageSrcResolver;
  constructor(target: string, resolve?: ImageSrcResolver) {
    super();
    this.target = target;
    this.resolve = resolve ?? defaultImageSrc;
  }
  eq(other: EmbedImageWidget) { return other.target === this.target; }
  toDOM(_view: EditorView) {
    const wrap = document.createElement("span");
    wrap.className = "lp-embed-image";
    const img = document.createElement("img");
    img.style.maxWidth = "100%";
    img.style.maxHeight = "220px";
    img.style.borderRadius = "6px";
    img.alt = this.target;
    this.resolve(this.target)
      .then((url) => { img.src = url; })
      .catch(() => { wrap.textContent = `⚠ 未找到附件: ${this.target}`; });
    wrap.appendChild(img);
    return wrap;
  }
  ignoreEvent() { return false; }
}

/** `-`/`*`/`+` → `•` 项目符号（非光标行，1 字符替换保持行宽） */
class BulletWidget extends WidgetType {
  eq(other: BulletWidget) { return other instanceof BulletWidget; }
  toDOM() {
    const span = document.createElement("span");
    span.className = "lp-bullet";
    span.textContent = "•";
    return span;
  }
  ignoreEvent() { return false; }
}

/** `---` / `***` → 一条横线（非光标行） */
class HrWidget extends WidgetType {
  eq(other: HrWidget) { return other instanceof HrWidget; }
  toDOM() {
    const span = document.createElement("span");
    span.className = "lp-hr";
    return span;
  }
  ignoreEvent() { return false; }
}

/** `- [ ]` / `- [x]` → 可点击复选框（点击回写文档） */
class TaskCheckboxWidget extends WidgetType {
  checked: boolean;
  from: number;
  to: number;
  constructor(checked: boolean, from: number, to: number) {
    super();
    this.checked = checked;
    this.from = from;
    this.to = to;
  }
  eq(other: TaskCheckboxWidget) { return other.checked === this.checked && other.from === this.from && other.to === this.to; }
  toDOM(view: EditorView) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = this.checked;
    box.className = "lp-task-checkbox";
    box.addEventListener("mousedown", (e) => e.preventDefault());
    box.addEventListener("click", (e) => {
      e.preventDefault();
      view.dispatch({ changes: { from: this.from, to: this.to, insert: this.checked ? "[ ]" : "[x]" } });
    });
    return box;
  }
  ignoreEvent() { return false; }
}

/**
 * 代码块内容 → hljs 高亮。
 * 跨行代码块在 decoration block 中渲染（见 FencedCode 分支）：
 * `part="open"` 输出 <pre>，中间行由 CSS 撑开，`part="close"` 只闭合 </pre>。
 */
class CodeBlockWidget extends WidgetType {
  code: string;
  lang: string;
  part: "whole" | "open" | "close";
  constructor(code: string, lang: string, part: "whole" | "open" | "close" = "whole") {
    super();
    this.code = code;
    this.lang = lang;
    this.part = part;
  }
  eq(other: CodeBlockWidget) {
    return other.code === this.code && other.lang === this.lang && other.part === this.part;
  }
  toDOM() {
    const pre = document.createElement("pre");
    pre.className = "lp-codeblock";
    if (this.part !== "close") {   // "close" 只闭合 </pre>，不重复内容
      const code = document.createElement("code");
      code.innerHTML = highlightCode(this.code, this.lang);
      pre.appendChild(code);
    }
    return pre;
  }
  ignoreEvent() { return false; }
}

// ── Decoration builder ──────────────────────────────────────────────

const wikilinkRe = /\[\[([^\]\n]+?)(?:\|([^\]\n]+))?\]\]/g;
const embedImageRe = /!\[\[([^\]\n]+?)\]\]/g;
const mdImageRe = /!\[([^\]\n]*)\]\(\s*([^)\s]+?)(?:\s+"[^"]*")?\s*\)/g;
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|svg|webp|bmp|ico)$/i;

/** 表格单元格的源码定位信息（点击渲染态单元格时跳到这里编辑） */
interface CellTarget { from: number; to: number }

/** 表格渲染数据：列对齐、每格文本与源码位置 */
interface TableRenderData {
  aligns: Array<"left" | "center" | "right">;
  rows: CellTarget[][];
}

/** 解析表格节点 → 对齐 / 单元格文本 / 源码区间 */
function parseTableNode(state: EditorState, node: SyntaxNodeRef): TableRenderData | null {
  const firstLine = state.doc.lineAt(node.from).number;
  const lastLine = state.doc.lineAt(node.to).number;
  if (lastLine - firstLine < 2) return null;

  const delimLine = state.doc.line(firstLine + 1);
  if (!isDelimRow(delimLine.text)) return null;
  const delimSpans = tableCells(delimLine.text);
  if (!delimSpans) return null;
  const aligns: Array<"left" | "center" | "right"> = delimSpans.map((seg) => {
    const raw = delimLine.text.slice(seg.start, seg.end);
    return raw.startsWith(":") && raw.endsWith(":")
      ? "center" : raw.endsWith(":") ? "right" : "left";
  });

  const rows: CellTarget[][] = [];
  for (let lineNo = firstLine; lineNo <= lastLine; lineNo++) {
    if (lineNo === firstLine + 1) continue;
    const line = state.doc.line(lineNo);
    const spans = tableCells(line.text);
    if (!spans) return null;
    rows.push(spans.map((seg) => ({
      from: line.from + seg.start,
      to: line.from + seg.end,
    })));
  }
  if (!rows.length) return null;
  return { aligns, rows };
}

/** 非光标表格 → 真正的 <table> 块级 widget（按列对齐），点击单元格定位到源码 */
class LiveTableWidget extends WidgetType {
  data: TableRenderData;
  constructor(data: TableRenderData) { super(); this.data = data; }
  eq(other: LiveTableWidget) {
    if (this.data.rows.length !== other.data.rows.length) return false;
    if (this.data.aligns.join() !== other.data.aligns.join()) return false;
    for (let r = 0; r < this.data.rows.length; r++) {
      const a = this.data.rows[r], b = other.data.rows[r];
      if (a.length !== b.length) return false;
      for (let c = 0; c < a.length; c++) {
        if (a[c].from !== b[c].from || a[c].to !== b[c].to) return false;
      }
    }
    return true;
  }
  toDOM(view: EditorView) {
    const state = view.state;
    const wrap = document.createElement("div");
    wrap.className = "lp-live-table";
    wrap.contentEditable = "false";
    const table = document.createElement("table");
    const thead = document.createElement("thead");
    const tbody = document.createElement("tbody");
    this.data.rows.forEach((cells, rowIndex) => {
      const tr = document.createElement("tr");
      cells.forEach((cell, colIndex) => {
        const el = document.createElement(rowIndex === 0 ? "th" : "td");
        const align = this.data.aligns[colIndex] ?? "left";
        el.setAttribute("data-align", align);
        el.setAttribute("data-cell-row", String(rowIndex));
        el.setAttribute("data-cell-col", String(colIndex));
        const raw = state.sliceDoc(cell.from, cell.to);
        el.textContent = raw.includes("\\|") ? raw.replace(/\\\|/g, "|") : raw;
        tr.appendChild(el);
      });
      for (let colIndex = cells.length; colIndex < this.data.aligns.length; colIndex++) {
        const el = document.createElement(rowIndex === 0 ? "th" : "td");
        el.setAttribute("data-align", this.data.aligns[colIndex] ?? "left");
        el.setAttribute("data-cell-row", String(rowIndex));
        el.setAttribute("data-cell-col", String(colIndex));
        tr.appendChild(el);
      }
      if (rowIndex === 0) thead.appendChild(tr); else tbody.appendChild(tr);
    });
    table.append(thead, tbody);
    wrap.appendChild(table);
    wrap.addEventListener("click", (event) => {
      const target = (event.target as HTMLElement).closest("[data-cell-row]") as HTMLElement | null;
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
    });
    wrap.addEventListener("mousedown", (event) => {
      const target = (event.target as HTMLElement).closest("[data-cell-row]") as HTMLElement | null;
      if (!target) return;
      event.preventDefault();
      const row = Number(target.dataset.cellRow);
      const col = Number(target.dataset.cellCol);
      const cell = this.data.rows[row]?.[col];
      if (!cell) return;
      const editPos = Math.min(cell.to, view.state.doc.length);
      setTimeout(() => {
        view.dispatch({
          selection: { anchor: Math.min(editPos, view.state.doc.length) },
          scrollIntoView: true,
        });
        view.focus();
      }, 0);
    });
    return wrap;
  }
  ignoreEvent() { return true; }
}

/** 块级装饰必须由 StateField 提供（ViewPlugin 提供会触发 CM6 RangeError 白屏） */
function buildTableBlocks(state: EditorState): DecorationSet {
  const decos: Array<{ from: number; to: number; deco: Decoration }> = [];
  syntaxTree(state).iterate({
    from: 0,
    to: state.doc.length,
    enter: (node) => {
      if (node.name !== "Table" || node.from === node.to) return;
      const firstLine = state.doc.lineAt(node.from).number;
      const lastLine = state.doc.lineAt(node.to).number;
      const from = state.doc.line(firstLine).from;
      const to = state.doc.line(lastLine).to;
      for (const range of state.selection.ranges) {
        if (range.to >= from && range.from <= to) return;
      }
      const data = parseTableNode(state, node);
      if (!data) return;
      decos.push({ from, to, deco: Decoration.replace({ widget: new LiveTableWidget(data), block: true }) });
    },
  });
  return RangeSet.of(decos.map(d => d.deco.range(d.from, d.to)), true);
}

/** 给块级表格装饰一个稳定的字段；普通装饰仍由 ViewPlugin 提供 */
export const liveTableField = StateField.define<DecorationSet>({
  create: (state) => buildTableBlocks(state),
  update(value, tr) {
    if (tr.docChanged) return buildTableBlocks(tr.state);
    return value.map(tr.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

/**
 * 表格渲染（对标 Obsidian 编辑视图）：
 *  - 所有行（含光标行）都渲染成表格外观：表头加粗浅底、单元格内边距、
 *    竖线淡化成网格线 —— 光标行不再是突兀的裸源码，视觉连续；
 *  - 光标行只保留样式类，不隐藏任何语法（单元格文字即文档原文，可直接改数据）；
 *  - 非光标行的对齐行（| --- |）渲染成一条横线，光标落上去才显示三条短线。
 *
 * 全程不改文档结构，只用 line/mark/replace(同行内) 装饰，避免块级装饰
 * 触发 CM6 的 "Block decorations may not be specified via plugins"。
 */
function decorateTable(
  view: EditorView,
  node: SyntaxNodeRef,
  focusLines: Set<number>,
  add: (from: number, to: number, deco: Decoration) => void,
) {
  const state = view.state;
  const firstLine = state.doc.lineAt(node.from).number;
  const lastLine = state.doc.lineAt(node.to).number;

  for (let l = firstLine; l <= lastLine; l++) {
    const line = state.doc.line(l);
    const cells = tableCells(line.text);
    if (!cells) continue;
    const isDelim = isDelimRow(line.text);
    const focused = focusLines.has(l);

    // 行装饰：表头 / 中间行 / 末行，拼出表格边框（光标行也保留，视觉连续）
    const cls = isDelim
      ? "lp-trow lp-trow-delim"
      : `lp-trow${l === firstLine ? " lp-trow-head" : ""}${l === lastLine ? " lp-trow-last" : ""}`;
    add(line.from, line.from, Decoration.line({ class: cls }));

    // 对齐行：非光标行把 --- 藏掉，交给 CSS 的 border 画横线
    if (isDelim) {
      if (!focused) {
        for (const seg of cells) {
          if (line.text.slice(seg.start, seg.end).includes("-")) {
            add(line.from + seg.start, line.from + seg.end, Decoration.replace({}));
          }
        }
      }
      // 淡化的竖线（保留在文本里，不做替换，列宽不会塌）
      for (const p of pipesOf(line.text)) {
        add(line.from + p, line.from + p + 1, Decoration.mark({ class: "lp-tsep" }));
      }
      continue;
    }

    // 数据/表头行：单元格内容加内边距，竖线淡化成网格线（光标行同样处理，
    // 管道符可见但淡化 —— 既能源码级改结构，又不破坏表格观感）
    for (const seg of cells) {
      add(line.from + seg.start, line.from + seg.end, Decoration.mark({ class: "lp-tcell" }));
    }
    for (const p of pipesOf(line.text)) {
      add(line.from + p, line.from + p + 1, Decoration.mark({ class: "lp-tsep" }));
    }
  }
}

/** 一行是否是表格行（去掉缩进后以 | 开头或结尾、且含 |） */
function isTableRowText(text: string): boolean {
  const t = text.trim();
  return t.includes("|") && (t.startsWith("|") || t.endsWith("|"));
}

/** 单元格内容的 [start,end) 区间（相对行首，不含两侧空白与竖线） */
function tableCells(text: string): Array<{ start: number; end: number }> | null {
  if (!isTableRowText(text)) return null;
  const out: Array<{ start: number; end: number }> = [];
  let segStart = 0;
  const pipes = pipesOf(text);
  for (const p of pipes) {
    if (p === 0) { segStart = 1; continue; }         // 行首竖线
    let s = segStart, e = p;
    while (s < e && (text[s] === " " || text[s] === "\t")) s++;
    while (e > s && (text[e - 1] === " " || text[e - 1] === "\t")) e--;
    if (e > s) out.push({ start: s, end: e });
    segStart = p + 1;
  }
  if (text.slice(segStart).trim() !== "") {
    let s = segStart, e = text.length;
    while (e > s && (text[e - 1] === " ")) e--;
    out.push({ start: s, end: e });
  }
  return out;
}

/** 未转义竖线位置 */
function pipesOf(text: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "|" && (i === 0 || text[i - 1] !== "\\")) out.push(i);
  }
  return out;
}

/** 是否是对齐行（| --- | :---: | ---: |） */
function isDelimRow(text: string): boolean {
  const t = text.trim();
  return t.includes("-") && /^[\s|:-]*-[\s|:-]*$/.test(t);
}

/** 一个选区（空选区的 from === to 表示光标）。 */
export interface SelRange { from: number; to: number }

/**
 * 行内标记「是否回显源码」的判定（Typora 式展开粒度）。
 *
 * 只要任一选区与该节点区间 `[from, to]` 重叠或触及边界，就回显源码：
 *  - 空选区（光标）：`from <= p <= to` —— 光标落在 `**` 标记内部或节点两端都算触及；
 *  - 非空选区：`[selFrom, selTo]` 与 `[from, to]` 有交集。
 *
 * 这样同一行上未被触及的其他行内标记可以继续渲染，而不是整行一起裸奔。
 */
export function shouldReveal(from: number, to: number, sels: readonly SelRange[]): boolean {
  for (const s of sels) {
    if (s.from === s.to) {
      if (s.from >= from && s.from <= to) return true;
    } else if (s.from <= to && s.to >= from) {
      return true;
    }
  }
  return false;
}

function buildDecorations(view: EditorView, opts?: LivePreviewOpts): DecorationSet {
  const decos: Array<{ from: number; to: number; deco: Decoration }> = [];
  const add = (from: number, to: number, deco: Decoration) => decos.push({ from, to, deco });
  const state = view.state;

  // 光标所在行集合：这些行回显源码
  const focusLines = new Set<number>();
  for (const range of state.selection.ranges) {
    const fromLine = state.doc.lineAt(range.from).number;
    const toLine = state.doc.lineAt(range.to).number;
    for (let l = fromLine; l <= toLine; l++) focusLines.add(l);
  }

  const lineOf = (pos: number) => state.doc.lineAt(pos);
  const lineFocused = (from: number, to: number) => {
    const a = lineOf(from).number, b = lineOf(Math.max(from, to - 1)).number;
    for (let l = a; l <= b; l++) if (focusLines.has(l)) return true;
    return false;
  };

  // 行内标记用「节点区间是否被光标/选区触及」判断展开（见 shouldReveal）：
  // 块级元素（标题行/引用行/代码块/表格行/列表标记）仍按行判断 —— 它们本身就是
  // 「一行的语法」，光标落在该行即要编辑它；行内标记则精确到被触及的那个片段。
  const selections: SelRange[] = state.selection.ranges.map(r => ({ from: r.from, to: r.to }));
  const reveal = (from: number, to: number) => shouldReveal(from, to, selections);

  for (const { from, to } of view.visibleRanges) {
    // ── 语法树驱动的块级/行内装饰 ──
    syntaxTree(state).iterate({
      from, to,
      enter: (node) => {
        const { name } = node;
        // 标题：行样式 + 隐藏 # 标记
        const heading = name.match(/^ATXHeading(\d)$/);
        if (heading) {
          const level = heading[1];
          add(node.from, node.from, Decoration.line({ class: `lp-heading lp-h${level}` }));
          if (!lineFocused(node.from, node.to)) {
            // 隐藏行首 "### " 标记
            const line = lineOf(node.from);
            const markLen = line.text.match(/^#{1,6}\s/)?.[0].length ?? 0;
            if (markLen > 0) {
              add(node.from, node.from + markLen, Decoration.replace({}));
            }
          }
          return;
        }
        if (name === "StrongEmphasis") {
          if (!reveal(node.from, node.to)) {
            add(node.from, node.from + 2, Decoration.replace({}));
            add(node.to - 2, node.to, Decoration.replace({}));
            add(node.from + 2, node.to - 2, Decoration.mark({ class: "lp-bold" }));
          } else {
            add(node.from, node.to, Decoration.mark({ class: "lp-mark" }));
          }
          return;
        }
        if (name === "Emphasis") {
          if (!reveal(node.from, node.to)) {
            add(node.from, node.from + 1, Decoration.replace({}));
            add(node.to - 1, node.to, Decoration.replace({}));
            add(node.from + 1, node.to - 1, Decoration.mark({ class: "lp-italic" }));
          } else {
            add(node.from, node.to, Decoration.mark({ class: "lp-mark" }));
          }
          return;
        }
        if (name === "Strikethrough") {
          if (!reveal(node.from, node.to)) {
            add(node.from, node.from + 2, Decoration.replace({}));
            add(node.to - 2, node.to, Decoration.replace({}));
            add(node.from + 2, node.to - 2, Decoration.mark({ class: "lp-del" }));
          }
          return;
        }
        if (name === "InlineCode") {
          if (!reveal(node.from, node.to)) {
            add(node.from, node.from + 1, Decoration.replace({}));
            add(node.to - 1, node.to, Decoration.replace({}));
            add(node.from + 1, node.to - 1, Decoration.mark({ class: "lp-inline-code" }));
          } else {
            add(node.from, node.to, Decoration.mark({ class: "lp-mark" }));
          }
          return;
        }
        if (name === "Blockquote") {
          // 每行加引用样式；未聚焦行隐藏 "> " 标记
          let pos = node.from;
          while (pos <= node.to) {
            const line = lineOf(pos);
            add(line.from, line.from, Decoration.line({ class: "lp-quote" }));
            if (!focusLines.has(line.number)) {
              const m = line.text.match(/^>\s?/);
              if (m) add(line.from, line.from + m[0].length, Decoration.replace({}));
            }
            if (line.to >= node.to) break;
            pos = line.to + 1;
          }
          return;
        }
        if (name === "FencedCode") {
          const info = node.node.getChild("CodeInfo");
          const lang = info ? state.doc.sliceString(info.from, info.to) : "";
          const text = node.node.getChild("CodeText");
          const lineStart = lineOf(node.from);
          const lineEnd = lineOf(node.to);
          for (let l = lineStart.number; l <= lineEnd.number; l++) {
            const line = state.doc.line(l);
            add(line.from, line.from, Decoration.line({ class: "lp-codeline" }));
          }
          if (text && !lineFocused(node.from, node.to)) {
            // CM6 硬约束（measure 阶段抛 RangeError → 整窗白屏）：
            //  - 行内 replace 装饰不能跨换行
            //  - 块级（block:true）replace 装饰不允许由 ViewPlugin 提供
            // 所以跨行代码块不能用 replace 装饰：改用 decoration block 里的
            // 零宽 widget 装饰（同行起止两处），块本身由行装饰的 CSS 撑开。
            const code = state.doc.sliceString(text.from, text.to);
            const first = state.doc.lineAt(text.from);
            const last = state.doc.lineAt(text.to);
            if (first.number === last.number) {
              add(text.from, text.to, Decoration.replace({
                widget: new CodeBlockWidget(code, lang),
                block: false,
              }));
            } else {
              add(first.from, first.from, Decoration.widget({
                widget: new CodeBlockWidget(code, lang, "open"), side: -1,
              }));
              for (let l = first.number; l <= last.number; l++) {
                const line = state.doc.line(l);
                add(line.from, line.to, Decoration.replace({}));
              }
              add(last.to, last.to, Decoration.widget({
                widget: new CodeBlockWidget(code, lang, "close"), side: 1,
              }));
            }
          }
          return;
        }
        if (name === "TaskMarker") {
          const checked = state.doc.sliceString(node.from, node.to).includes("[x]") ||
            state.doc.sliceString(node.from, node.to).toLowerCase().includes("[x]");
          if (!focusLines.has(lineOf(node.from).number)) {
            add(node.from, node.to, Decoration.replace({
              widget: new TaskCheckboxWidget(checked, node.from, node.to),
            }));
          }
          return;
        }
        if (name === "Link" || name === "URL") {
          if (name === "Link" && !reveal(node.from, node.to)) {
            // 非光标行：隐藏 [ ] ( url ) 标记，只留链接文字
            for (const child of node.node.getChildren("LinkMark")) {
              add(child.from, child.to, Decoration.replace({}));
            }
            const url = node.node.getChild("URL");
            if (url) add(url.from, url.to, Decoration.replace({}));
            // 链接文字保留样式
            add(node.from, node.to, Decoration.mark({ class: "lp-link" }));
          } else {
            add(node.from, node.to, Decoration.mark({ class: "lp-link" }));
          }
          return;
        }
        if (name === "ListMark") {
          // 无序列表 `-`/`*`/`+` → `•`；有序列表保留数字原文
          const text = state.doc.sliceString(node.from, node.to);
          if (!/^\d/.test(text) && !focusLines.has(lineOf(node.from).number)) {
            add(node.from, node.to, Decoration.replace({ widget: new BulletWidget() }));
          }
          return;
        }
        if (name === "HorizontalRule") {
          if (!reveal(node.from, node.to)) {
            add(node.from, node.to, Decoration.replace({ widget: new HrWidget() }));
          }
          return;
        }
        if (name === "Table") {
          decorateTable(view, node, focusLines, add);
          return;
        }
      },
    });

    // ── 正则驱动的 wikilink / 嵌入图片（lezer 不认识） ──
    // 与行内标记同样的粒度：只有光标/选区触及的那一个才回显源码，
    // 同一行其他未被触及的链接/图片照常渲染。
    for (let l = lineOf(from).number; l <= lineOf(to).number; l++) {
      const line = state.doc.line(l);
      for (const m of line.text.matchAll(embedImageRe)) {
        const target = m[1].split("|")[0];
        const start = line.from + (m.index ?? 0);
        if (IMAGE_EXT_RE.test(target) && !reveal(start, start + m[0].length)) {
          add(start, start + m[0].length,
            Decoration.replace({ widget: new EmbedImageWidget(target, opts?.resolveImageSrc) }));
        }
      }
      for (const m of line.text.matchAll(mdImageRe)) {
        // `![alt](target)` → 内联图片；外链 http(s) 直接渲染，其余协议与锚点跳过
        const target = m[2];
        const start = line.from + (m.index ?? 0);
        const end = start + m[0].length;
        if (reveal(start, end)) continue;
        if (/^https?:\/\//i.test(target)) {
          add(start, end,
            Decoration.replace({ widget: new EmbedImageWidget(target, () => Promise.resolve(target)) }));
          continue;
        }
        if (/^(?:[a-z][a-z0-9+.-]*:)/i.test(target) || target.startsWith("#")) continue;
        const rel = target.replace(/^\.\//, "");
        if (IMAGE_EXT_RE.test(rel)) {
          add(start, end,
            Decoration.replace({ widget: new EmbedImageWidget(rel, opts?.resolveImageSrc) }));
        }
      }
      for (const m of line.text.matchAll(wikilinkRe)) {
        // 嵌入图片已处理，跳过 ![[ ]]（正则不带 !，不会重叠）
        const start = line.from + (m.index ?? 0);
        if (reveal(start, start + m[0].length)) continue;
        const raw = m[1];
        const parts = splitWikilink(raw);
        const label = m[2] || parts.alias || parts.target;
        const resolved = !opts?.resolveLink || opts.resolveLink(parts.target);
        add(start, start + m[0].length,
          Decoration.replace({ widget: new WikilinkWidget(parts.target, label, resolved) }));
      }
    }
  }

  return RangeSet.of(decos.map(d => d.deco.range(d.from, d.to)), true);
}

/** Live preview 扩展：live 模式下启用，source/split 模式卸载 */
export function livePreview(opts?: LivePreviewOpts): Extension {
  return [
    liveTableField,
    ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) { this.decorations = buildDecorations(view, opts); }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged) {
          this.decorations = buildDecorations(u.view, opts);
        }
      }
    },
    { decorations: (v) => v.decorations }
    ),
  ];
}

