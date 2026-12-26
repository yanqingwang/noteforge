/**
 * Markdown 表格编辑（表格工具条 + 单元格导航 + 行列增删）。
 *
 * 对标 Obsidian / Typora 的表格交互：
 *  - 鼠标：光标进入表格后，表格上方浮出一条工具条，点击增删行列；
 *  - 键盘：Tab / Shift-Tab 在单元格间移动（末格再 Tab 自动新增一行），
 *    Alt+↑/↓ 增行、Alt+Shift+↑/↓ 删行、Alt+←/→ 增列、Alt+Shift+←/→ 删列；
 *  - 增删列会同步修改表头、对齐行（| --- |）与所有数据行，保持表格合法。
 *
 * 表格识别：连续含 `|` 的行构成一块，且第二行必须是对齐行（仅 - : | 空格）。
 */
import { EditorView, ViewPlugin, keymap } from "@codemirror/view";
import type { ViewUpdate } from "@codemirror/view";
import { EditorSelection, Prec } from "@codemirror/state";
import type { EditorState, Extension } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import type { SyntaxNode } from "@lezer/common";
import { liveGridAt, liveTableFrom, refocusCell, tableCellEdit } from "./liveTable";

// ── 解析 ─────────────────────────────────────────────────────────────

/** 单元格内容区间（不含两侧空白与 `|`） */
export interface Cell {
  from: number;
  to: number;
}

interface Row {
  /** 行号（1-based） */
  number: number;
  from: number;
  to: number;
  cells: Cell[];
  /** 是否为对齐行（| --- | --- |） */
  delim: boolean;
  /** 是否以 `|` 开头（决定新增列的写法） */
  leadPipe: boolean;
  /** 行首缩进长度 */
  indent: number;
}

export interface TableInfo {
  from: number;
  to: number;
  rows: Row[];
  /** 光标所在行在 rows 中的下标；不在表格内为 -1 */
  rowIndex: number;
  colIndex: number;
  colCount: number;
  canDeleteCol: boolean;
  canDeleteRow: boolean;
}

/**
 * widget 里的行号（`data.lines` 下标，0 = 表头，不含对齐行）→ rows 下标。
 * rows 含对齐行：表头是 rows[0]，数据行 r（r >= 1）是 rows[r + 1]。
 */
export function rowsIndexFromWidgetRow(t: TableInfo, row: number): number {
  if (row <= 0) return 0;
  return Math.min(row + 1, t.rows.length - 1);
}

const DELIM_ONLY = /^[\s|:-]*-[\s|:-]*$/;

function isRowText(text: string): boolean {
  const t = text.trim();
  if (t === "" || !t.includes("|")) return false;
  if (t.startsWith("```")) return false; // 代码围栏不当作表格
  return true;
}

function isDelimText(text: string): boolean {
  const t = text.trim();
  return t.includes("-") && DELIM_ONLY.test(t);
}

function pipePositions(text: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "|" && (i === 0 || text[i - 1] !== "\\")) out.push(i);
  }
  return out;
}

/** 解析一行 → 单元格内容区间（doc 坐标） */
function parseCells(text: string, lineFrom: number): { cells: Cell[]; leadPipe: boolean; indent: number } {
  const pipes = pipePositions(text);
  const segs: Array<[number, number]> = [];
  let segStart = 0;
  let leadPipe = false;
  for (let k = 0; k < pipes.length; k++) {
    const p = pipes[k];
    if (k === 0 && text.slice(0, p).trim() === "") {
      leadPipe = true;
      segStart = p + 1;
      continue;
    }
    segs.push([segStart, p]);
    segStart = p + 1;
  }
  if (text.slice(segStart).trim() !== "") segs.push([segStart, text.length]);

  const cells: Cell[] = segs.map(([s, e]) => {
    let a = s;
    let b = e;
    while (a < b && (text[a] === " " || text[a] === "\t")) a++;
    while (b > a && (text[b - 1] === " " || text[b - 1] === "\t")) b--;
    return { from: lineFrom + a, to: lineFrom + b };
  });
  return { cells, leadPipe, indent: text.length - text.trimStart().length };
}

function parseRow(state: EditorState, number: number): Row | null {
  const line = state.doc.line(number);
  if (!isRowText(line.text)) return null;
  const { cells, leadPipe, indent } = parseCells(line.text, line.from);
  return { number, from: line.from, to: line.to, cells, delim: isDelimText(line.text), leadPipe, indent };
}

/** 光标是否在围栏代码块内（是则不提供表格操作） */
function insideCodeBlock(state: EditorState, pos: number): boolean {
  let node: SyntaxNode | null = null;
  try {
    node = syntaxTree(state).resolveInner(pos, -1);
  } catch {
    return false;
  }
  for (let n: SyntaxNode | null = node; n; n = n.parent) {
    if (n.name === "FencedCode" || n.name === "CodeBlock" || n.name === "CodeText") return true;
  }
  return false;
}

/** 找到 pos 所在的表格；不在表格内返回 null（导出供测试） */
export function findTableAt(state: EditorState, pos: number): TableInfo | null {
  const lineNo = state.doc.lineAt(pos).number;
  if (!isRowText(state.doc.line(lineNo).text)) return null;
  if (insideCodeBlock(state, pos)) return null;

  let start = lineNo;
  while (start > 1 && isRowText(state.doc.line(start - 1).text)) start--;
  let end = lineNo;
  while (end < state.doc.lines && isRowText(state.doc.line(end + 1).text)) end++;

  const rows: Row[] = [];
  for (let n = start; n <= end; n++) {
    const r = parseRow(state, n);
    if (!r) return null;
    rows.push(r);
  }
  // 第二行必须是对齐行，否则不是合法表格
  if (rows.length < 2 || !rows[1].delim) return null;

  const cur = rows.find((r) => r.number === lineNo)!;
  const rowIndex = rows.indexOf(cur);
  let colIndex = 0;
  for (let i = 0; i < cur.cells.length; i++) {
    if (pos <= cur.cells[i].to) {
      colIndex = i;
      break;
    }
    colIndex = i;
  }
  const colCount = rows[0].cells.length;
  return {
    from: rows[0].from,
    to: rows[rows.length - 1].to,
    rows,
    rowIndex,
    colIndex,
    colCount,
    canDeleteCol: colCount > 1,
    canDeleteRow: rows.length > 2,
  };
}

