/**
 * Live Preview 装饰插件（Typora/MarkText 风格，ED-02）。
 *
 * 规则：非光标所在行隐藏语法标记并渲染样式；光标行回显源码（表格除外，
 * 表格无论光标是否在内都渲染成 <table>）。
 * 语义渲染仍以 comrak 为准绳（preview/split pane），本插件只负责视觉。
 */
import { ViewPlugin, Decoration, WidgetType, EditorView } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import type { DecorationSet, ViewUpdate } from "@codemirror/view";
import { RangeSet } from "@codemirror/state";
import { StateField, type EditorState, type Extension } from "@codemirror/state";
import { highlightCode } from "./highlight";
import { splitWikilink } from "./wikilink";
import { LiveTableWidget, cellAtPos, firstCellAt, parseTable } from "./liveTable";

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
 * `part="open"` 输出整块 <pre>（含全部内容），后续行由行装饰的 CSS 撑开；
 * 不再需要闭合 widget —— 空的 <pre> 会把末行撑高出一段空白。
 */
class CodeBlockWidget extends WidgetType {
  code: string;
  lang: string;
  part: "whole" | "open";
  constructor(code: string, lang: string, part: "whole" | "open" = "whole") {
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
    const code = document.createElement("code");
    code.innerHTML = highlightCode(this.code, this.lang);
    pre.appendChild(code);
    return pre;
  }
  ignoreEvent() { return false; }
}

// ── Decoration builder ──────────────────────────────────────────────

const wikilinkRe = /\[\[([^\]\n]+?)(?:\|([^\]\n]+))?\]\]/g;
const embedImageRe = /!\[\[([^\]\n]+?)\]\]/g;
const mdImageRe = /!\[([^\]\n]*)\]\(\s*([^)\s]+?)(?:\s+"[^"]*")?\s*\)/g;
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|svg|webp|bmp|ico)$/i;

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
 */
