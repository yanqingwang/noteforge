/**
 * 即输即显的表格 widget：Typora 式「格内直接编辑」。
 *
 *  - 整张表渲染成真 <table>，源码里的 `|`、`| --- |` 永远不出现；
 *  - 每个单元格 contenteditable：点进去直接打字（含中文输入法），输入实时写回
 *    对应源码行（格内 `|` 自动转义成 `\|`，换行变空格）；
 *  - 写回后 CM6 会重建 widget，updateDOM 只修补「非焦点格」，焦点格的 DOM
 *    原地保留 —— 光标与输入法组合不会被重建打断；
 *  - Tab / Shift-Tab 换格（末格 Tab 自动加行），Enter 下行同列，Esc 退出；
 *  - 拖列边框改宽度（按表头记住）；悬停高亮整行。
 *
 * 单元格内的行内格式（**粗**、`代码`、[链接](url)）非编辑时按格式渲染；
 * 编辑时格内就是富文本：在加粗/代码/链接内部打字会保留这些格式（按结构写回源码），
 * 粘贴或混合格式导致结构无法安全还原时才退回纯文本。
 */
import { WidgetType, EditorView } from "@codemirror/view";
import { Annotation, EditorSelection } from "@codemirror/state";
import type { ChangeSpec, EditorState } from "@codemirror/state";
import { isolateHistory, redo, undo } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import type { SyntaxNode, SyntaxNodeRef } from "@lezer/common";
import type { ColumnAlign } from "./tableEdit";

export type { ColumnAlign };

/** 标记「来自表格单元格的写回」的事务：自动对齐等插件据此跳过 */
export const tableCellEdit = Annotation.define<boolean>();

// ── 行内格式 → HTML（不引第三方库，覆盖常用语法） ──────────────────

export function inlineMdToHtml(src: string): string {
  const codes: string[] = [];
  let out = src.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/`([^`]+)`/g, (_m, c: string) => {
      codes.push(c);
      return `\uE000${codes.length - 1}\uE001`;
    });
  out = out
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt: string, url: string) =>
      `<img class="lp-tc-img" src="${url}" alt="${alt}">`)
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, text: string, url: string) =>
      `<a class="lp-link" href="${url}">${text}</a>`)
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^\w*])\*(?=\S)([^*]*?\S)\*(?!\*)/g, "$1<em>$2</em>")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>")
    .replace(/==(?=\S)([\s\S]*?\S)==/g, "<mark>$1</mark>")
    .replace(/\\\|/g, "|");
  return out.replace(/\uE000(\d+)\uE001/g, (_m, i: string) =>
    `<code class="lp-inline-code">${codes[+i]}</code>`);
}

/**
 * 格内富文本 DOM → Markdown 源码（`inlineMdToHtml` 的反向，覆盖常用语法）。
 * 遇到无法安全还原的结构（嵌套加粗、块级元素）返回 null，由调用方退回纯文本。
 */
export function domToMarkdown(root: Node): string | null {
  let bad = false;
  const text = (n: Node): string => (n.textContent ?? "").replace(/\s+/g, " ");
  const inline = (n: Node, outer?: { name: string; mark: string }): string | null => {
    let out = "";
    n.childNodes.forEach((ch) => {
      if (ch.nodeType === 3) { out += (ch.textContent ?? "").replace(/\s+/g, " "); return; }
      if (ch.nodeType !== 1) return;
      const el = ch as HTMLElement;
      const tag = el.tagName;
      if (tag === "BR") { out += ""; return; }
      if (outer && tag === outer.name) { bad = true; return; }
      if (tag === "STRONG" || tag === "B") out += `**${inline(el, { name: "STRONG", mark: "**" }) ?? ""}**`;
      else if (tag === "EM" || tag === "I") out += `*${inline(el, { name: "EM", mark: "*" }) ?? ""}*`;
      else if (tag === "DEL" || tag === "S" || tag === "STRIKE") out += `~~${inline(el, { name: "DEL", mark: "~~" }) ?? ""}~~`;
      else if (tag === "MARK") out += `==${inline(el, { name: "MARK", mark: "==" }) ?? ""}==`;
      else if (tag === "CODE") out += `\`${text(el)}\``;
      else if (tag === "A") {
        const href = el.getAttribute("href") ?? "";
        if (!href || /[[\]\s]/.test(href) || el.querySelector("a")) bad = true;
        else out += `[${text(el)}](${href})`;
      } else if (tag === "IMG") {
        const src = el.getAttribute("src") ?? "";
        if (!src || /[[\]\s]/.test(src)) bad = true;
        else out += `![${el.getAttribute("alt") ?? ""}](${src})`;
      } else if (tag === "DIV" || tag === "P" || tag === "UL" || tag === "OL" || tag === "LI"
        || tag === "TABLE" || tag === "PRE" || tag === "BLOCKQUOTE") {
        bad = true;
      } else out += inline(el, outer);
    });
    return out;
  };
  const md = inline(root);
  if (bad || md === null) return null;
  return md.replace(/\s+/g, " ").trim();
}

// ── 解析 ─────────────────────────────────────────────────────────────

/** 一行是否是表格行（去掉缩进后以 | 开头或结尾、且含 |） */
export function isTableRowText(text: string): boolean {
  const t = text.trim();
  return t.includes("|") && (t.startsWith("|") || t.endsWith("|"));
}

/** 未转义竖线位置 */
export function pipesOf(text: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "|" && (i === 0 || text[i - 1] !== "\\")) out.push(i);
  }
  return out;
}

/** 是否是对齐行（| --- | :---: | ---: |） */
export function isDelimRow(text: string): boolean {
  const t = text.trim();
  return t.includes("-") && /^[\s|:-]*-[\s|:-]*$/.test(t);
}