// ── 增删行列 ─────────────────────────────────────────────────────────

/** 新空行文本：沿用模板行的列数与缩进/首竖线风格 */
function emptyRowText(t: TableInfo, template: Row): string {
  const pad = " ".repeat(template.indent);
  const cells = Array.from({ length: t.colCount }, () => "").join(" | ");
  return template.leadPipe ? `${pad}| ${cells} |` : `${pad}${cells}`;
}

/** 对齐行新单元格的写法，跟随现有风格（`---` / `:---` / `:---:` / `---:`） */
function delimSample(state: EditorState, delimRow: Row): string {
  const c = delimRow.cells[0];
  if (!c) return "---";
  const text = state.sliceDoc(c.from, c.to).trim();
  return text.includes("-") ? text : "---";
}

/**
 * 聚焦单元格。select=true 时选中整格内容（Advanced Tables 行为：
 * Tab/Enter 进入新格后直接输入即可覆盖），空格退化为光标。
 */
function focusCell(view: EditorView, cell: Cell, select = false) {
  view.dispatch({
    selection: select && cell.to > cell.from
      ? EditorSelection.range(cell.from, cell.to)
      : EditorSelection.single(cell.to),
    scrollIntoView: true,
  });
}

/** 正在编辑的单元格（live 模式下源码光标固定在表头行，行列号以它为准） */
export interface GridRef {
  row: number;
  col: number;
}

function tableAt(view: EditorView, grid?: GridRef): TableInfo | null {
  let t = findTableAt(view.state, view.state.selection.main.head);
  // 源码光标不在表格行上（工具条刚抢走焦点 / 光标停在 widget 端点）：
  // 按正在编辑的 live 表格兜底定位（只按表格本身，不信 widget 里的焦点格）
  if (!t && grid) t = liveTable(view);
  if (t && grid) {
    t.rowIndex = rowsIndexFromWidgetRow(t, grid.row);
    t.colIndex = Math.min(grid.col, t.colCount - 1);
  }
  return t;
}

/** 正在编辑的 live 表格的文档结构（行列号未覆盖） */
function liveTable(view: EditorView): TableInfo | null {
  const from = liveTableFrom(view);
  if (from < 0) return null;
  return findTableAt(view.state, view.state.doc.lineAt(Math.min(from, view.state.doc.length)).from);
}

/** 在当前行上方 / 下方插入空行 */
export function insertRow(view: EditorView, where: "above" | "below", grid?: GridRef): boolean {
  const t = tableAt(view, grid);
  if (!t) return false;
  // 对齐行不是数据行：以其相邻的数据行为基准
  let idx = t.rowIndex;
  if (t.rows[idx].delim) idx = Math.max(0, idx - 1);
  const anchor = t.rows[idx];
  const text = emptyRowText(t, anchor);
  const at = where === "above" ? anchor.from : anchor.to;
  const insert = where === "above" ? `${text}\n` : `\n${text}`;
  view.dispatch({ changes: { from: at, to: at, insert }, scrollIntoView: true });
  const line = view.state.doc.line(where === "above" ? anchor.number : anchor.number + 1);
  const parsed = parseCells(line.text, line.from);
  if (parsed.cells.length) focusCell(view, parsed.cells[0]);
  else view.dispatch({ selection: EditorSelection.single(line.from) });
  return true;
}

/** 删除当前数据行（表头与对齐行不可删） */
export function deleteRow(view: EditorView, grid?: GridRef): boolean {
  const t = tableAt(view, grid);
  if (!t || !t.canDeleteRow) return false;
  let idx = t.rowIndex;
  if (t.rows[idx].delim) idx -= 1;
  if (idx < 2) return false; // rows[0]=表头 rows[1]=对齐行
  const row = t.rows[idx];
  // 末行删除需连同上一行的换行符，否则会留下一个空行
  const from = row.number < view.state.doc.lines ? row.from : t.rows[idx - 1].to;
  const to = row.number < view.state.doc.lines ? row.to + 1 : row.to;
  const fallback = view.state.doc.line(t.rows[idx - 1].number);
  const fbParsed = parseCells(fallback.text, fallback.from);
  const keepCol = Math.min(t.colIndex, fbParsed.cells.length - 1);
  view.dispatch({ changes: { from, to }, scrollIntoView: true });
  if (fbParsed.cells.length) focusCell(view, fbParsed.cells[Math.max(0, keepCol)]);
  return true;
}

/** 在当前列左侧 / 右侧插入一列（表头、对齐行、数据行同步） */
export function insertCol(view: EditorView, where: "left" | "right", grid?: GridRef): boolean {
  const t = tableAt(view, grid);
  if (!t) return false;
  const state = view.state;
  const j = where === "left" ? t.colIndex : t.colIndex + 1;
  const mark = delimSample(state, t.rows[1]);
  const changes: { from: number; to: number; insert: string }[] = [];

  for (const row of t.rows) {
    if (row.delim) {
      // 对齐行的新格必须含 '-'，否则表格失效
      if (where === "left") {
        const at = row.leadPipe ? row.from + row.indent + 1 : row.from + row.indent;
        changes.push({ from: at, to: at, insert: row.leadPipe ? ` ${mark} |` : `| ${mark} | ` });
      } else {
        changes.push({ from: row.to, to: row.to, insert: row.leadPipe ? ` ${mark} |` : ` | ${mark}` });
      }
    } else if (where === "left") {
      // 带首竖线：插到首竖线之后；无首竖线：插到行首
      const at = row.leadPipe ? row.from + row.indent + 1 : row.from + row.indent;
      changes.push({ from: at, to: at, insert: row.leadPipe ? "  |" : "| " });
    } else {
      changes.push({ from: row.to, to: row.to, insert: row.leadPipe ? "  |" : " |" });
    }
  }
  if (!changes.length) return false;
  view.dispatch({ changes, scrollIntoView: true });
  const header = view.state.doc.line(t.rows[0].number);
  const parsed = parseCells(header.text, header.from);
  if (parsed.cells.length > j) focusCell(view, parsed.cells[j]);
  return true;
}

