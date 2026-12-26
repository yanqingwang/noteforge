/**
 * Live Preview 装饰插件（Typora/MarkText 风格，ED-02）。
 *
 * 规则：非光标所在行隐藏语法标记并渲染样式；光标行回显源码（表格除外，
 * 表格无论光标是否在内都渲染成 <table>）。
 * 语义渲染仍以 comrak 为准绳（preview/split pane），本插件只负责视觉。
 */
import { ViewPlugin, Decoration, WidgetType, EditorView } from "@codemirror/view";
import { Language, syntaxTree } from "@codemirror/language";
import type { DecorationSet, ViewUpdate } from "@codemirror/view";
import { RangeSet, type StateEffectType } from "@codemirror/state";
import { StateField, type EditorState, type Extension } from "@codemirror/state";

import { highlightCodeLines } from "./highlight";
import { splitWikilink } from "./wikilink";
import { LiveTableWidget, cellAtPos, firstCellAt, parseTable } from "./liveTable";
import { isImagePath } from "../utils/renderable";

/**
 * @codemirror/language@6.12.4 的 d.ts 漏了 `Language.setState` 静态声明
 * （运行时 dist/index.js 里存在），这里补一层类型映射，运行时行为不变。
 */
const langStatics = Language as unknown as { setState: StateEffectType<unknown> };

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

/** 引用式链接 `[id]`（有对应定义）→ 只显示 id 文字的链接样式 */
class ShortcutLinkWidget extends WidgetType {
  id: string;
  constructor(id: string) {
    super();
    this.id = id;
  }
  eq(other: ShortcutLinkWidget) { return other.id === this.id; }
  toDOM() {
    const span = document.createElement("span");
    span.className = "lp-link";
    span.textContent = this.id;
    return span;
  }
  ignoreEvent() { return false; }
}

/**
 * HTML 块：把源码解析成真实 DOM 插进编辑器。
 * 只做静态呈现：脚本、事件属性、内嵌框架一律丢弃（不执行页面代码）。
 */
class HtmlBlockWidget extends WidgetType {
  html: string;
  constructor(html: string) {
    super();
    this.html = html;
  }
  eq(other: HtmlBlockWidget) { return other.html === this.html; }
  toDOM() {
    const box = document.createElement("div");
    box.className = "lp-htmlblock-body";
    const tpl = document.createElement("template");
    tpl.innerHTML = this.html;
    tpl.content.querySelectorAll("script, iframe, object, embed, link, meta, style").forEach((n) => n.remove());
    tpl.content.querySelectorAll("*").forEach((n) => {
      [...n.attributes].forEach((a) => {
        if (/^on/i.test(a.name)) n.removeAttribute(a.name);
      });
    });
    box.appendChild(tpl.content);
    return box;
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
  /** 源码起点：引擎无法解码时点击可把光标放回这一行，展开源码 */
  from?: number;
  private resolve: ImageSrcResolver;
  constructor(target: string, resolve?: ImageSrcResolver, from?: number) {
    super();
    this.target = target;
    this.resolve = resolve ?? defaultImageSrc;
    this.from = from;
  }
  eq(other: EmbedImageWidget) { return other.target === this.target && other.from === this.from; }
  toDOM(view: EditorView) {
    const wrap = document.createElement("span");
    wrap.className = "lp-embed-image";
    const img = document.createElement("img");
    img.style.maxWidth = "100%";
    img.style.maxHeight = "220px";
    img.style.borderRadius = "6px";
    img.alt = this.target;
    // 引擎不支持该格式（如 Chromium 不解 HEIC）时不要留破图标：收成附件提示条
    img.addEventListener("error", () => {
      if (!img.isConnected) return;
      img.remove();
      const chip = document.createElement("span");
      chip.className = "lp-attachment-chip";
      chip.textContent = `📎 ${this.target.split("/").pop()}`;
      chip.title = "此格式无法在当前引擎预览，点击查看源码路径";
      chip.addEventListener("mousedown", (e) => e.preventDefault());
      chip.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (this.from === undefined) return;
        view.dispatch({ selection: { anchor: this.from }, scrollIntoView: true });
        view.focus();
      });
      wrap.appendChild(chip);
    });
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

// ── Decoration builder ──────────────────────────────────────────────

const wikilinkRe = /\[\[([^\]\n]+?)(?:\|([^\]\n]+))?\]\]/g;
const embedImageRe = /!\[\[([^\]\n]+?)\]\]/g;
const mdImageRe = /!\[([^\]\n]*)\]\(\s*([^)\s]+?)(?:\s+"[^"]*")?\s*\)/g;

/** 行内数学 `$…$`（不跨行；不把 `\$`、`$5`、`$ x` 当公式） */
const mathInlineRe = /(?<!\\)(?<!\$)\$(?![\s$])((?:\\.|[^\\$\n])+?)(?<!\s)(?<!\\)\$(?!\$)/g;
/** 脚注定义行 `[^id]: …` */
const footnoteDefRe = /^\[\^([^\]\s]+)\]:\s?/;
/** callout 首行 `> [!type] 标题`（Obsidian 语法） */
const calloutRe = /^((?:>\s?)+)\[!([a-zA-Z-]+)\][+-]?(?:\s+(.*))?$/;