/** 单元格内容的 [start,end) 区间（相对行首，不含两侧空白与竖线） */
export function tableCells(text: string): Array<{ start: number; end: number }> | null {
  if (!isTableRowText(text)) return null;
  const out: Array<{ start: number; end: number }> = [];
  let segStart = 0;
  for (const p of pipesOf(text)) {
    if (p === 0) { segStart = 1; continue; }
    let s = segStart, e = p;
    while (s < e && (text[s] === " " || text[s] === "\t")) s++;
    while (e > s && (text[e - 1] === " " || text[e - 1] === "\t")) e--;
    if (e > s) out.push({ start: s, end: e });
    segStart = p + 1;
  }
  if (text.slice(segStart).trim() !== "") {
    let s = segStart, e = text.length;
    while (e > s && (text[e - 1] === " " || text[e - 1] === "\t")) e--;
    out.push({ start: s, end: e });
  }
  return out;
}

/** 一行源码：区间 + 各格区间（doc 坐标） */
export interface CellLine {
  from: number;
  to: number;
  cells: Array<{ from: number; to: number }>;
}

export interface TableData {
  aligns: ColumnAlign[];
  cols: number;
  /** 表头行 + 数据行（不含对齐行） */
  lines: CellLine[];
  from: number;
  to: number;
}

/** 解析表格语法节点 → 对齐 / 每格源码区间；不合法返回 null */
export function parseTable(state: EditorState, node: SyntaxNodeRef): TableData | null {
  const firstLine = state.doc.lineAt(node.from).number;
  const lastLine = state.doc.lineAt(node.to).number;
  if (lastLine - firstLine < 2) return null;
  const delimLine = state.doc.line(firstLine + 1);
  if (!isDelimRow(delimLine.text)) return null;
  const delimSpans = tableCells(delimLine.text);
  if (!delimSpans) return null;
  const aligns: ColumnAlign[] = delimSpans.map((seg) => {
    const raw = delimLine.text.slice(seg.start, seg.end);
    return raw.startsWith(":") && raw.endsWith(":")
      ? "center" : raw.endsWith(":") ? "right" : "left";
  });
  const lines: CellLine[] = [];
  for (let n = firstLine; n <= lastLine; n++) {
    if (n === firstLine + 1) continue;
    const line = state.doc.line(n);
    const spans = tableCells(line.text);
    if (!spans) return null;
    lines.push({
      from: line.from,
      to: line.to,
      cells: spans.map(seg => ({ from: line.from + seg.start, to: line.from + seg.end })),
    });
  }
  if (!lines.length) return null;
  const cols = Math.max(aligns.length, ...lines.map(l => l.cells.length));
  return {
    aligns, cols, lines,
    from: state.doc.line(firstLine).from,
    to: state.doc.line(lastLine).to,
  };
}

/**
 * 按锚点（表头行位置）定位表格：锚点所在行 → 语法树里所属 Table 节点。
 * 表格增行、打字只会让锚点在本表内平移，不会跳到别的表。
 */
export function tableAtAnchor(state: EditorState, anchor: number): TableData | null {
  const head = state.doc.lineAt(Math.max(0, Math.min(anchor, state.doc.length)));
  const node = syntaxTree(state).resolveInner(head.from + Math.min(1, head.length), 1);
  let n: SyntaxNode | null = node;
  while (n && n.name !== "Table") n = n.parent;
  if (n) return parseTable(state, { from: n.from, to: n.to } as SyntaxNodeRef);
  // 语法树里还找不到 Table（刚重建）：直接按「连续表格行」从表头行往下收集
  let first = head.number;
  while (first > 1 && isTableRowText(state.doc.line(first - 1).text)) first--;
  let last = head.number;
  while (last < state.doc.lines && isTableRowText(state.doc.line(last + 1).text)) last++;
  return parseTable(state, { from: state.doc.line(first).from, to: state.doc.line(last).to } as SyntaxNodeRef);
}

/** 源码单元格 → 可编辑文本（`\|` → `|`） */
export function cellSourceToText(raw: string): string {
  return raw.replace(/\\\|/g, "|");
}

/** 可编辑文本 → 单元格源码（`|` 转义，换行变空格） */
export function cellTextToSource(text: string): string {
  return text.replace(/\r\n?|\n/g, " ").replace(/\|/g, "\\|");
}

/** 按原行的首尾竖线与缩进拼一行 */
export function buildTableLine(base: string, texts: string[]): string {
  const indent = base.slice(0, base.length - base.trimStart().length);
  const lead = base.trimStart().startsWith("|");
  const tail = lead && base.trimEnd().endsWith("|");
  return `${indent}${lead ? "| " : ""}${texts.join(" | ")}${tail ? " |" : ""}`;
}

/** 行文本数组 → 最小改动（同格内容未变则原样保留） */
export function replaceRowChanges(
  line: CellLine,
  newTexts: string[],
  oldTexts: string[],
  state: EditorState,
): ChangeSpec[] {
  if (line.cells.length !== newTexts.length) {
    return [{ from: line.from, to: line.to,
      insert: buildTableLine(state.sliceDoc(line.from, line.to), newTexts) }];
  }
  const out: ChangeSpec[] = [];
  for (let i = 0; i < newTexts.length; i++) {
    if (newTexts[i] === (oldTexts[i] ?? "")) continue;
    const c = line.cells[i];
    out.push({ from: c.from, to: c.to, insert: cellTextToSource(newTexts[i]) });
  }
  return out;
}

/** 光标在整表区间但不在具体格内时：取该位置之后的第一格 */
export function firstCellAt(data: TableData, pos: number): [number, number] | null {
  let best: [number, number] | null = null;
  let bestDist = Infinity;
  data.lines.forEach((line, r) => line.cells.forEach((cell, c) => {
    const d = pos <= cell.from ? cell.from - pos : pos > cell.to ? pos - cell.to + 1e6 : 0;
    if (d < bestDist) { bestDist = d; best = [r, c]; }
  }));
  return best;
}