/** 删除当前列（表头、对齐行、数据行同步） */
export function deleteCol(view: EditorView, grid?: GridRef): boolean {
  const t = tableAt(view, grid);
  if (!t || !t.canDeleteCol) return false;
  const j = t.colIndex;
  const changes: { from: number; to: number }[] = [];

  for (const row of t.rows) {
    if (row.cells.length <= 1) continue;
    if (j > 0) {
      // 去掉「前格内容末尾 → 本格内容末尾」：即分隔竖线 + 本格内容
      changes.push({ from: row.cells[j - 1].to, to: row.cells[j].to });
    } else {
      // 首列：只删「首列内容 + 紧随的竖线与空格」，保留行首竖线
      const from = row.leadPipe ? row.cells[0].from : row.from;
      changes.push({ from, to: row.cells[1].from });
    }
  }
  if (!changes.length) return false;
  const anchorRow = t.rows[0];
  view.dispatch({ changes, scrollIntoView: true });
  const header = view.state.doc.line(anchorRow.number);
  const parsed = parseCells(header.text, header.from);
  if (parsed.cells.length) focusCell(view, parsed.cells[Math.min(j, parsed.cells.length - 1)]);
  return true;
}

// ── 列对齐 ───────────────────────────────────────────────────────────

/** markdown 的列对齐由对齐行决定：--- 左 / :---: 中 / ---: 右 */
export type ColumnAlign = "left" | "center" | "right";

const ALIGN_CYCLE: ColumnAlign[] = ["left", "center", "right"];

/** 生成对齐标记，保留原有虚线宽度（至少 3 个） */
function alignMarker(align: ColumnAlign, width = 3): string {
  const w = Math.max(3, width);
  const dashes = "-".repeat(w);
  if (align === "center") return `:${dashes}:`;
  if (align === "right") return `${dashes}:`;
  return dashes;
}

/** 读取当前列的对齐方式（不在表格内返回 left） */
export function columnAlignAt(view: EditorView, colIndex?: number): ColumnAlign {
  const t = tableAt(view);
  if (!t) return "left";
  const delim = t.rows[1];
  if (!delim?.delim) return "left";
  const cell = delim.cells[colIndex ?? t.colIndex];
  if (!cell) return "left";
  const raw = view.state.sliceDoc(cell.from, cell.to).trim();
  const hasLeft = raw.startsWith(":");
  const hasRight = raw.endsWith(":");
  if (hasLeft && hasRight) return "center";
  if (hasRight) return "right";
  return "left";
}

/** 设置当前列的对齐（只改对齐行那一格，标准 markdown 做法） */
export function setColumnAlign(view: EditorView, align: ColumnAlign, grid?: GridRef): boolean {
  const t = tableAt(view, grid);
  if (!t) return false;
  const delim = t.rows[1];
  if (!delim?.delim) return false;
  const cell = delim.cells[t.colIndex];
  if (!cell) return false;
  const raw = view.state.sliceDoc(cell.from, cell.to);
  const width = (raw.match(/-/g) || []).length;
  const marker = alignMarker(align, width);
  view.dispatch({
    changes: { from: cell.from, to: cell.to, insert: marker },
    selection: EditorSelection.single(cell.from + marker.length),
    scrollIntoView: true,
  });
  return true;
}

/** 循环切换：左 → 中 → 右 → 左 */
export function cycleColumnAlign(view: EditorView, grid?: GridRef): boolean {
  const t = tableAt(view, grid);
  if (!t) return false;
  const cur = columnAlignAt(view, t.colIndex);
  const next = ALIGN_CYCLE[(ALIGN_CYCLE.indexOf(cur) + 1) % ALIGN_CYCLE.length];
  return setColumnAlign(view, next, grid);
}

const ALIGN_LABEL: Record<ColumnAlign, string> = { left: "左", center: "中", right: "右" };

// ── 单元格导航（Tab / Shift-Tab）─────────────────────────────────────

/** 按阅读顺序列出可编辑单元格（跳过对齐行） */
function editableCells(t: TableInfo): Cell[] {
  const out: Cell[] = [];
  for (const row of t.rows) {
    if (row.delim) continue;
    for (const c of row.cells) out.push(c);
  }
  return out;
}

export function tableNavigate(view: EditorView, dir: 1 | -1): boolean {
  const t = findTableAt(view.state, view.state.selection.main.head);
  if (!t) return false;
  const cells = editableCells(t);
  if (!cells.length) return false;
  const head = view.state.selection.main.head;

  if (dir === 1) {
    // 严格取「起点在光标之后」的格：光标在格中部时 Tab 也能前进到下一格
    for (const c of cells) {
      if (c.from > head) {
        focusCell(view, c, true);
        return true;
      }
    }
    // 末格再 Tab → 新增一行并进入新行首格
    return insertRow(view, "below");
  }
  // 严格取「终点在光标之前」的格：否则会反复选中当前格（原实现卡死的根因）
  for (let i = cells.length - 1; i >= 0; i--) {
    if (cells[i].to < head) {
      focusCell(view, cells[i], true);
      return true;
    }
  }
  return false; // 首格前 Shift+Tab 交回默认行为
}

/** 对齐行的列样式（宽度含冒号） */
function delimCellText(w: number, a: "left" | "center" | "right"): string {
  const w2 = Math.max(3, w);
  if (a === "center") return ":" + "-".repeat(w2 - 2) + ":";
  if (a === "right") return "-".repeat(w2 - 1) + ":";
  return "-".repeat(w2);
}

function padCell(s: string, w: number, a: "left" | "center" | "right"): string {
  const n = Math.max(0, w - s.length);
  if (a === "right") return " ".repeat(n) + s;
  if (a === "center") {
    const l = Math.floor(n / 2);
    return " ".repeat(l) + s + " ".repeat(n - l);
  }
  return s + " ".repeat(n);
}

/**
 * 对齐整张表格（Advanced Tables 的核心体验）：
 * 列宽取每列最宽单元格，按对齐行声明的对齐方式补空格，整表重排。
 * 返回 true 表示文档已被重排（光标经 mapPos 保留）。
 */
export function formatTableAt(view: EditorView): boolean {
  // 格内编辑时源码光标停在表头行（仍在表内，直接可用）；兜底给工具条用
  const t = findTableAt(view.state, view.state.selection.main.head) ?? liveTable(view);
  return t ? formatTableInfo(view, t) : false;
}

/** 对齐指定的表格区间（光标可以不在表内；离开表格时自动对齐用） */
export function formatTableSpan(view: EditorView, from: number): boolean {
  const pos = Math.min(Math.max(from, 0), Math.max(0, view.state.doc.length - 1));
  const t = findTableAt(view.state, pos);
  return t ? formatTableInfo(view, t) : false;
}