/** 行内数学：隐藏 `$`，内容用公式字体显示 */
class MathWidget extends WidgetType {
  tex: string;
  display: boolean;
  constructor(tex: string, display = false) {
    super();
    this.tex = tex;
    this.display = display;
  }
  eq(other: MathWidget) { return other.tex === this.tex && other.display === this.display; }
  toDOM() {
    const span = document.createElement("span");
    span.className = this.display ? "lp-math lp-math-block" : "lp-math";
    span.textContent = this.tex;
    span.title = `$${this.tex}$`;
    return span;
  }
  ignoreEvent() { return false; }
}

/** 脚注引用：`[^id]` → 上标编号 */
class FootnoteRefWidget extends WidgetType {
  label: string;
  constructor(label: string) {
    super();
    this.label = label;
  }
  eq(other: FootnoteRefWidget) { return other.label === this.label; }
  toDOM() {
    const sup = document.createElement("sup");
    sup.className = "lp-footnote-ref";
    sup.textContent = this.label;
    return sup;
  }
  ignoreEvent() { return false; }
}

/** callout 类型徽标：`> [!note]` → 「注意」小标签 */
const CALLOUT_LABELS: Record<string, string> = {
  note: "注意", tip: "提示", hint: "提示", info: "信息", todo: "待办",
  important: "重要", success: "成功", check: "成功", done: "完成",
  question: "疑问", help: "帮助", warning: "警告", caution: "警告",
  attention: "注意", failure: "失败", fail: "失败", missing: "缺失",
  danger: "危险", error: "错误", bug: "缺陷", example: "示例",
  quote: "引用", cite: "引用", abstract: "摘要", summary: "摘要", tldr: "摘要",
};

class CalloutTitleWidget extends WidgetType {
  type: string;
  constructor(type: string) {
    super();
    this.type = type;
  }
  eq(other: CalloutTitleWidget) { return other.type === this.type; }
  toDOM() {
    const span = document.createElement("span");
    span.className = "lp-callout-label";
    span.textContent = CALLOUT_LABELS[this.type.toLowerCase()] ?? this.type.toUpperCase();
    return span;
  }
  ignoreEvent() { return false; }
}

/** 表格块装饰：整表渲染成可编辑的 <table> widget（见 liveTable.ts） */
function buildTableBlocks(state: EditorState): DecorationSet {
  const decos: Array<{ from: number; to: number; deco: Decoration }> = [];
  syntaxTree(state).iterate({
    from: 0,
    to: state.doc.length,
    enter: (node) => {
      if (node.name !== "Table" || node.from === node.to) return;
      const data = parseTable(state, node);
      if (!data) return;
      const sel = state.selection.main;
      // 光标在表格 widget 里时编辑器光标不一定会落在源码格内（例如刚加行、
      // 或点在 widget 空白处），所以选区只要落在整表区间内就算在表内
      const focus = cellAtPos(data, sel.head)
        ?? (sel.head >= data.from && sel.head <= data.to
          ? firstCellAt(data, sel.head)
          : null);
      const texts = data.lines.map((line) => {
        const out: string[] = [];
        for (let c = 0; c < data.cols; c++) {
          const cell = line.cells[c];
          out.push(cell ? state.sliceDoc(cell.from, cell.to).replace(/\\\|/g, "|") : "");
        }
        return out;
      });
      decos.push({
        from: data.from,
        to: data.to,
        deco: Decoration.replace({ widget: new LiveTableWidget(data, focus, texts, data.from), block: true }),
      });
    },
  });
  return RangeSet.of(decos.map(d => d.deco.range(d.from, d.to)), true);
}

/**
 * 块级表格装饰的稳定字段：文档/光标变化时重建，widget 的 eq/updateDOM
 * 负责复用旧 DOM —— 光标与输入法组合不会被重建打断。
 *
 * 语法树也参与判断：后台解析补齐后面几屏的 Table 节点时只会派发一个
 * Language.setState 事务（文档与选区都没变），漏掉它就永远拿不到表。
 */