/** 光标所在的格 (行, 列) */
export function cellAtPos(data: TableData, pos: number): [number, number] | null {
  for (let r = 0; r < data.lines.length; r++) {
    const cells = data.lines[r].cells;
    for (let c = 0; c < cells.length; c++) {
      if (pos >= cells[c].from && pos <= cells[c].to) return [r, c];
    }
  }
  return null;
}

// ── 列宽（按表头内容记住） ──────────────────────────────────────────

const widthStore = new Map<string, number[]>();

function tableKey(data: TableData, state: EditorState): string {
  const header = data.lines[0];
  if (!header) return "";
  return header.cells.map(c => state.sliceDoc(c.from, c.to)).join("\u0001");
}

// ── Widget ───────────────────────────────────────────────────────────

type Cell = HTMLTableCellElement;

/** 渲染所需的一次快照（各格文本 + 列对齐 + 焦点格） */
interface Snapshot {
  texts: string[][];
  aligns: ColumnAlign[];
  focus: [number, number] | null;
}

/**
 * 格内编辑器的事件上下文。
 *
 * 文档坐标（data）必须每次事件都按当前文档重算：widget 创建时记下的
 * from/to 在输入后就过期了，沿用会写回错误位置。
 */
interface Host {
  widget: LiveTableWidget;
  view: EditorView;
  data: TableData;
  /** 当前各格纯文本（与 data 同一时刻） */
  texts: string[][];
  focus: [number, number] | null;
}

function lineTexts(state: EditorState, data: TableData, row: number): string[] {
  const line = data.lines[row];
  const out: string[] = [];
  for (let c = 0; c < data.cols; c++) {
    const cell = line?.cells[c];
    out.push(cell ? cellSourceToText(state.sliceDoc(cell.from, cell.to)) : "");
  }
  return out;
}

/** 光标在格内的字符偏移；光标不在该格内时返回 -1 */
function caretOffset(el: HTMLElement): number {
  const sel = el.ownerDocument.getSelection();
  if (!sel || !sel.rangeCount) return -1;
  const r = sel.getRangeAt(0);
  if (!el.contains(r.startContainer)) return -1;
  const pre = el.ownerDocument.createRange();
  pre.selectNodeContents(el);
  pre.setEnd(r.startContainer, r.startOffset);
  return pre.toString().length;
}

function placeCaret(el: HTMLElement, offset: number): void {
  const doc = el.ownerDocument;
  const sel = doc.getSelection();
  if (!sel) return;
  const r = doc.createRange();
  let remaining = Math.max(0, offset);
  let done = false;
  const walker = doc.createTreeWalker(el, 4 /* SHOW_TEXT */);
  let last: Text | null = null;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (remaining <= node.data.length) { r.setStart(node, remaining); done = true; break; }
    remaining -= node.data.length;
    last = node;
  }
  if (!done) {
    if (last) r.setStart(last, last.data.length); else r.setStart(el, 0);
  }
  r.collapse(true);
  sel.removeAllRanges();
  sel.addRange(r);
}

/**
 * 鼠标点击处对应的字符偏移：用 Range 逐字符量宽度（等比缩放回本格），
 * 比按字符数估算准，也能处理中英混排与不同字体。
 */
function caretFromPoint(el: HTMLElement, x: number): number {
  const node = el.firstChild;
  if (!node || node.nodeType !== 3) return 0;
  const text = (node as Text).data;
  const rect = el.getBoundingClientRect();
  const range = el.ownerDocument.createRange();
  const widths: number[] = [];
  for (let i = 0; i < text.length; i++) {
    range.setStart(node, i);
    range.setEnd(node, i + 1);
    widths.push(range.getBoundingClientRect().width || (text[i] === " " ? 4 : 8));
  }
  const style = getComputedStyle(el);
  const padL = parseFloat(style.paddingLeft) || 0;
  const inner = Math.max(1, rect.width - padL - (parseFloat(style.paddingRight) || 0));
  const sum = widths.reduce((a, b) => a + b, 0) || inner;
  const scale = inner / sum;
  let acc = 0, best = 0, bestD = Infinity;
  for (let i = 0; i <= widths.length; i++) {
    const d = Math.abs(rect.left + padL + acc * scale - x);
    if (d < bestD) { bestD = d; best = i; }
    if (i < widths.length) acc += widths[i];
  }
  return best;
}

function rcOf(el: HTMLElement): [number, number] {
  return [Number(el.dataset.cellRow), Number(el.dataset.cellCol)];
}

function widgetOf(el: HTMLElement | null): { widget: LiveTableWidget; view: EditorView } | null {
  let node: HTMLElement | null = el;
  while (node && !(node as any).__lpTable) node = node.parentElement;
  return node ? (node as any).__lpTable : null;
}

/** 事件上下文：DOM → widget → 按锚点重新解析的表格结构 */
function hostOf(el: HTMLElement | null): Host | null {
  const w = widgetOf(el);
  if (!w) return null;
  const data = tableAtAnchor(w.view.state, w.widget.anchor);
  if (!data) return null;
  return {
    widget: w.widget,
    view: w.view,
    data,
    texts: data.lines.map((_l, r) => lineTexts(w.view.state, data, r)),
    focus: w.widget.focus,
  };
}

function cellOf(target: EventTarget | null): Cell | null {
  return target instanceof HTMLElement
    ? (target.closest("[data-cell-row]") as Cell | null) : null;
}

function isSame(a: [number, number] | null, b: [number, number] | null): boolean {
  return !!a && !!b && a[0] === b[0] && a[1] === b[1];
}

export class LiveTableWidget extends WidgetType {
  data: TableData;
  focus: [number, number] | null;
  /** 各格纯文本（用于 eq：比较渲染结果而非源码坐标） */
  texts: string[][];
  /** 定位锚点：表头行位置（加行/打字只会让它平移，不会跨表） */
  anchor: number;