function formatTableInfo(view: EditorView, t: TableInfo): boolean {
  const rows = t.rows;
  if (rows.length < 2 || !rows[1].delim) return false;
  const state = view.state;

  const colCount = Math.max(...rows.map(r => r.cells.length));
  if (colCount < 1) return false;

  // 对齐方式来自对齐行
  const aligns: Array<"left" | "center" | "right"> = [];
  for (let i = 0; i < colCount; i++) {
    const c = rows[1].cells[i];
    const s = c ? state.sliceDoc(c.from, c.to) : "---";
    const l = s.startsWith(":"), r = s.endsWith(":");
    aligns.push(l && r ? "center" : r ? "right" : "left");
  }

  // 每列最宽单元格
  const cellText = rows.map(r => r.cells.map(c => state.sliceDoc(c.from, c.to)));
  const widths: number[] = [];
  for (let i = 0; i < colCount; i++) {
    let w = 3;
    for (const cells of cellText) if (i < cells.length) w = Math.max(w, cells[i].length);
    widths.push(w);
  }

  const lines = rows.map((_row, ri) => {
    const parts: string[] = [];
    for (let i = 0; i < colCount; i++) {
      const a = aligns[i] ?? "left";
      if (ri === 1) parts.push(delimCellText(widths[i], a));
      else parts.push(padCell(cellText[ri][i] ?? "", widths[i], ri === 0 ? "left" : a));
    }
    const body = parts.join(" | ");
    return "| " + body + " |";
  });

  const newText = lines.join("\n");
  const oldText = state.sliceDoc(t.from, t.to);
  if (newText === oldText) return false;

  // 光标保留：按「行 / 列 / 格内偏移」直接映射到新文本同格同偏移。
  // 不能用 mapPos —— 整表是一次大替换，格内位置会被吸到替换区间末尾。
  const head = state.selection.main.head;
  const headLineNo = state.doc.lineAt(head).number;
  let headRow = rows.findIndex(r => r.number === headLineNo);
  if (headRow < 0) headRow = 0;
  const srcRow = rows[headRow];
  let srcCol = 0;
  for (let i = 0; i < srcRow.cells.length; i++) {
    srcCol = i;
    if (head <= srcRow.cells[i].to) break;
  }
  const srcCell = srcRow.cells[srcCol];
  const srcLen = srcCell ? state.sliceDoc(srcCell.from, srcCell.to).length : 0;
  const srcOff = srcCell ? Math.max(0, Math.min(head - srcCell.from, srcLen)) : 0;
  // 新行内格子起始偏移：| + 空格，格间以 " | " 分隔
  let cellStart = 2;
  for (let i = 0; i < srcCol; i++) cellStart += widths[i] + 3;
  const newLineStart = t.from + lines.slice(0, headRow).reduce((s, l) => s + l.length + 1, 0);
  const anchor = Math.max(0, Math.min(
    newLineStart + cellStart + Math.min(srcOff, widths[srcCol]),
    state.doc.length - (t.to - t.from) + newText.length,
  ));

  const changes = { from: t.from, to: t.to, insert: newText };
  view.dispatch({ changes, selection: EditorSelection.single(anchor), scrollIntoView: true });
  return true;
}

/** Enter：在当前行下方新建一行并进入首格（Advanced Tables 行为） */
export function tableNewRow(view: EditorView): boolean {
  const t = findTableAt(view.state, view.state.selection.main.head);
  if (!t) return false;
  return insertRow(view, "below");
}

/**
 * Enter：移到下一行同列（像 Excel）；已是最后一行时新建行。
 * 有选区时不接管（让默认行为替换选区文本）。返回 false 交回默认换行。
 */
export function tableEnter(view: EditorView): boolean {
  const sel = view.state.selection.main;
  if (!sel.empty) return false;
  const t = findTableAt(view.state, sel.head);
  if (!t) return false;
  const last = t.rows.length - 1;
  const col = Math.min(t.colIndex, t.colCount - 1);
  if (t.rowIndex >= last) {
    // 最后一行 → 新建行并进入同列
    if (!insertRow(view, "below")) return false;
    const t2 = findTableAt(view.state, view.state.selection.main.head);
    if (t2) {
      const row = t2.rows[t2.rowIndex];
      const cell = row.cells[Math.min(col, row.cells.length - 1)];
      if (cell) focusCell(view, cell);
    }
    return true;
  }
  // 下一数据行（跳过对齐行）
  let next = t.rowIndex + 1;
  if (t.rows[next].delim) next += 1;
  const row = t.rows[next];
  const cell = row.cells[Math.min(col, row.cells.length - 1)];
  if (cell) focusCell(view, cell, true);
  return true;
}

// ── 工具条（鼠标操作）────────────────────────────────────────────────

/**
 * 悬浮工具条。
 * 不用 decoration 承载：CM6 禁止插件提供块级装饰（RangeError: Block
 * decorations may not be specified via plugins），故由 ViewPlugin 直接把浮层
 * 挂到 view.dom 上，按 coordsAtPos 定位到当前表格上方。
 *
 * 稳定性：按钮 DOM 只在构造时创建一次，update 只改 disabled/文案/显隐 ——
 * 光标每次移动不再重建 9 个按钮（避免 GC 抖动与悬停态丢失）。
 */
class TableFloater {
  private el: HTMLDivElement;
  private disposers: (() => void)[] = [];

  private view: EditorView;
  /** 按钮与文案更新函数（update 时刷新 disabled / 对齐标签） */
  private syncs: Array<(t: TableInfo | null, view: EditorView) => void> = [];