export const liveTableField = StateField.define<DecorationSet>({
  create: (state) => buildTableBlocks(state),
  update(value, tr) {
    if (tr.docChanged || tr.selection) return buildTableBlocks(tr.state);
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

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

  /** 已处理过的引用行：嵌套 Blockquote 节点会覆盖同一行 */
  const quoteLines = new Set<number>();


  /** 代码块内的行：正则层不处理（避免把代码里的 `$…$`、`<url>` 当语法） */
  const codeLines = new Set<number>();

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
          // 只有光标落在行首 "#… " 标记内部时才回显源码；
          // 光标在标题文字里（例如刚打开文档停在开头）保持渲染态
          const markLen = atx
            ? state.sliceDoc(mark.from, mark.to).length + (state.sliceDoc(mark.to, mark.to + 1) === " " ? 1 : 0)
            : 0;
          // 光标紧贴行首（刚打开文档/在标记之前）不算「在标记内」，
          // 否则首次打开文档时首行标题会露出 `#`
          const markStart = atx ? mark.from : line.from;
          const markFrom = markStart + 1;
          const inMark = selections.some(r => r.from === r.to
            ? r.from >= markFrom && r.from < markStart + markLen
            : r.from < markStart + markLen && r.to > markFrom);
          if (markLen > 0 && !inMark) {
            add(markStart, markStart + markLen, Decoration.replace({}));
          }
          // setext 的下划线行（`====`）整行收起
          if (mark && !atx && !lineFocused(line.from, node.to)) {
            const ul = lineOf(mark.from);
            add(ul.from, ul.from, Decoration.line({ class: "lp-heading-underline" }));
            if (ul.from !== ul.to) add(ul.from, ul.to, Decoration.replace({}));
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
              if (!focusLines.has(line.number) && marks) {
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
          // 围栏行（``` / ~~~ 及其语言标记）不属于代码内容：非光标态隐藏，
          // 光标进入块内时才回显（Typora 同款）。CodeText 缺失时（空代码块）
          // 闭合围栏行不能一起藏掉，否则光标无法进入这个块。
          // 空代码块（没有 CodeText）两侧围栏常被合并成同一行，藏了就没法
          // 点进去输入；这种情况下围栏保持可见。
          const firstTextLine = text ? lineOf(text.from).number : lineStart.number;
          const lastTextLine = text ? lineOf(text.to).number : lineEnd.number;
          const focused = lineFocused(node.from, node.to);
          const folded = !!text && !focused && firstTextLine !== lastTextLine;
          for (let l = lineStart.number; l <= lineEnd.number; l++) codeLines.add(l);
          for (let l = lineStart.number; l <= lineEnd.number; l++) {
            const line = state.doc.line(l);
            const isFence = (l === lineStart.number || l === lineEnd.number) &&
              l !== firstTextLine && l !== lastTextLine;
            const hideFence = isFence && !focused;
            // 代码底色挂在内容行上：围栏行藏起来后不会留出一条空白底条
            // 折叠态整块内容都在首行的 <pre> 里：其余内容行不再占行高
            const tail = folded && l > firstTextLine;
            const cls = hideFence ? "lp-fence-hidden"
              : tail ? "lp-codeline lp-codeline-tail"
              : l === firstTextLine ? "lp-codeline lp-codeline-first" : "lp-codeline";
            add(line.from, line.from, Decoration.line({ class: cls }));
            if (hideFence) add(line.from, line.to, Decoration.replace({}));
          }
          if (text && !focused) {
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
                // 空行不能加零长度 replace（PointDecoration 抛 RangeError → 整篇装饰失效）
                if (line.from !== line.to) add(line.from, line.to, Decoration.replace({}));
              }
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
          const raw = state.doc.sliceString(node.from, node.to);
          // 脚注引用 `[^id]`（lezer 当成链接）：非光标处渲染成上标
          const fn = /^\[\^([^\]\s]+)\]$/.exec(raw);
          if (name === "Link" && fn && !reveal(node.from, node.to)) {
            add(node.from, node.to, Decoration.replace({
              widget: new FootnoteRefWidget(fn[1]),
            }));
            return;
          }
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
          // 表格整体由 liveTableField 的块级 <table> widget 渲染，这里不再逐行装饰
          return;
        }
        if (name === "HTMLBlock") {
          // HTML 块按原样渲染；光标在块内时回显源码便于修改。
          // 整块 replace 不能跨行（CM6 约束）：块内容用首行的行内 widget 渲染，
          // 其余行隐藏并归零行高。
          if (lineFocused(node.from, node.to)) return;
          const html = state.doc.sliceString(node.from, node.to);
          const first = state.doc.lineAt(node.from);
          add(first.from, first.from, Decoration.line({ class: "lp-htmlblock lp-htmlblock-first" }));
          add(first.from, first.from, Decoration.widget({ widget: new HtmlBlockWidget(html), side: -1 }));
          if (first.from !== first.to) add(first.from, first.to, Decoration.replace({}));
          for (let l = first.number + 1; l <= state.doc.lineAt(node.to).number; l++) {
            const line = state.doc.line(l);
            add(line.from, line.from, Decoration.line({ class: "lp-htmlblock lp-htmlblock-tail" }));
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
    for (let l = 1; l <= state.doc.lines; l++) {
      const line = state.doc.line(l);
      const inCode = codeLines.has(l);
      // callout：`> [!note] 标题` → 类型徽标 + 标题（隐藏 [!type]）
      if (!inCode && !focusLines.has(l)) {
        const co = calloutRe.exec(line.text);
        if (co) {
          // callout 必在引用里，行样式（引用 + 类型）由 Blockquote 分支一次挂上
          const open = line.from + co[1].length;
          // `[!type]` 连同紧随的一个空格整体换成类型徽标，标题文字照常显示。
          // 不能「零宽 widget + 覆盖同一段的 replace」：两者区间重叠会构成零长度 replace。
          const head = /^\[![a-zA-Z-]+\][+-]? ?/.exec(line.text.slice(co[1].length));
          if (head) {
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
        if (!focusLines.has(l)) add(line.from, line.from + fd[0].length, Decoration.replace({}));
      }
      // 自动链接 `<https://…>`：隐藏尖括号，URL 本身保留链接样式
      if (!inCode) {
        for (const m of line.text.matchAll(/<((?:https?|mailto):[^<>\s]+)>/gi)) {
          const start = line.from + (m.index ?? 0);
          if (reveal(start, start + m[0].length)) continue;
          add(start, start + 1, Decoration.replace({}));
          add(start + m[0].length - 1, start + m[0].length, Decoration.replace({}));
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

/** 仅供测试：按当前 state 计算 live 装饰集合（与插件内部同一实现） */
export const buildLiveDecorationsForTest = (view: EditorView, opts?: LivePreviewOpts) =>
  buildDecorations(view, opts);