  constructor(
    data: TableData,
    focus: [number, number] | null = null,
    texts?: string[][],
    anchor?: number,
  ) {
    super();
    this.data = data;
    this.focus = focus;
    this.texts = texts ?? data.lines.map(() => new Array(data.cols).fill(""));
    this.anchor = anchor ?? data.from;
  }



  /**
   * 比较「渲染结果」而不是源码坐标：打字会让整表的 from/to 全部平移，
   * 若按坐标比较，每次输入都会重绘整表（光标随之丢失）。
   * 这里比较各格文本、列对齐与焦点格 —— 没变化就复用同一个 DOM。
   */
  eq(other: LiveTableWidget): boolean {
    if (this.texts.join("\u0002") !== other.texts.join("\u0002")) return false;
    if (this.data.aligns.join() !== other.data.aligns.join()) return false;
    if (this.data.cols !== other.data.cols) return false;
    if (this.data.lines.length !== other.data.lines.length) return false;
    if (!isSame(this.focus, other.focus)) return false;
    // 焦点格平时不重绘（保住光标/输入法），所以必须在这里保证它的 DOM 内容
    // 和快照一致；否则复用后渲染出的内容与状态不一致（例如整表粘贴）。
    if (this.focus) {
      const [r, c] = this.focus;
      if ((this.texts[r]?.[c] ?? "") !== (other.texts[r]?.[c] ?? "")) return false;
    }
    return true;
  }

  /**
   * 复用旧 DOM：只改非焦点格的内容 —— 焦点格的 DOM（光标、输入法组合）原样保留。
   * 返回 true 表示复用成功（CM 不会重绘）。
   */
  updateDOM(dom: HTMLElement, view: EditorView, from: LiveTableWidget): boolean {
    const { cols } = this.data;
    // 行列数变化（加行/删列）必须彻底重画：复用旧 DOM 会让新行拿到旧快照
    if (from.data.cols !== cols || from.data.lines.length !== this.data.lines.length) return false;
    // CM 传入的是 widget 根节点（.lp-live-table 包装层）
    const root = dom.classList.contains("lp-live-table")
      ? dom : (dom.closest(".lp-live-table") as HTMLElement | null) ?? dom;
    const rows = [...root.querySelectorAll("tr")];
    const snap: Snapshot = {
      texts: this.texts,
      aligns: [...this.data.aligns],
      focus: this.focus,
    };
    for (let r = 0; r < this.data.lines.length; r++) {
      for (let c = 0; c < cols; c++) {
        const el = rows[r]?.children[c] as Cell | undefined;
        if (!el) return false;
        if (isSame(this.focus, [r, c])) continue;
        if (el.dataset.composing === "1") continue;
        if (el.getAttribute("data-align") !== snap.aligns[c]) {
          el.setAttribute("data-align", snap.aligns[c]);
        }
        if (cellPlain(el) !== snap.texts[r][c]) setCellHtml(el, snap.texts[r][c]);
      }
    }
    // 复用 DOM 时回填锚点：DOM 里的 widget 是旧实例，之后的事件都按它找表
    from.anchor = this.anchor;
    (root as any).__lpTable = { widget: from, view };
    return true;
  }

  toDOM(view: EditorView): HTMLElement {
    const snap: Snapshot = {
      texts: this.texts,
      aligns: [...this.data.aligns],
      focus: this.focus,
    };
    const wrap = document.createElement("div");
    wrap.className = "lp-live-table";
    (wrap as any).__lpTable = { widget: this, view };

    const table = document.createElement("table");
    const widths = widthStore.get(tableKey(this.data, view.state));
    if (widths) applyWidths(wrap, table, widths);
    else {
      // 没有拖拽记录：按内容估宽，等插入文档后拿到正文宽度再铺满
      // （auto 布局会让长文本列挤窄首列并撑高行高，与 Typora 不一致）
      const est = estimateColWidths(snap.texts);
      if (est.length) applyWidths(wrap, table, est);
      queueMicrotask(() => {
        if (!wrap.isConnected) return;
        const avail = view.contentDOM.clientWidth || view.dom.clientWidth;
        const current = widthStore.get(tableKey(this.data, view.state));
        if (avail > 0 && !current) applyWidths(wrap, table, fitColWidths(est, avail));
      });
    }
    const thead = document.createElement("thead");
    const tbody = document.createElement("tbody");
    this.data.lines.forEach((_line, r) => {
      const tr = document.createElement("tr");
      for (let c = 0; c < this.data.cols; c++) {
        const el = document.createElement(r === 0 ? "th" : "td") as Cell;
        el.setAttribute("data-align", snap.aligns[c] ?? "left");
        el.setAttribute("data-cell-row", String(r));
        el.setAttribute("data-cell-col", String(c));
        el.setAttribute("contenteditable", "true");
        el.tabIndex = -1;
        el.spellcheck = false;
        setCellHtml(el, snap.texts[r][c]);
        tr.appendChild(el);
      }
      (r === 0 ? thead : tbody).appendChild(tr);
    });
    table.append(thead, tbody);
    wrap.appendChild(table);

    wrap.addEventListener("mousedown", e => onMouseDown(e));
    wrap.addEventListener("keydown", e => onKeyDown(e));
    wrap.addEventListener("input", e => onInput(e));
    wrap.addEventListener("compositionstart", e => onComposeStart(e));
    wrap.addEventListener("compositionend", e => onComposeEnd(e));
    wrap.addEventListener("paste", e => onPaste(e));
    wrap.addEventListener("blur", e => onBlur(wrap, e), true);
    wrap.addEventListener("focusin", e => onFocusIn(e));
    wrap.addEventListener("mousemove", e => onHover(wrap, e));
    wrap.addEventListener("mouseleave", () => onHover(wrap, null));
    return wrap;
  }