  constructor(view: EditorView) {
    this.view = view;
    const el = document.createElement("div");
    el.className = "nf-table-bar";
    el.setAttribute("style", [
      "position:absolute", "z-index:20", "display:none", "align-items:center", "gap:2px",
      "padding:2px 4px", "background:#f2f3f5", "border:1px solid #e3e5e8", "border-radius:4px",
      "box-shadow:0 1px 3px rgba(0,0,0,0.12)", "font-size:11px", "line-height:1.6", "white-space:nowrap",
      "max-width:calc(100vw - 16px)", "overflow-x:auto",
    ].join(";"));
    this.el = el;
    // 浮层用 position:absolute 挂在 view.dom 上，确保它是定位父级
    if (!view.dom.style.position) view.dom.style.position = "relative";
    view.dom.appendChild(el);

    const btn = (label: string, title: string, run: (view: EditorView, grid: GridRef | null) => void) => {
      el.appendChild(this.makeButton(label, title, run));
    };
    const sep = () => el.appendChild(this.sep());

    btn("＋行↑", "在表格上方插入一行（Alt+↑）", (v, g) => insertRow(v, "above", g ?? undefined));
    btn("＋行↓", "在表格下方插入一行（Alt+↓）", (v, g) => {
      // 工具条语义是「表格下方」：在中间行编辑时直接插到表格末尾
      const t = g ? liveTable(v) : null;
      const last = t ? t.rows.length - 1 : 0;
      insertRow(v, "below", g ? { row: Math.max(g.row, last), col: g.col } : undefined);
    });
    btn("－行", "删除当前行（Alt+Shift+↑ / ↓）", (v, g) => deleteRow(v, g ?? undefined));
    sep();
    btn("＋列←", "在左侧插入一列（Alt+←）", (v, g) => insertCol(v, "left", g ?? undefined));
    btn("＋列→", "在右侧插入一列（Alt+→）", (v, g) => insertCol(v, "right", g ?? undefined));
    btn("－列", "删除当前列（Alt+Shift+← / →）", (v, g) => deleteCol(v, g ?? undefined));
    sep();
    btn(`对齐:${ALIGN_LABEL.left}`, "切换当前列对齐：左 → 中 → 右（Alt+Shift+A；也可 Alt+Shift+L / C / R 直接指定）",
      (v, g) => cycleColumnAlign(v, g ?? undefined));
    sep();
    btn("⇔", "对齐整张表格：列宽按最宽单元格（Alt+Shift+F）", (v) => formatTableAt(v));

    const onScroll = () => this.schedulePosition(view);
    view.scrollDOM.addEventListener("scroll", onScroll, { passive: true });
    this.disposers.push(() => view.scrollDOM.removeEventListener("scroll", onScroll));
  }

  /**
   * 读布局（coordsAtPos / offsetWidth）在 CM6 的 update 阶段会抛
   * "Reading the editor layout isn't allowed during an update"，并让整个插件
   * 被判崩溃销毁 —— 因此定位一律延后到下一帧。
   */
  private pending = 0;
  private schedulePosition(view: EditorView) {
    if (this.pending) return;
    const raf = typeof requestAnimationFrame === "function"
      ? requestAnimationFrame
      : (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as unknown as number;
    this.pending = raf(() => {
      this.pending = 0;
      this.position(view);
    });
  }

  private position(view: EditorView) {
    if (this.el.dataset.active !== "1") return;
    const t = findTableAt(view.state, view.state.selection.main.head);
    if (!t) {
      this.el.style.display = "none";
      this.el.dataset.active = "";
      return;
    }
    const coords = view.coordsAtPos(t.from);
    const host = view.dom.getBoundingClientRect();
    if (!coords) {
      this.el.style.display = "none";
      return;
    }
    this.el.style.display = "flex";
    const w = this.el.offsetWidth || 220;
    const h = this.el.offsetHeight || 24;
    // live 模式下源码区间被 <table> widget 取代：coordsAtPos 给的是被替换的
    // 空区域，浮层会压到别的段落上。改用渲染出来的表格外框定位。
    const rendered = view.contentDOM.querySelector<HTMLElement>(".lp-live-table");
    const box = rendered ? rendered.getBoundingClientRect() : null;
    const hostRight = host.left + host.width;
    if (box && box.right + 8 + w <= hostRight) {
      // 表格右侧有空位：停靠在右上角，不遮挡正文
      this.el.style.left = `${box.right + 8 - host.left}px`;
      this.el.style.top = `${box.top - host.top}px`;
    } else if (box && box.top - h - 6 >= host.top) {
      // 表格上方通常有空段落开，优先停上面：停在下方会压住紧跟的标题
      this.el.style.left = `${Math.max(0, Math.min(box.left - host.left, Math.max(0, host.width - w)))}px`;
      this.el.style.top = `${box.top - h - 6 - host.top}px`;
    } else if (box && box.bottom + 4 + h <= host.top + host.height) {
      // 上方也放不下：停到表格下方
      this.el.style.left = `${Math.max(0, Math.min(box.left - host.left, Math.max(0, host.width - w)))}px`;
      this.el.style.top = `${box.bottom + 4 - host.top}px`;
    } else {
      const left = box ? box.left : coords.left;
      const top = box ? box.top : coords.top;
      this.el.style.left = `${Math.max(0, Math.min(left - host.left, Math.max(0, host.width - w)))}px`;
      this.el.style.top = `${Math.max(0, top - host.top - h - 4)}px`;
    }
  }

  private makeButton(
    label: string,
    title: string,
    run: (view: EditorView, grid: GridRef | null) => void,
  ): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.title = title;
    b.className = "nf-table-btn";
    b.setAttribute("style", [
      "font-size:11px", "padding:0 6px", "border:1px solid transparent", "border-radius:3px",
      "background:transparent", "color:#444", "cursor:pointer",
    ].join(";"));
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", (e) => {
      e.preventDefault();
      if (b.disabled) return;
      const view = this.view;
      // 格内编辑时源码光标固定在表头行：行列号以正在编辑的格为准
      const grid = liveGridAt(view);
      run(view, grid);
      if (grid) refocusCell(view, grid);
      // 动作可能改文档 → 立即按新状态刷新全部按钮（禁用态/对齐标签）
      this.update(view);
    });
    // 状态同步器：update 时按当前表格信息刷新该按钮
    this.syncs.push((t, view) => {
      if (label === "－行") b.disabled = !t || !t.canDeleteRow;
      else if (label === "－列") b.disabled = !t || !t.canDeleteCol;
      else if (label.startsWith("对齐")) b.textContent = `对齐:${ALIGN_LABEL[columnAlignAt(view)]}`;
      if (b.disabled) { b.style.color = "#bbb"; b.style.cursor = "default"; }
      else { b.style.color = "#444"; b.style.cursor = "pointer"; }
    });
    return b;
  }

  private sep(): HTMLSpanElement {
    const s = document.createElement("span");
    s.className = "nf-table-sep";
    s.setAttribute("style", "width:1px;height:14px;background:#d8dbde;margin:0 3px");
    return s;
  }

  update(view: EditorView) {
    const t = findTableAt(view.state, view.state.selection.main.head);
    if (!t) {
      this.el.style.display = "none";
      this.el.dataset.active = "";
      return;
    }
    this.el.dataset.active = "1";
    this.el.style.display = "flex";
    // 格内编辑时列号以正在编辑的格为准（源码光标固定在表头行）
    const grid = liveGridAt(view);
    if (grid) {
      t.rowIndex = rowsIndexFromWidgetRow(t, grid.row);
      t.colIndex = Math.min(grid.col, t.colCount - 1);
    }
    for (const sync of this.syncs) sync(t, view);
    // 上一帧的定位可能早于布局稳定（live 表格首帧还没渲染出来），
    // 之后如果这轮 update 没再排一次，浮层就会停在错误位置。
    this.pending = 0;
    this.schedulePosition(view);
  }

  destroy() {
    for (const d of this.disposers) d();
    this.el.remove();
  }
}