export const liveTableField = StateField.define<DecorationSet>({
  create: (state) => buildTableBlocks(state),
  update(value, tr) {
    if (tr.docChanged || tr.selection || tr.effects.some(e => e.is(langStatics.setState)))
      return buildTableBlocks(tr.state);
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/**
 * 块级公式 `$$ … $$`：整段换成一个块级公式 widget。
 *
 * 必须走 StateField：ViewPlugin 不允许提供 block:true 的 replace 装饰；
 * 行内 widget 又会被塞进首行行内盒，居中/换行都不对，还会和源码行叠加显示。
 * 光标落在任一定界符行上时整段回显源码（便于删改公式）。
 */
export const liveMathField = StateField.define<DecorationSet>({
  create: (state) => buildMathBlocks(state),
  update(value, tr) {
    if (tr.docChanged || tr.selection || tr.effects.some(e => e.is(langStatics.setState)))
      return buildMathBlocks(tr.state);
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function buildMathBlocks(state: EditorState): DecorationSet {
  const decos: Array<{ from: number; to: number; deco: Decoration }> = [];
  const lines = blockMathLines(state);
  const sels: SelRange[] = state.selection.ranges.map((r) => ({ from: r.from, to: r.to }));
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const open = state.doc.line(lines[i]);
    const close = state.doc.line(lines[i + 1]);
    if (shouldReveal(open.from, open.to, sels) || shouldReveal(close.from, close.to, sels)) continue;
    const body = state.doc.sliceString(open.to, close.from).trim();
    decos.push({
      from: open.from,
      to: close.to,
      deco: Decoration.replace({
        widget: new MathWidget(body, true),
        block: true,
      }),
    });
  }
  return RangeSet.of(decos.map((d) => d.deco.range(d.from, d.to)), true);
}

/** 所有独占一行的 `$$` 定界符行号（升序）。 */
function blockMathLines(state: EditorState): number[] {
  const lines: number[] = [];
  for (let l = 1; l <= state.doc.lines; l++) {
    if (state.doc.line(l).text.trim() === "$$") lines.push(l);
  }
  return lines;
}

/**
 * 块级 widget 的位置信息。
 *
 * Typora 里点公式/HTML 块的空白会落到块内容上，而不是把光标放到源码行首、
 * 让「触及即展开」把整块打回源码。`bodyFrom..bodyTo` 是块里可以正常落光标
 * 的正文区间；`whole` 表示整块都是渲染结果（块内任何位置都会先落到行首）。
 */
interface BlockBounds {
  from: number;
  to: number;
  bodyFrom: number;
  bodyTo: number;
  whole?: boolean;
}

/** 块内空白处点击的落点：正文首个非空白字符；纯空块退回到正文起点。 */
export function contentPos(state: EditorState, from: number, to: number): number {
  const doc = state.doc;
  for (let p = Math.max(0, from); p < to; p++) {
    const ch = doc.sliceString(p, p + 1);
    if (ch !== "\n" && ch !== "\r" && !/\s/.test(ch)) return p;
  }
  return Math.min(from, doc.length);
}

/** 落点是否在块的「非正文」区域（定界符行、隐藏行、整块渲染）。 */
export function hiddenSourcePos(
  pos: number,
  bounds: BlockBounds,
): boolean {
  if (pos < bounds.from || pos > bounds.to) return false;
  return !!bounds.whole || pos < bounds.bodyFrom || pos > bounds.bodyTo;
}

/** 块级公式的位置（与 liveMathField 同源，随文档变化重建）。 */
export const mathBoundsField = StateField.define<BlockBounds[]>({
  create: (state) => mathBounds(state),
  update(value, tr) { return tr.docChanged ? mathBounds(tr.state) : value; },
});

function mathBounds(state: EditorState): BlockBounds[] {
  const out: BlockBounds[] = [];
  const lines = blockMathLines(state);
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const open = state.doc.line(lines[i]);
    const close = state.doc.line(lines[i + 1]);
    out.push({ from: open.from, to: close.to, bodyFrom: open.to + 1, bodyTo: close.from });
  }
  return out;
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

  // 行内标记用「节点区间是否被光标/选区触及」判断展开（见 shouldReveal）：
  // 块级元素（标题行/引用行/代码块/表格行/列表标记）仍按行判断 —— 它们本身就是
  // 「一行的语法」，光标落在该行即要编辑它；行内标记则精确到被触及的那个片段。
  const selections: SelRange[] = state.selection.ranges.map(r => ({ from: r.from, to: r.to }));
  const reveal = (from: number, to: number) => shouldReveal(from, to, selections);

  /** 已处理过的引用行：嵌套 Blockquote 节点会覆盖同一行 */
  const quoteLines = new Set<number>();


  /** 代码块内的行：正则层不处理（避免把代码里的 `$…$`、`<url>` 当语法） */
  const codeLines = new Set<number>();
  /** HTML 块覆盖的行：正则层不重复处理（块级 HTML 由 HTMLBlock 分支整体渲染） */
  const htmlBlockLines = new Set<number>();

  /** 语法树已解析出的加粗区间：正则兜底跳过，避免装饰重叠 */
  const boldRanges: Array<{ from: number; to: number }> = [];
  /** 表格行：整表由 liveTableField 渲染，正则层不处理 */
  const tableLines = new Set<number>();
  /** 行内代码区间：兜底加粗不能吞进 `` `a**b` `` 里 */
  const codeSpans: Array<{ from: number; to: number }> = [];

  // 尚未测量时 visibleRanges 可能不含光标所在行：补上光标行周围一屏，
  // 避免首屏的块级语法（代码块/HTML）露出源码
  const headLine = lineOf(state.selection.main.head);
  const ranges = view.visibleRanges.some(r => r.from <= headLine.to && r.to >= headLine.from)
    ? view.visibleRanges
    : [...view.visibleRanges, {
      from: state.doc.line(Math.max(1, headLine.number - 20)).from,
      to: state.doc.line(Math.min(state.doc.lines, headLine.number + 60)).to,
    }];
  for (const { from, to } of ranges) {
    // ── 语法树驱动的块级/行内装饰 ──
    syntaxTree(state).iterate({
      from, to,
      enter: (node) => {
        const { name } = node;
        // 标题：行样式 + 隐藏标记。标记按语法节点里的 HeaderMark 取，
        // 缩进的 `  ## 标题` 与 setext（下划线式）标题同样适用。
        const heading = name.match(/^(?:ATX|Setext)Heading(\d)$/);
        if (heading) {
          const level = heading[1];
          const mark = node.node.getChild("HeaderMark");
          const line = lineOf(node.from);
          // setext（下划线式）标题：标记在下一行，标题行本身没有要隐藏的源码
          const atx = !!mark && lineOf(mark.from).number === line.number;
          // 行样式挂在标记所在行（缩进的 `   ## 标题` 标题行起点在缩进之前）
          const headLine = lineOf(atx ? mark.from : node.from);
          // 缩进宽度写进变量：样式里用负 text-indent 抵消行首空格
          add(headLine.from, headLine.from, Decoration.line({
            class: `lp-heading lp-h${level}`,
            attributes: { style: `--lp-indent:${headLine.text.length - headLine.text.trimStart().length}` },
          }));
          // Typora 粒度：光标落在 `#`/`##` 这几个字符上（或紧贴其后）才回显标记；
          // 光标在标题文字里保持渲染态 —— 想改级别就把光标移到 `##` 上。
          const hashLen = atx ? state.sliceDoc(mark.from, mark.to).length : 0;
          const markLen = atx
            ? hashLen + (state.sliceDoc(mark.to, mark.to + 1) === " " ? 1 : 0)
            : 0;
          // 光标紧贴行首（刚打开文档）不算「在标记内」，否则首次打开文档时首行标题会露出 `#`
          const markStart = atx ? mark.from : line.from;
          const markFrom = markStart + 1;
          const markEnd = markStart + hashLen;
          const inMark = selections.some(r => r.from === r.to
            ? r.from >= markFrom && r.from <= markEnd
            : r.from <= markLen + markStart && r.to >= markFrom);
          if (markLen > 0 && !inMark) {
            add(markStart, markStart + markLen, Decoration.replace({}));
          }
          // setext 的下划线行（`====`）：标题文字行保持渲染，只有光标碰到
          // 下划线本身时才回显（和 `#` 一致，标记随时可改）
          if (mark && !atx) {
            const ul = lineOf(mark.from);
            if (!reveal(ul.from, ul.to)) {
              add(ul.from, ul.from, Decoration.line({ class: "lp-heading-underline" }));
              if (ul.from !== ul.to) add(ul.from, ul.to, Decoration.replace({}));
            }
          }
          return;
        }
        if (name === "StrongEmphasis") {
          boldRanges.push({ from: node.from, to: node.to });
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
        if (name === "Highlight") {
          if (!reveal(node.from, node.to)) {
            add(node.from, node.from + 2, Decoration.replace({}));
            add(node.to - 2, node.to, Decoration.replace({}));
            add(node.from + 2, node.to - 2, Decoration.mark({ class: "lp-highlight" }));
          } else {
            add(node.from, node.to, Decoration.mark({ class: "lp-mark" }));
          }
          return;
        }
        if (name === "InlineCode") {
          codeSpans.push({ from: node.from, to: node.to });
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
          // 每行加引用样式；未聚焦行隐藏全部 "> " 层级（嵌套引用不留 `>`），按层级缩进。
          // 外层/内层 Blockquote 节点会覆盖同一行，按行号去重，避免重复装饰。
          let pos = node.from;
          while (pos <= node.to) {
            const line = lineOf(pos);
            if (!quoteLines.has(line.number)) {
              quoteLines.add(line.number);
              const marks = line.text.match(/^(?:>\s?)+/);
              const depth = Math.min(marks ? (marks[0].match(/>/g) ?? []).length : 1, 4);
              const co = calloutRe.exec(line.text);
              add(line.from, line.from, Decoration.line({
                class: co ? `lp-quote lp-quote-${depth} lp-callout lp-callout-${co[2].toLowerCase()}` : `lp-quote lp-quote-${depth}`,
              }));
              // 只有光标碰到这一行的 `>` 前缀才回显；在引用文字里点击时保持
              // Typora 的干净观感（行内 **粗**/`码` 仍按各自粒度处理）
              if (marks && !reveal(line.from, line.from + marks[0].length)) {
                add(line.from, line.from + marks[0].length, Decoration.replace({}));
              }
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
          // Typora 式：代码本体留在编辑器里原生显示（可点击、可直接打字、有光标），
          // 只把围栏收起来 ——
          //  · 语言行（```js）缩成 0 高度，语言名浮在内容首行右上角的小标签里；
          //  · 空代码块（两侧围栏常被合并成同一行）围栏必须留着，否则点不进去；
          //  · 光标落在围栏行上时才露出围栏，方便改语言或删掉整块。
          const firstTextLine = text ? lineOf(text.from).number : lineStart.number;
          const lastTextLine = text ? lineOf(text.to).number : lineEnd.number;
          for (let l = lineStart.number; l <= lineEnd.number; l++) codeLines.add(l);
          // 逐行着色：整块交给 hljs 解析后按 token 回填到每一行（跨行 token 裁到行内）。
          // 代码仍是原生文本，可以点进去直接改；着色只是装饰层。
          const spans = text ? highlightCodeLines(state.doc.sliceString(text.from, text.to), lang) : [];
          for (let l = lineStart.number; l <= lineEnd.number; l++) {
            const line = state.doc.line(l);
            const isFence = (l === lineStart.number || l === lineEnd.number) &&
              l !== firstTextLine && l !== lastTextLine;
            if (!isFence) {
              // 首行代码行用属性挂语言名（CSS ::after 渲染右上角标签）：
              // 行内 widget 放不进 0 高度的围栏行，会被裁掉
              const isFirst = l === firstTextLine;
              add(line.from, line.from, Decoration.line({
                class: isFirst ? "lp-codeline lp-codeline-first" : "lp-codeline",
                ...(isFirst && lang ? { attributes: { "data-lang": lang } } : {}),
              }));
              if (spans.length && text) {
                const base = text.from;
                for (const [s, e, cls] of spans) {
                  const from = Math.max(s, line.from - base);
                  const to = Math.min(e, line.to - base);
                  if (from < to) add(base + from, base + to, Decoration.mark({ class: cls }));
                }
              }
              continue;
            }
            const fenceFocused = reveal(line.from, line.to);
            if (fenceFocused) {
              add(line.from, line.from, Decoration.line({ class: "lp-codeline lp-codeline-fence-shown" }));
              continue;
            }
            add(line.from, line.from, Decoration.line({
              class: l === lineStart.number ? "lp-codeline-fence lp-codeline-fence-open" : "lp-codeline-fence",
            }));
            if (line.from !== line.to) add(line.from, line.to, Decoration.replace({}));
          }
          return;
        }
        if (name === "TaskMarker") {
          const checked = state.doc.sliceString(node.from, node.to).includes("[x]") ||
            state.doc.sliceString(node.from, node.to).toLowerCase().includes("[x]");
          // 光标碰到 `[ ]` 标记才回显源码；在条目文字里点击不会让复选框变回方括号
          if (!reveal(node.from, node.to + 1)) {
            add(node.from, node.to, Decoration.replace({
              widget: new TaskCheckboxWidget(checked, node.from, node.to),
            }));
          }
          return;
        }
        if (name === "Link" || name === "URL") {
          const raw = state.doc.sliceString(node.from, node.to);
          // 脚注引用 `[^id]`（lezer 当成链接）：交给下方正则层统一处理
          // （那里能精确到光标所在行内的单个引用，避免两处都挂替换装饰）
          const fn = /^\[\^([^\]\s]+)\]$/.exec(raw);
          if (name === "Link" && fn) return;
          // Obsidian 行内脚注 `^[文字]` 的方括号被 lezer 当成 Link：
          // `^` 不在 Link 节点里，分开处理会漏字。整段渲染；展开只看方括号
          // 本身（光标停在 `^` 上不展开），与 Typora 一致。
          const before = state.doc.sliceString(Math.max(0, node.from - 1), node.from);
          // 字符类里的 `\n` 是字面 n（不是换行），这里只排除 `[`
          if (name === "Link" &&
            before === "^" && /^\[[^[]+\]$/.test(raw)) {
            // 光标停在 `^` 与 `[` 之间（replace 边界）时 CM 会把 widget 拆开、
            // 露出 `^`；这不算「进入标记」，仍按渲染态显示。
            const atEdge = selections.some((r) => r.from === r.to && r.from === node.from);
            if (atEdge || !reveal(node.from, node.to)) {
              add(node.from - 1, node.to, Decoration.replace({
                widget: new FootnoteRefWidget(raw.slice(1, -1)),
              }));
            }
            return;
          }
          if (name === "Link" && !reveal(node.from, node.to)) {
            // 光标不在链接上：隐藏 [ ]、圆括号和 URL 标题，只留链接文字。
            // 必须按「括号对」整段收起：URL 与 `(url "title")` 区间重叠时
            // 装饰集合会因重叠直接抛错（整窗装饰失效）。
            // 链接文字必须留出来：只收起文字前的那一个 `[`，以及文字之后的
            // `](url "title")` 整段（从文字末尾起算，避免零长度 replace）
            // lezer 把链接拆成 `[`、`]`、`(`、URL、`)` 五个子节点：
            // 收起文字前的 `[`，再从 `]` 一路隐藏到末尾的 `)`（整段不含文字，不会重叠）
            const marks = node.node.getChildren("LinkMark");
            const openMark = marks[0] && state.sliceDoc(marks[0].from, marks[0].to) === "[" ? marks[0] : null;
            const closeMark = [...marks].reverse().find((m) => state.sliceDoc(m.from, m.to) === "]");
            if (openMark) add(openMark.from, openMark.to, Decoration.replace({}));
            const tailFrom = closeMark?.from ?? null;
            if (tailFrom !== null && tailFrom < node.to) add(tailFrom, node.to, Decoration.replace({}));
            // 只给链接文字加样式：整段标记会把随后要收起的 `](url)` 也包进来
            const textFrom = openMark ? openMark.to : node.from;
            const textTo = tailFrom ?? node.to;
            if (textFrom < textTo) add(textFrom, textTo, Decoration.mark({ class: "lp-link" }));
          } else {
            add(node.from, node.to, Decoration.mark({ class: "lp-link" }));
          }
          return;
        }
        if (name === "ListMark") {
          // 无序列表 `-`/`*`/`+` → `•`；有序列表保留数字原文。
          // 光标碰到标记本身才回显（Typora 粒度），在条目文字里保持圆点。
          const text = state.doc.sliceString(node.from, node.to);
          if (!/^\d/.test(text) && !reveal(node.from, node.to + 1)) {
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
          // 表格整体由 liveTableField 的块级 <table> widget 渲染，这里不再逐行装饰
          const first = lineOf(node.from);
          const last = lineOf(node.to);
          for (let l = first.number; l <= last.number; l++) tableLines.add(l);
          return;
        }
        if (name === "HTMLBlock") {
          // HTML 块按原样渲染；光标落在它的源码行上才回显源码便于修改
          // （Typora 粒度：只展开被触及的那几行，而不是整块一起裸奔）。
          // 整块 replace 不能跨行（CM6 约束）：块内容用首行的行内 widget 渲染，
          // 其余行隐藏并归零行高。
          const html = state.doc.sliceString(node.from, node.to);
          const first = state.doc.lineAt(node.from);
          const last = state.doc.lineAt(node.to);
          for (let l = first.number; l <= last.number; l++) htmlBlockLines.add(l);
          if (first.number === last.number) {
            // 单行 HTML 块：光标碰到这一行才回显源码；只是停在行首不算
            // （刚打开文档、点行外空白都停在行首）
            const touched = selections.some((r) => (r.from === r.to
              ? r.from > first.from && r.from <= first.to
              : r.from < first.to && r.to > first.from));
            if (touched) return;
          }
          // 渲染结果挂在首个未被触及的行上（整块 HTML 一次解析），
          // 其余未被触及的行隐藏并归零行高；光标所在行原样显示源码。
          const renderAt = [...Array(last.number - first.number + 1)]
            .map((_, i) => first.number + i)
            .find((l) => !focusLines.has(l));
          if (renderAt === undefined) return;
          for (let l = first.number; l <= last.number; l++) {
            const line = state.doc.line(l);
            if (focusLines.has(l)) continue;
            const head = l === renderAt;
            add(line.from, line.from, Decoration.line({
              class: head ? "lp-htmlblock lp-htmlblock-first" : "lp-htmlblock lp-htmlblock-tail",
            }));
            if (head) {
              add(line.from, line.from, Decoration.widget({ widget: new HtmlBlockWidget(html), side: -1 }));
            }
            if (line.from !== line.to) add(line.from, line.to, Decoration.replace({}));
          }
          return;
        }
      },
    });

    // ── 正则驱动的 wikilink / 嵌入图片（lezer 不认识） ──
    // 与行内标记同样的粒度：只有光标/选区触及的那一个才回显源码，
    // 同一行其他未被触及的链接/图片照常渲染。
    // 整个文档：这些装饰都是行内零碎标记，开销很小；只在可见区做会让
    // 滚动后新进视口的行短暂露出源码
    // 引用式链接定义 `[id]: url`：先收集全篇定义，`[id]` / `[text][id]`
    // 只有存在定义时才算链接（否则 Obsidian 里也是纯文本）
    const refDefs = new Set<string>();
    for (let l = 1; l <= state.doc.lines; l++) {
      const m = /^\[([^\]\s][^\]]*)\]:\s+\S/.exec(state.doc.line(l).text);
      if (m) refDefs.add(m[1].toLowerCase());
    }
    for (let l = 1; l <= state.doc.lines; l++) {
      const line = state.doc.line(l);
      const inCode = codeLines.has(l);
      // 加粗兜底：lezer 按 CommonMark 判定收尾 `**` 前不能是标点，
      // 中文全角标点（`）`、`，`、`。`）都算标点，导致
      // `**"Shadow AI"（影子 AI）**` 这类整段不解析。语法树漏掉的
      // `**…**` 在这里补渲染，已解析的区间（boldRanges）跳过。
      if (!inCode && !htmlBlockLines.has(l) && !tableLines.has(l)) {
        const text = line.text;
        for (let i = 0; i < text.length - 3; i++) {
          if (text.charCodeAt(i) !== 42 || text.charCodeAt(i + 1) !== 42) continue;
          const close = text.indexOf("**", i + 2);
          if (close < 0) break;
          const start = line.from + i;
          const end = line.from + close + 2;
          const covered = boldRanges.some(r => r.from <= start && r.to >= end);
          const inSpan = codeSpans.some(r => start < r.to && end > r.from);
          const body = text.slice(i + 2, close);
          const ok = !covered && !inSpan && body.length > 0
            && !/^\s|\s$/.test(body)
            && !body.includes("`")
            && text[close - 1] !== "\\"
            && !(i > 0 && text[i - 1] === "*");
          if (ok) {
            if (reveal(start, end)) {
              add(start, end, Decoration.mark({ class: "lp-mark" }));
            } else {
              add(start, start + 2, Decoration.replace({}));
              add(end - 2, end, Decoration.replace({}));
              add(start + 2, end - 2, Decoration.mark({ class: "lp-bold" }));
            }
            boldRanges.push({ from: start, to: end });
          }
          i = close;
        }
      }
      // callout：`> [!note] 标题` → 类型徽标 + 标题（隐藏 [!type]）
      if (!inCode) {
        const co = calloutRe.exec(line.text);
        if (co) {
          // callout 必在引用里，行样式（引用 + 类型）由 Blockquote 分支一次挂上
          const open = line.from + co[1].length;
          // `[!type]` 连同紧随的一个空格整体换成类型徽标，标题文字照常显示。
          // 不能「零宽 widget + 覆盖同一段的 replace」：两者区间重叠会构成零长度 replace。
          const head = /^\[![a-zA-Z-]+\][+-]? ?/.exec(line.text.slice(co[1].length));
          // 光标碰到 `[!type]` 本身时回显源码（改类型）；在紧随的空格或
          // 标题文字里保持徽标 —— Typora 粒度，不是整行展开
          const tagLen = head ? (head[0].match(/^\[![a-zA-Z-]+\][+-]?/) ?? [""])[0].length : 0;
          if (head && !reveal(open, open + tagLen)) {
            add(open, open + head[0].length, Decoration.replace({
              widget: new CalloutTitleWidget(co[2]),
            }));
          }
        }
      }
      // 脚注定义：`[^id]: ` → 隐藏标记，行加样式
      const fd = inCode ? null : footnoteDefRe.exec(line.text);
      if (fd) {
        add(line.from, line.from, Decoration.line({ class: "lp-footnote-def" }));
        // 光标落在定义行本身才回显 `[^id]: `；在别的行（包括引用它的段落）时隐藏
        if (!focusLines.has(l)) {
          add(line.from, line.from + fd[0].length, Decoration.replace({}));
        }
      }
      // 脚注引用 `[^id]`（不在定义行）：光标不在其上时渲染成上标。
      // lezer 把它当成 Link 节点，但 Link 分支只在整行无光标时生效，
      // 这里补一遍，保证在光标所在行里也按 Typora 的方式显示。
      if (!inCode && !fd) {
        // 每个方括号各自独立匹配：`[^1] 与 ^[行内脚注]` 这种同行并列
        // 如果用贪婪的 `[^\]\s]+` 会跨过中间的 `]` 一次吞掉整段
        for (const m of line.text.matchAll(/(?<!\^)\[\^[^\]\s[]+\]/g)) {
          const start = line.from + (m.index ?? 0);
          if (reveal(start, start + m[0].length)) continue;
          add(start, start + m[0].length, Decoration.replace({
            widget: new FootnoteRefWidget(m[0].slice(2, -1)),
          }));
        }
        // Obsidian 行内脚注 `^[文字]` → 上标编号；光标落在其中时回显源码
        for (const m of line.text.matchAll(/\^\[[^[]\n]+\]/g)) {
          const start = line.from + (m.index ?? 0);
          const end = start + m[0].length;
          // 精确到这一个标记：`shouldReveal` 的节点区间可能被 lezer 合并
          // 到相邻的 `[^id]` 上，用字符区间判断才能做到「碰到哪个展开哪个」
          if (selections.some((r) => (r.from === r.to
            ? r.from >= start && r.from <= end
            : r.from <= end && r.to >= start))) continue;
          add(start, end, Decoration.replace({
            widget: new FootnoteRefWidget(m[0].slice(2, -1)),
          }));
        }
      }
      // 裸 HTML 标签（`<img …>` / `<br>` 这类行内标签）：非光标态整段收起。
      // 块级 HTML 由 HTMLBlock 分支处理（整块渲染），这里只兜住 lezer 当成
      // 普通文本的行内标签；已在 HTMLBlock 区间里的行必须跳过，否则两处
      // 会挂重叠的替换装饰。
      const inHtmlBlock = htmlBlockLines.has(l);
      if (!inCode && !inHtmlBlock) {
        for (const m of line.text.matchAll(/<\/?[a-z][a-z0-9-]*(?:\s+[^<>]*)?\/?>/gi)) {
          const start = line.from + (m.index ?? 0);
          const end = start + m[0].length;
          // 自闭合/闭合标签整段收起；开标签只收起标签本身（内容保留）
          if (reveal(start, end)) continue;
          // 裸 `<img src="…">` 渲染成图片（Typora 同款），而不是留一个空行
          const src = /^<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i.exec(m[0]);
          if (src && /^https?:\/\//i.test(src[1])) {
            add(start, end, Decoration.replace({
              widget: new EmbedImageWidget(src[1], () => Promise.resolve(src[1])),
            }));
          } else if (src && isImagePath(src[1])) {
            // 只把图片扩展名换成图片；`<img src="x.pdf">` 之类保留原标签
            const rel = src[1].replace(/^\.\//, "");
            add(start, end, Decoration.replace({
              widget: new EmbedImageWidget(rel, opts?.resolveImageSrc, start),
            }));
          } else {
            add(start, end, Decoration.replace({}));
          }
        }
      }
      // 自动链接 `<https://…>`：隐藏尖括号，URL 本身保留链接样式
      if (!inCode) {
        for (const m of line.text.matchAll(/<((?:https?|mailto):[^<>\s]+)>/gi)) {
          const start = line.from + (m.index ?? 0);
          if (reveal(start, start + m[0].length)) continue;
          add(start, start + 1, Decoration.replace({}));
          add(start + m[0].length - 1, start + m[0].length, Decoration.replace({}));
        }
        // 引用式链接定义 `[id]: url`：整行收起（Typora 也默认隐藏）
        const def = /^\[([^\]\s][^\]]*)\]:\s+\S/.exec(line.text);
        if (def && !focusLines.has(l)) {
          add(line.from, line.to, Decoration.replace({}));
          continue;
        }
        // 引用式链接 `[text][id]` / `[text][]`（lezer 当成普通文本，不是 Link 节点）：
        // 光标不在其上时只留文字。只匹配「两段方括号」这一种确定形式，
        // 避免误伤 `[示例](url)` 行内链接、`![图](src)` 图片和 `[[wikilink]]`
        for (const m of line.text.matchAll(/\[([^[]\n]+)\]\[([^[]\n]*)\]/g)) {
          const start = line.from + (m.index ?? 0);
          const end = start + m[0].length;
          const id = (m[2] || m[1]).toLowerCase();
          if (!refDefs.has(id)) continue;
          if (reveal(start, end)) continue;
          const text = m[1];
          const textFrom = start + 1;
          add(textFrom + text.length, end, Decoration.replace({}));
          add(textFrom, textFrom + text.length, Decoration.mark({ class: "lp-link" }));
        }
        // 裸引用 `[id]`（`[id][]` 已在上一条处理）：只认有定义、且不是
        // 脚注 `[^id]`、不是 wikilink 内层、不是普通行内链接文字的那几个
        for (const m of line.text.matchAll(/(?<![![\\])\[([^[]\n^]+)\](?!\(|\[)/g)) {
          const start = line.from + (m.index ?? 0);
          const end = start + m[0].length;
          const id = m[1].toLowerCase();
          if (!refDefs.has(id)) continue;
          // 紧贴上一段 `]` 的是 `[text][id]` 的 id 段：已在上一条处理过，跳过
          if (start > line.from && state.doc.sliceString(start - 1, start) === "]") continue;
          if (reveal(start, end)) continue;
          add(start, end, Decoration.replace({ widget: new ShortcutLinkWidget(m[1]) }));
        }
        // 行内数学 `$…$`：隐藏两个 `$`，中间用公式字体
        for (const m of line.text.matchAll(mathInlineRe)) {
          const start = line.from + (m.index ?? 0);
          const end = start + m[0].length;
          if (reveal(start, end)) continue;
          add(start, end, Decoration.replace({ widget: new MathWidget(m[1]) }));
        }
      }
      for (const m of line.text.matchAll(embedImageRe)) {
        const target = m[1].split("|")[0];
        const start = line.from + (m.index ?? 0);
        if (isImagePath(target) && !reveal(start, start + m[0].length)) {
          add(start, start + m[0].length,
            Decoration.replace({ widget: new EmbedImageWidget(target, opts?.resolveImageSrc, start) }));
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
        if (isImagePath(rel)) {
          add(start, end,
            Decoration.replace({ widget: new EmbedImageWidget(rel, opts?.resolveImageSrc, start) }));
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

/** 块级 widget 里点空白：光标先落到源码行首会把整块打回源码，按下时改到块正文里。 */
/**
 * 块内空白点击修复。
 *
 * `posAtCoords` 对块级 widget 不可靠（例如点公式块的收尾行，可能映射到块外）。
 * 所以改用行盒 DOM 的矩形：点击落在「块覆盖的源码行」里、但不是在正文里时，
 * 把光标重定向到正文首个非空白字符。
 */
const blockClickFix = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.button !== 0 || event.detail > 1) return false;
    // 表格 widget 自己处理格内点击（含外边距处给「＋行/＋列」按钮留空）
    if (event.target instanceof Element && event.target.closest(".lp-live-table")) return false;
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (pos === null) return false;
    const entries = view.state.field(mathBoundsField, false) ?? [];
    for (const b of entries) {
      if (!hiddenSourcePos(pos, b)) continue;
      // CM6 的 mousedown 会在我们之后再次把选区设到块外，延迟一帧覆盖
      const target = contentPos(view.state, b.bodyFrom, b.to);
      requestAnimationFrame(() => {
        const viewAlive = view as unknown as { destroyed: boolean };
        if (viewAlive.destroyed) return;
        view.dispatch({ selection: { anchor: target } });
      });
      event.preventDefault();
      return true;
    }
    return false;
  },
});

/** Live preview 扩展：live 模式下启用，source/split 模式卸载 */
export function livePreview(opts?: LivePreviewOpts): Extension {
  return [
    // Typora 式软换行：源码模式保留 pre（精确显示 Markdown 列宽），
    // 即输即显模式按视口宽度自动折行，手机上段落/标题不再横向溢出。
    EditorView.theme({
      "& .cm-line": { whiteSpace: "pre-wrap", wordBreak: "break-word" },
      "& .cm-content": { minWidth: "0" },
      "& .cm-gutters": { display: "none" },
    }),
    liveTableField,
    liveMathField,
    mathBoundsField,
    blockClickFix,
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

/** 仅供测试：按当前 state 计算 live 装饰集合（与插件内部同一实现） */
export const buildLiveDecorationsForTest = (view: EditorView, opts?: LivePreviewOpts) =>
  buildDecorations(view, opts);