  ignoreEvent(): boolean { return true; }
}

/** 单元格当前的纯文本（空格的 <br> 视为空） */
function cellPlain(el: Cell): string {
  return el.textContent ?? "";
}

/** 单元格 HTML：空内容给 <br>，保证 contenteditable 可聚焦可输入 */
function setCellHtml(el: Cell, text: string): void {
  if (el.dataset.composing === "1") return;
  el.innerHTML = text ? inlineMdToHtml(text) : "<br>";
  // 记住已渲染的文本：内容没变就不重写 DOM（避免无谓的光标/选中丢失）
  el.dataset.lp = text;
}

function applyWidths(wrap: HTMLElement, table: HTMLTableElement, widths: number[]): void {
  let cg = table.querySelector("colgroup");
  if (!cg) {
    cg = document.createElement("colgroup");
    widths.forEach(() => cg!.appendChild(document.createElement("col")));
    table.insertBefore(cg, table.firstChild);
  }
  [...cg.children].forEach((col, i) => {
    (col as HTMLElement).style.width = `${widths[i] ?? 120}px`;
  });
  table.style.tableLayout = "fixed";
  wrap.style.width = `${widths.reduce((a, b) => a + b, 0)}px`;
}

// ── 列宽估算（没有拖拽记录时） ──────────────────────────────────────

/** 单元格内的一行大概占多少「显示单位」：全角/中日韩按 2，其余按 1 */
function displayUnits(text: string): number {
  let units = 0;
  for (const ch of text) {
    units += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(ch) ? 2 : 1;
  }
  return units;
}

const CELL_PAD_X = 24;
const UNIT_PX = 7.6;
const COL_MIN = 72;
/** 单段内容不超过这个宽度就整段放一行（短单元格不折行，与 Typora 一致） */
const COL_ONE_LINE = 260;
/** 长段落的目标折行行数：按内容总量折算宽度，避免「一行一段」被撑到极宽 */
const COL_TARGET_LINES = 3;

/** 去掉行内标记，只留显示文字（用于估宽） */
function plainCellText(cell: string): string {
  return cell
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`(.+?)`/g, "$1")
    .replace(/\[(.+?)\]\([^)]*\)/g, "$1");
}

/**
 * 按内容估算列宽。auto 布局会把长文本列撑到最宽、把首列挤成两行，
 * Typora 则是按内容分配宽度：
 *  · 整列内容都短 → 整段放一行；
 *  · 有长段落 → 按「内容总量 ÷ 目标行数」给宽度，段落自然折成两三行。
 */
export function estimateColWidths(texts: string[][]): number[] {
  const cols = Math.max(0, ...texts.map((r) => r.length));
  const out = new Array<number>(cols).fill(COL_MIN);
  for (let c = 0; c < cols; c++) {
    let longest = 0;
    let total = 0;
    for (const row of texts) {
      for (const line of plainCellText(row[c] ?? "").split(/\n/)) {
        const units = displayUnits(line);
        longest = Math.max(longest, units);
        total += units;
      }
    }
    const oneLine = Math.round(longest * UNIT_PX) + CELL_PAD_X;
    const wrapped = Math.round((total / COL_TARGET_LINES) * UNIT_PX) + CELL_PAD_X;
    // 短内容整段一行；长段落按目标行数折行，但至少给到 oneLine（不挤成很多行）
    out[c] = Math.max(COL_MIN, oneLine <= COL_ONE_LINE ? oneLine : Math.min(oneLine, wrapped));
  }
  return out;
}

/**
 * 把估算宽度铺满可用宽度（按比例放大，保持各列相对宽窄）。
 * 估算总和超过可用宽度时原样保留，让外层横向滚动。
 */
export function fitColWidths(widths: number[], avail: number): number[] {
  const sum = widths.reduce((a, b) => a + b, 0);
  if (!widths.length || sum <= 0 || avail <= 0 || sum >= avail) return widths;
  const scaled = widths.map((w) => Math.floor((w * avail) / sum));
  // 取整余量补给最宽的一列，避免总宽差几个像素
  const diff = avail - scaled.reduce((a, b) => a + b, 0);
  const widest = scaled.indexOf(Math.max(...scaled));
  if (widest >= 0) scaled[widest] += diff;
  return scaled;
}

// ── 写回源码 ─────────────────────────────────────────────────────────

/** 下一次写回是否开启新的撤销组（换格/加行/粘贴等整次操作） */
let breakHistory = false;

function dispatchEdit(view: EditorView, changes: ChangeSpec): void {
  const brk = breakHistory;
  breakHistory = false;
  view.dispatch({
    changes,
    annotations: [tableCellEdit.of(true), ...(brk ? [isolateHistory.of("before")] : [])],
    userEvent: "input.type",
  });
}

/**
 * 历史归组：同一格内连续输入由 CM 按时间合并成一次撤销；换格/加行/粘贴等
 * 「整次操作」前先 isolate，保证各自单步撤销。逐字 isolate 会让 ⌘Z
 * 只能退一个字符，不符合编辑器习惯。
 */
function isolateNext(): void {
  breakHistory = true;
}

function commitRow(h: Host, row: number, texts: string[]): void {
  const line = h.data.lines[row];
  if (!line) return;
  const changes = replaceRowChanges(line, texts, h.texts[row] ?? [], h.view.state);
  if (!changes.length) return;
  dispatchEdit(h.view, changes);
  h.texts[row] = texts;
}

function rowTexts(h: Host, row: number, col: number, text: string): string[] {
  const texts = h.texts.map(r => [...r]);
  while (texts.length <= row) texts.push([]);
  while (texts[row].length <= col) texts[row].push("");
  texts[row][col] = text;
  return texts[row];
}