const tableToolbarPlugin = ViewPlugin.fromClass(
  class {
    floater: TableFloater;
    constructor(view: EditorView) {
      this.floater = new TableFloater(view);
      this.floater.update(view);
    }
    update(u: { view: EditorView }) {
      this.floater.update(u.view);
    }
    destroy() {
      this.floater.destroy();
    }
  },
);

/** 输入暂停后自动对齐的延时（ms） */
const AUTO_FORMAT_MS = 350;

/**
 * 自动对齐（Advanced Tables 招牌体验）：
 *  - 在表格内输入并停顿 AUTO_FORMAT_MS → 整表对齐（光标经 mapPos 保留）；
 *  - 光标离开刚编辑过的表格 → 立即对齐一次；
 *  - IME 组合输入期间不触发（中文输入不打断），组合结束后下一条更新会重新安排；
 *  - formatTableInfo 幂等（无变化不 dispatch），不会自触发死循环。
 */
const tableAutoFormatPlugin = ViewPlugin.fromClass(
  class {
    private timer: ReturnType<typeof setTimeout> | undefined;
    private dead = false;
    /** 光标最近所在表格区间（离开时对其补一次对齐） */
    private prevTable: { from: number; to: number } | null = null;

    update(u: ViewUpdate) {
      const view = u.view;
      const sel = view.state.selection.main;

      // 即输即显的格内编辑由表格 widget 负责排版，不做源码列宽对齐
      // （整表重排会让格内光标跳动）
      const fromCell = u.transactions.some(tr => tr.annotation(tableCellEdit));
      if (u.docChanged) {
        // 撤销/重做不改表格源码排版（重排会让历史里的内容「复活」，撤销失效）
        const fromHistory = u.transactions.some(tr =>
          tr.isUserEvent("undo") || tr.isUserEvent("redo"));
        if (fromCell || fromHistory) {
          this.clearTimer();
          this.prevTable = null;
          return;
        }
        // 记录当前表格；仅空光标（单点）时安排自动对齐
        const t = sel.empty ? findTableAt(view.state, sel.head) : null;
        this.prevTable = t ? { from: t.from, to: t.to } : null;
        if (t && !view.composing) this.schedule(view);
        return;
      }
      if (u.selectionSet || u.focusChanged) {
        const now = sel.empty ? findTableAt(view.state, sel.head) : null;
        const was = this.prevTable;
        this.prevTable = now ? { from: now.from, to: now.to } : null;
        // 光标移出之前的表格 → 补一次对齐（未对齐才有实际改动）。
        // 不能在 update 阶段 dispatch（CM6 禁止），用 microtask 延后一拍；
        // 期间文档再变化则放弃（位置已失效）。
        if (was && sel.empty && !(sel.head >= was.from && sel.head <= was.to)) {
          this.clearTimer();
          const doc = view.state.doc;
          queueMicrotask(() => {
            if (this.dead || view.state.doc !== doc) return;
            try { formatTableSpan(view, was.from); } catch { /* 视图销毁等竞态 */ }
          });
        }
      }
    }

    private schedule(view: EditorView) {
      this.clearTimer();
      this.timer = setTimeout(() => {
        this.timer = undefined;
        if (this.dead) return;
        if (view.composing) { this.schedule(view); return; } // IME 进行中顺延
        try { formatTableAt(view); } catch { /* 视图销毁等竞态 */ }
      }, AUTO_FORMAT_MS);
    }

    private clearTimer() {
      if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    }

    destroy() {
      this.dead = true;
      this.clearTimer();
    }
  },
);

/**
 * 光标停在即输即显表格的格内编辑器上：Enter/Tab 归格内编辑器，
 * 不能让源码级的插行/换格逻辑接管（否则表格会被改坏）。
 */
function cellEdit(view: EditorView): boolean {
  const el = view.contentDOM.ownerDocument.activeElement as any;
  const tile = el && typeof el.cmTile === "object" ? el.cmTile : null;
  return !!(tile && typeof tile.isWidget === "function" && tile.isWidget());
}

/** 表格编辑扩展：悬浮工具条（鼠标）+ 快捷键（Prec.highest 压过 indentWithTab / 默认键位） */
export function tableEditing(): Extension {
  return [
    tableToolbarPlugin,
    tableAutoFormatPlugin,
    Prec.highest(
      keymap.of([
        // Tab 导航前先对齐整表（Advanced Tables 行为）；再按新文档重新定位单元格
        { key: "Tab", run: (v: EditorView) => cellEdit(v) ? false : (formatTableAt(v), tableNavigate(v, 1)) },
        { key: "Shift-Tab", run: (v: EditorView) => cellEdit(v) ? false : (formatTableAt(v), tableNavigate(v, -1)) },
        { key: "Enter", run: (v: EditorView) => !cellEdit(v) && tableEnter(v) },
        { key: "Alt-Shift-f", run: (v: EditorView) => formatTableAt(v) },
        { key: "Alt-ArrowUp", run: (v: EditorView) => insertRow(v, "above") },
        { key: "Alt-ArrowDown", run: (v: EditorView) => insertRow(v, "below") },
        { key: "Alt-Shift-ArrowUp", run: (v: EditorView) => deleteRow(v) },
        { key: "Alt-Shift-ArrowDown", run: (v: EditorView) => deleteRow(v) },
        { key: "Alt-ArrowLeft", run: (v: EditorView) => insertCol(v, "left") },
        { key: "Alt-ArrowRight", run: (v: EditorView) => insertCol(v, "right") },
        { key: "Alt-Shift-ArrowLeft", run: (v: EditorView) => deleteCol(v) },
        { key: "Alt-Shift-ArrowRight", run: (v: EditorView) => deleteCol(v) },
        { key: "Alt-Shift-a", run: (v: EditorView) => cycleColumnAlign(v) },
        { key: "Alt-Shift-l", run: (v: EditorView) => setColumnAlign(v, "left") },
        { key: "Alt-Shift-c", run: (v: EditorView) => setColumnAlign(v, "center") },
        { key: "Alt-Shift-r", run: (v: EditorView) => setColumnAlign(v, "right") },
      ]),
    ),
  ];
}

// ── 插入表格 / 粘贴转换（Excel、网页表格）──────────────────────────

/** 生成一行 `| a | b |`；单元格里的 `|` 转义、换行转空格 */
export function buildMarkdownRow(cells: string[]): string {
  const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  return "| " + cells.map(esc).join(" | ") + " |";
}

/** rows → 完整 Markdown 表格文本（首行表头 + 对齐行） */
export function buildMarkdownTable(rows: string[][]): string {
  if (!rows.length) return "";
  const colCount = Math.max.apply(null, rows.map(r => r.length));
  const pad = (r: string[]) => Array.from({ length: colCount }, (_, i) => {
    const v = r[i] ?? "";
    return v.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  });
  const lines = [buildMarkdownRow(pad(rows[0])), buildMarkdownRow(Array.from({ length: colCount }, () => "---"))];
  for (const r of rows.slice(1)) lines.push(buildMarkdownRow(pad(r)));
  return lines.join("\n");
}

/** 在光标所在行末插入 rows×cols 的空表格（默认列1..列N 表头 + rows-1 空数据行） */
export function insertTableAt(view: EditorView, rows: number, cols: number): boolean {
  rows = Math.max(1, Math.min(rows, 30));
  cols = Math.max(1, Math.min(cols, 20));
  const pos = view.state.selection.main.head;
  const line = view.state.doc.lineAt(pos);
  const indent = line.text.slice(0, line.text.length - line.text.trimStart().length);
  const header = Array.from({ length: cols }, (_, i) => "列" + (i + 1));
  const delim = Array.from({ length: cols }, () => "---");
  // rows 含表头与对齐行：选 3×2 = 表头 + 对齐 + 1 行数据
  const body = Array.from({ length: Math.max(0, rows - 2) }, () => Array.from({ length: cols }, () => ""));
  const table = [buildMarkdownRow(header), buildMarkdownRow(delim),
    ...body.map(r => buildMarkdownRow(r))].map(l => indent + l).join("\n");
  const at = line.to;
  const lead = line.text.trim() === "" ? "" : "\n";
  view.dispatch({ changes: { from: at, insert: lead + table }, scrollIntoView: true });
  const first = view.state.doc.lineAt(at + lead.length + 1);
  const parsed = parseCells(first.text, first.from);
  if (parsed.cells.length) focusCell(view, parsed.cells[0]);
  return true;
}