/**
 * 格内一次输入要写回的源码文本。
 *
 * 格里的 DOM 是渲染后的富文本（`<strong>`、`<code>`、`<a>`…）：直接取 textContent
 * 会抹掉这些格式，让输入中的 `**`、`==` 源码重新露出。所以能识别结构时按结构
 * 拼回 Markdown；结构无法安全还原（粘贴出嵌套、块级元素）时才退回纯文本。
 */
function cellSourceText(el: Cell, ev: InputEvent): string {
  const md = domToMarkdown(el);
  if (md === null) return el.textContent ?? "";
  // dataset.lp 存的是源码；渲染态文本里 `|` 不带转义，比对前还原
  const prev = cellSourceToText(el.dataset.lp ?? "").replace(/\\\|/g, "|");
  // 键入等纯文本输入：结果必须是「上一版 + 插入的文字」，否则按纯文本处理
  if (ev.inputType.startsWith("insertText") && ev.data) {
    const hit = md.indexOf(ev.data, Math.max(0, prev.length - ev.data.length - 4));
    if (hit < 0) return el.textContent ?? "";
  }
  return md;
}

function onInput(event: Event): void {
  const el = cellOf(event.target);
  const h = hostOf(el);
  if (!el || !h || el.dataset.composing === "1" || (event as InputEvent).isComposing) return;
  const [r, c] = rcOf(el);
  commitRow(h, r, rowTexts(h, r, c, cellSourceText(el, event as InputEvent)));
}

function onComposeStart(event: Event): void {
  const el = cellOf(event.target);
  if (el) el.dataset.composing = "1";
}

function onComposeEnd(event: Event): void {
  const el = cellOf(event.target);
  const h = hostOf(el);
  if (!el || !h) return;
  el.dataset.composing = "0";
  const [r, c] = rcOf(el);
  // 一次输入法组合提交算一个撤销组
  isolateNext();
  commitRow(h, r, rowTexts(h, r, c, cellSourceText(el, { inputType: "insertCompositionText" } as InputEvent)));
}

function onMouseDown(event: MouseEvent): void {
  const el = cellOf(event.target);
  const h = hostOf(el);
  if (!el || !h) return;
  const rect = el.getBoundingClientRect();
  if (rect.width > 0 && event.clientX >= rect.right - 4 && event.clientX <= rect.right + 2) {
    event.preventDefault();
    startResize(h, el, event);
    return;
  }
  // 按下时定光标：focus() 会在鼠标松开时把光标复位到开头
  event.preventDefault();
  const [r, c] = rcOf(el);
  const inside = caretOffset(el);
  focusCell(h, r, c, isSame(h.focus, [r, c]) && inside >= 0
    ? inside : caretFromPoint(el, event.clientX));
}

function onKeyDown(event: KeyboardEvent): void {
  const el = cellOf(event.target);
  const h = hostOf(el);
  if (!el || !h) return;
  const [r, c] = rcOf(el);
  if ((event.metaKey || event.ctrlKey) && (event.key === "z" || event.key === "Z")) {
    event.preventDefault();
    event.stopPropagation();
    history(h, event.shiftKey);
    return;
  }
  switch (event.key) {
    case "Tab":
      event.preventDefault();
      moveCell(h, r, c, event.shiftKey ? -1 : 1);
      return;
    case "Enter":
      event.preventDefault();
      moveCell(h, r, c, 0, true);
      return;
    case "Escape":
      event.preventDefault();
      leaveTable(h, r, c);
      return;
    case "ArrowUp": {
      const off = caretOffset(el);
      if (r > 0 && off <= 0) {
        event.preventDefault();
        focusCell(h, r - 1, c, Infinity);
      }
      return;
    }
    case "ArrowDown": {
      const off = caretOffset(el);
      if (r + 1 < h.data.lines.length
        && (off < 0 || off >= (el.textContent ?? "").length)) {
        event.preventDefault();
        focusCell(h, r + 1, c, 0);
      }
      return;
    }
    default:
  }
}

/** 撤销 / 重做：走编辑器历史，再把格内容按新文档重绘 */
function history(h: Host, redoIt: boolean): void {
  const focus = h.focus;
  (redoIt ? redo : undo)(h.view);
  const wrap = h.view.dom.querySelector<HTMLElement>(".lp-live-table");
  const h2 = hostOf(wrap);
  if (!h2 || !wrap) return;
  // 只重绘：不把 DOM 文本写回文档（撤销已经改了源码，写回会「复活」被撤销的内容）
  [...wrap.querySelectorAll("tr")].forEach((tr, r) => {
    [...tr.children].forEach((cell, c) => {
      const text = h2.texts[r]?.[c] ?? "";
      if (cellPlain(cell as Cell) !== text) setCellHtml(cell as Cell, text);
    });
  });
  const [r, c] = focus ?? [0, 0];
  const el = wrap.querySelector<Cell>(`[data-cell-row="${r}"][data-cell-col="${c}"]`);
  if (el) { el.focus({ preventScroll: true }); placeCaret(el, Infinity); }
}

/** Tab / Shift-Tab / Enter 的格间移动；越界时自动加一行 */
function moveCell(h: Host, r: number, c: number, delta: number, rowMode = false): void {
  const total = h.data.cols;
  const lastRow = h.data.lines.length - 1;
  let nr = r, nc = c;
  if (rowMode) {
    nr = r + 1;
  } else {
    nc = c + delta;
    if (nc >= total) { nr = r + 1; nc = 0; }
    if (nc < 0) { nr = r - 1; nc = total - 1; }
  }
  if (nr > lastRow) { addRowAndFocus(h, nc); return; }
  if (nr < 0) { focusCell(h, 0, 0, 0); return; }
  focusCell(h, nr, nc, delta < 0 ? Infinity : 0);
}

/**
 * 末格再 Tab / Enter：新增一行并聚焦到该行。
 *
 * 用 setTimeout(0) 而不是微任务/动画帧：CM 在 dispatch 后的同步阶段会把
 * DOM 焦点拉回编辑器，必须等它稳定后再聚焦。
 */