/** HTML 表格 → 二维数组（首个 table；忽略嵌套表格内的行） */
export function htmlToRows(html: string): string[][] | null {
  if (typeof DOMParser === "undefined") return null;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const table = doc.querySelector("table");
  if (!table) return null;
  const rows: string[][] = [];
  for (const tr of Array.from(table.querySelectorAll("tr"))) {
    if (tr.closest("table") !== table) continue; // 嵌套表格的行不重复收集
    const cells = Array.from(tr.querySelectorAll("th,td")).map(c =>
      (c.textContent ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim());
    if (cells.length) rows.push(cells);
  }
  return rows.length ? rows : null;
}

/** TSV（Excel 的 text/plain）→ 二维数组；至少一行含制表符才算表格 */
export function tsvToRows(text: string): string[][] | null {
  const lines = text.replace(/\r\n?/g, "\n").split("\n").filter(l => l.trim() !== "");
  if (!lines.length) return null;
  const rows = lines.map(l => l.split("\t").map(c => c.trim()));
  if (!rows.some(r => r.length > 1)) return null;
  return rows;
}

/** rows → 在光标行末插入 Markdown 表格 */
export function insertMarkdownRowsAt(view: EditorView, rows: string[][]): boolean {
  const pos = view.state.selection.main.head;
  const line = view.state.doc.lineAt(pos);
  const lead = line.text.trim() === "" ? "" : "\n";
  view.dispatch({ changes: { from: line.to, insert: lead + buildMarkdownTable(rows) + "\n" }, scrollIntoView: true });
  return true;
}

/** 粘贴：Excel/网页表格 → Markdown 表格。返回 true 表示已接管 */
export function pasteTableFromClipboard(view: EditorView, event: ClipboardEvent): boolean {
  const cd = event.clipboardData;
  if (!cd) return false;
  const html = cd.getData("text/html") || "";
  let rows: string[][] | null = null;
  if (/<table[\s>]/i.test(html)) rows = htmlToRows(html);
  if (!rows) {
    const plain = cd.getData("text/plain") || "";
    if (plain.includes("\t") && plain.includes("\n")) rows = tsvToRows(plain);
  }
  if (!rows || !rows.length) return false;
  event.preventDefault();
  insertMarkdownRowsAt(view, rows);
  return true;
}

// ── 编辑器右键菜单（插入表格 / 表格操作）────────────────────────────

interface PopupItem { label?: string; title?: string; divider?: boolean; header?: string; disabled?: boolean; action?: () => void; }

let popupClose: (() => void) | null = null;

function closeEditorPopup(): void {
  if (popupClose) popupClose();
  popupClose = null;
}

const POPUP_STYLE = [
  "position:absolute", "z-index:60", "min-width:190px", "background:#fff", "color:#333",
  "border:1px solid #d8dbe0", "border-radius:6px", "padding:4px",
  "box-shadow:0 6px 20px rgba(0,0,0,0.16)", "font-size:12px", "line-height:1.5",
].join(";");

function popupAppend(host: HTMLDivElement, item: PopupItem, view: EditorView): void {
  if (item.divider) {
    const div = document.createElement("div");
    div.setAttribute("style", "height:1px;background:#eceef1;margin:3px 6px");
    host.appendChild(div);
    return;
  }
  if (item.header) {
    const h = document.createElement("div");
    h.setAttribute("style", "padding:3px 8px;font-size:10px;color:#98a0ab;letter-spacing:.4px");
    h.textContent = item.label ?? "";
    host.appendChild(h);
    return;
  }
  const el = document.createElement("div");
  el.setAttribute("style", "padding:5px 9px;border-radius:4px;cursor:pointer;white-space:nowrap");
  el.textContent = item.label ?? "";
  if (item.title) el.title = item.title;
  el.addEventListener("mouseenter", () => { el.style.background = "#eef2f7"; });
  el.addEventListener("mouseleave", () => { el.style.background = ""; });
  el.addEventListener("click", (e) => {
    e.preventDefault();
    closeEditorPopup();
    item.action?.();
    view.focus();
  });
  host.appendChild(el);
}

function popupAt(view: EditorView, x: number, y: number, build: (host: HTMLDivElement) => void): void {
  closeEditorPopup();
  const host = document.createElement("div");
  host.className = "nf-editor-menu";
  host.setAttribute("style", POPUP_STYLE);
  build(host);
  if (!view.dom.style.position) view.dom.style.position = "relative";
  view.dom.appendChild(host);

  const close = () => {
    host.remove();
    document.removeEventListener("mousedown", onDown, true);
    window.removeEventListener("keydown", onKey);
    view.scrollDOM.removeEventListener("scroll", onScroll);
    window.removeEventListener("resize", onScroll);
  };
  const onDown = (e: MouseEvent) => { if (!host.contains(e.target as Node)) close(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { close(); view.focus(); } };
  const onScroll = () => close();
  document.addEventListener("mousedown", onDown, true);
  window.addEventListener("keydown", onKey);
  view.scrollDOM.addEventListener("scroll", onScroll);
  window.addEventListener("resize", onScroll);
  popupClose = close;

  const hostRect = view.dom.getBoundingClientRect();
  const w = host.offsetWidth || 200;
  const h = host.offsetHeight || 120;
  const left = Math.max(0, Math.min(x - hostRect.left, Math.max(0, hostRect.width - w - 4)));
  const top = Math.max(0, Math.min(y - hostRect.top, Math.max(0, hostRect.height - h - 4)));
  host.style.left = left + "px";
  host.style.top = top + "px";
}

/** 网格选择器（Word 风格 8×8）：悬停选区域，点击插入 */
function buildGridPicker(view: EditorView, host: HTMLDivElement): void {
  const MAX = 8;
  const label = document.createElement("div");
  label.setAttribute("style", "padding:2px 6px 6px;font-size:11px;color:#667;text-align:center");
  label.textContent = "选择行列（最多 8×8）";
  const grid = document.createElement("div");
  grid.setAttribute("style", "display:grid;grid-template-columns:repeat(8,17px);gap:2px;padding:4px 6px 6px");
  const cells: HTMLDivElement[] = [];
  for (let i = 0; i < MAX * MAX; i++) {
    const r = Math.floor(i / MAX) + 1;
    const c = (i % MAX) + 1;
    const cell = document.createElement("div");
    cell.setAttribute("style", "width:15px;height:15px;border:1px solid #d0d3d8;border-radius:2px;background:#fff;cursor:pointer");
    cell.addEventListener("mouseenter", () => {
      label.textContent = r + " 行 × " + c + " 列";
      cells.forEach((el, k) => {
        const on = Math.floor(k / MAX) < r && (k % MAX) < c;
        el.style.background = on ? "#cfe0ff" : "#fff";
        el.style.borderColor = on ? "#7aa7e8" : "#d0d3d8";
      });
    });
    cell.addEventListener("click", (e) => {
      e.preventDefault();
      const rr = r, cc = c;
      closeEditorPopup();
      insertTableAt(view, rr, cc);
      view.focus();
    });
    grid.appendChild(cell);
    cells.push(cell);
  }
  host.appendChild(grid);
  host.appendChild(label);
  grid.addEventListener("mouseleave", () => {
    label.textContent = "选择行列（最多 8×8）";
    cells.forEach(el => { el.style.background = "#fff"; el.style.borderColor = "#d0d3d8"; });
  });
}

/** 编辑器右键菜单：表格内 → 行列操作；表格外 → 插入表格（网格选择） */
export function tableContextMenuHandler(view: EditorView, event: MouseEvent): boolean {
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
  if (pos == null) return false;
  if (insideCodeBlock(view.state, pos)) return false;

  const t = findTableAt(view.state, pos);
  const x = event.clientX;
  const y = event.clientY;
  event.preventDefault();

  popupAt(view, x, y, (host) => {
    if (!t) {
      popupAppend(host, { header: "插入" }, view);
      const open = document.createElement("div");
      open.setAttribute("style", "padding:5px 9px;border-radius:4px;cursor:pointer;white-space:nowrap");
      open.textContent = "▦ 插入表格…";
      open.addEventListener("mouseenter", () => { open.style.background = "#eef2f7"; });
      open.addEventListener("mouseleave", () => { open.style.background = ""; });
      open.addEventListener("click", (e) => {
        e.preventDefault();
        host.textContent = "";
        buildGridPicker(view, host);
      });
      host.appendChild(open);
      return;
    }
    popupAppend(host, { header: "表格" }, view);
    const rows: Array<[string, string, () => void]> = [
      ["⬆ 上方插入行", "Alt+↑", () => insertRow(view, "above")],
      ["⬇ 下方插入行", "Alt+↓", () => insertRow(view, "below")],
      ["⬅ 左侧插入列", "Alt+←", () => insertCol(view, "left")],
      ["➡ 右侧插入列", "Alt+→", () => insertCol(view, "right")],
      ["⇔ 对齐整张表格", "Alt+Shift+F", () => formatTableAt(view)],
      ["↕ 切换当前列对齐", "Alt+Shift+A", () => cycleColumnAlign(view)],
    ];
    for (const it of rows) popupAppend(host, { label: it[0], title: it[1], action: it[2] }, view);
    popupAppend(host, { divider: true }, view);
    popupAppend(host, { label: "🗑 删除当前行", title: "Alt+Shift+↑", action: () => deleteRow(view), disabled: !t.canDeleteRow }, view);
    popupAppend(host, { label: "🗑 删除当前列", title: "Alt+Shift+←", action: () => deleteCol(view), disabled: !t.canDeleteCol }, view);
  });
  return true;
}