function addRowAndFocus(h: Host, c: number): void {
  const v = h.view;
  const { lines, cols } = h.data;
  const last = lines[lines.length - 1];
  const rowText = buildTableLine(v.state.sliceDoc(last.from, last.to), new Array(cols).fill(""));
  v.dispatch({
    changes: { from: last.to, insert: `\n${rowText}` },
    annotations: [tableCellEdit.of(true), isolateHistory.of("before")],
    userEvent: "input.type",
  });
  const row = lines.length;
  setTimeout(() => {
    const h2 = hostOf(v.dom.querySelector<HTMLElement>(".lp-live-table"));
    if (!h2) return;
    const el = findCell(h2, row, c);
    if (!el) return;
    focusEl(h2, el, 0);
  }, 0);
}

function findCell(h: Host, r: number, c: number): Cell | null {
  return h.view.dom.querySelector<Cell>(
    `.lp-live-table [data-cell-row="${r}"][data-cell-col="${c}"]`);
}

function hostAt(el: HTMLElement | null): Host | null {
  return el ? hostOf(el) : null;
}

/** 光标落在哪张 live 表格上（按 widget 锚点解析出的文档区间判断） */
function tableElAtCursor(state: EditorState, view: EditorView): HTMLElement | null {
  const head = state.selection.main.head;
  for (const el of view.dom.querySelectorAll<HTMLElement>(".lp-live-table")) {
    const w = widgetOf(el);
    if (!w) continue;
    const data = tableAtAnchor(state, w.widget.anchor);
    if (data && head >= data.from && head <= data.to) return el;
  }
  return null;
}

/**
 * 正在格内编辑的单元格（源码光标在表格 widget 上时才有值）。
 * 表格工具条用它把「当前行/列」对齐到用户实际点的格。
 */
export function liveGridAt(view: EditorView): { row: number; col: number } | null {
  const h = hostAt(tableElAtCursor(view.state, view));
  if (!h?.focus) return null;
  return { row: h.focus[0], col: h.focus[1] };
}

/** 正在编辑的 live 表格的表头位置（源码坐标），供表格命令兜底定位 */
export function liveTableFrom(view: EditorView): number {
  return hostAt(tableElAtCursor(view.state, view))?.data.from ?? -1;
}

/** 工具条操作结束后把焦点放回原单元格（行列号已按新文档夹紧） */
export function refocusCell(view: EditorView, at: { row: number; col: number }): void {
  const h = hostAt(tableElAtCursor(view.state, view));
  if (!h) return;
  const r = Math.min(at.row, h.data.lines.length - 1);
  const c = Math.min(at.col, h.data.cols - 1);
  h.focus = [r, c];
  h.widget.focus = [r, c];
  const el = findCell(h, r, c);
  if (el) focusEl(h, el, Infinity);
}

/**
 * 定位焦点格：DOM 聚焦 + 把编辑器光标同步到该格源码。
 *
 * 编辑器光标留在文档里，但格内编辑期间固定在表头行：CM 会按选区同步
 * widget 内选区，光标若在格内源码区间，每次同步都可能把焦点抢回编辑器。
 * 源码光标所在的「行/列」因此不可信 —— 表格操作（插行/插列/对齐）一律以
 * 正在编辑的单元格为准（见 liveGridAt）。
 */
function focusCell(h: Host, r: number, c: number, caret: number): void {
  const cell = h.data.lines[r]?.cells[c];
  if (!cell) return;
  // 换格开启新的撤销组（同一格内连续输入才合并成一步）
  if (!isSame(h.focus, [r, c])) isolateNext();
  h.focus = [r, c];
  h.widget.focus = [r, c];
  // 同步到表头行首（不聚焦编辑器，只改选区）：工具条、右键菜单、键盘命令
  // 都靠「光标在表格内」判断。表头行首坐标打字时不动，浮层不会跟着抖。
  syncEditorCursor(h);
  const el = findCell(h, r, c);
  if (el) focusEl(h, el, caret);
}

function syncEditorCursor(h: Host): void {
  const line = h.data.lines[0];
  if (!line) return;
  const sel = h.view.state.selection.main;
  if (sel.empty && sel.head === line.from) return;
  // 等 CM 本轮焦点/选区同步结束再改编辑器光标（同步改会被它拉回编辑器）
  setTimeout(() => {
    const cur = h.view.state.selection.main;
    if (cur.empty && cur.head === line.from) return;
    h.view.dispatch({
      selection: EditorSelection.cursor(line.from),
      annotations: [tableCellEdit.of(true)],
    });
  }, 0);
}

function focusEl(h: Host, el: Cell, caret: number): void {
  // 编辑期间把格设为 contenteditable：CM 的选区同步会把落在 widget 内的 DOM 选区
  // 当成「不在编辑器内」，从而把焦点抢回编辑器 —— 必须在格内编辑时保持可编辑
  el.setAttribute("contenteditable", "true");
  el.focus({ preventScroll: true });
  placeCaret(el, Number.isFinite(caret) ? caret : Infinity);
  h.focus = rcOf(el);
  h.widget.focus = h.focus;
  h.focus = rcOf(el);
  h.widget.focus = h.focus;
}

function leaveTable(h: Host, r: number, _c?: number): void {
  const line = h.data.lines[r];
  if (!line) return;
  h.focus = null;
  h.widget.focus = null;
  h.focus = null;
  h.widget.focus = null;
  h.view.dispatch({ selection: EditorSelection.cursor(line.to) });
  h.view.focus();
}

function onBlur(wrap: HTMLElement, event: FocusEvent): void {
  const el = cellOf(event.target);
  const h = hostOf(el);
  if (!el || !h || el.dataset.composing === "1") return;
  const next = event.relatedTarget as HTMLElement | null;
  if (next && wrap.contains(next)) return;
  // 离开该格：按格式重绘（编辑时是纯文本）。焦点格的标记等一拍再清：
  // blur 可能先于同一次焦点切换的 focusin 到达，当场清会把新格弄丢。
  setCellHtml(el, el.textContent ?? "");
  setTimeout(() => {
    const root = wrap.isConnected ? wrap : h.view.dom.querySelector<HTMLElement>(".lp-live-table");
    const active = el.ownerDocument.activeElement as HTMLElement | null;
    if (root && active && root.contains(active) && cellOf(active)) return;
    if (h.widget.focus) { h.widget.focus = null; h.focus = null; }
  }, 0);
}

function onFocusIn(event: FocusEvent): void {
  const el = cellOf(event.target);
  const h = hostOf(el);
  if (!el || !h) return;
  h.focus = rcOf(el);
  h.widget.focus = h.focus;
  h.focus = rcOf(el);
  h.widget.focus = h.focus;
}

/** 悬停：整行淡底 + 列边框处显示 col-resize */
function onHover(wrap: HTMLElement, event: MouseEvent | null): void {
  const prev = wrap.querySelector("tr.lp-hover");
  const el = event ? cellOf(event.target) : null;
  const tr = el?.closest("tr") ?? null;
  if (prev && prev !== tr) prev.classList.remove("lp-hover");
  if (tr) tr.classList.add("lp-hover");
  if (event && el) {
    const rect = el.getBoundingClientRect();
    wrap.style.cursor = rect.width > 0 && event.clientX >= rect.right - 4
      && event.clientX <= rect.right + 2 ? "col-resize" : "";
  } else {
    wrap.style.cursor = "";
  }
}

/** 拖列边框改宽度：直接改 colgroup，松手后记住（按表头） */
function startResize(h: Host, el: Cell, down: MouseEvent): void {
  const wrap = el.closest(".lp-live-table") as HTMLElement | null;
  const table = el.closest("table");
  if (!wrap || !table) return;
  const col = Number(el.dataset.cellCol);
  const header = table.querySelector("tr")?.children ?? [];
  const widths = [...header].map(c => Math.round(c.getBoundingClientRect().width));
  const startX = down.clientX;
  const startW = widths[col] ?? 120;
  applyWidths(wrap, table, widths);
  const move = (e: MouseEvent) => {
    widths[col] = Math.max(48, Math.round(startW + e.clientX - startX));
    applyWidths(wrap, table, widths);
  };
  const up = () => {
    document.removeEventListener("mousemove", move);
    document.removeEventListener("mouseup", up);
    widthStore.set(tableKey(h.data, h.view.state), widths);
    h.view.requestMeasure();
  };
  document.addEventListener("mousemove", move);
  document.addEventListener("mouseup", up);
}

/**
 * 粘贴：单个值交给浏览器默认处理（走 input 写回）；
 * 多行 / 制表符分隔（Excel、TSV、网页复制）则按网格填到相邻格，整次单步撤销。
 */
function onPaste(event: ClipboardEvent): void {
  const el = cellOf(event.target);
  const h = hostOf(el);
  const text = event.clipboardData?.getData("text/plain") ?? "";
  if (!el || !h || !/[\t\n]/.test(text.trim())) return;
  event.preventDefault();
  isolateNext();
  const grid = text.replace(/\r/g, "").replace(/\n+$/, "").split("\n").map(l => l.split("\t"));
  const [r0, c0] = rcOf(el);
  const v = h.view;
  const data = h.data;
  const state = v.state;
  const all = h.texts.map(row => [...row]);
  grid.forEach((cells, dr) => {
    cells.forEach((val, dc) => {
      const r = r0 + dr, c = c0 + dc;
      if (c >= data.cols) return;
      while (all.length <= r) all.push(new Array(data.cols).fill(""));
      all[r][c] = val;
    });
  });
  // 整表一次替换：先加行再逐格写回会让后续行号整体偏移（多行粘贴写错行），
  // 这里按「表头 + 对齐行 + 数据行」直接生成新文本。
  const first = state.doc.lineAt(data.from);
  const last = state.doc.lineAt(data.to);
  const base = first.text;
  const indent = " ".repeat(base.length - base.trimStart().length);
  // 表头与对齐行不动（列对齐由对齐行决定），只换数据行
  const bodyStart = state.doc.line(first.number + 2);
  // 不能依赖 tableEdit.buildMarkdownRow（tableEdit 已依赖本模块，避免循环引用）
  // all 与 data.lines 同序（0 是表头）：表头行不重写，只替换对齐行之后的数据行
  const body = all.slice(1).map(row =>
    `${indent}| ${Array.from({ length: data.cols }, (_v, c) => cellTextToSource(row[c] ?? "")).join(" | ")} |`);
  const next = body.join("\n");
  if (next !== state.sliceDoc(bodyStart.from, last.to)) {
    dispatchEdit(v, { from: bodyStart.from, to: last.to, insert: next });
  }
  // 行列数可能变了：重绘后按行列号重新找格（超出范围时夹到最后一格）
  const lastGrid = grid[grid.length - 1];
  const want: [number, number] = [
    Math.min(r0 + grid.length - 1, all.length - 1),
    Math.min(c0 + lastGrid.length - 1, data.cols - 1),
  ];
  h.widget.focus = want;
  h.focus = want;
  // CM 在同步阶段会把焦点拉回编辑器：等它稳定再聚焦目标格
  setTimeout(() => {
    const h4 = hostOf(v.dom.querySelector<HTMLElement>(".lp-live-table")) ?? h;
    const r = Math.min(want[0], h4.data.lines.length - 1);
    const c = Math.min(want[1], h4.data.cols - 1);
    const target = findCell(h4, r, c);
    if (target) focusEl(h4, target, Infinity);
  }, 0);
}
