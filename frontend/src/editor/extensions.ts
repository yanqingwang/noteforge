/**
 * CM6 编辑扩展包：列表续行、自动配对、格式快捷键、粘贴/拖拽图片、
 * wikilink 自动补全、编辑器主题。
 */
import { EditorView, keymap } from "@codemirror/view";
import { EditorSelection } from "@codemirror/state";
import type { Extension } from "@codemirror/state";
import { autocompletion, closeBrackets } from "@codemirror/autocomplete";
import type { CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import { livePreview } from "./livePreview";
import { focusMode, typewriterMode, typewriterPadding } from "./focusMode";
import { tableEditing, pasteTableFromClipboard, tableContextMenuHandler } from "./tableEdit";

// ── 列表续行（ED-05）────────────────────────────────────────────────

const LIST_RE = /^(\s*)([-*+]\s\[( |x|X)\]\s|[-*+]\s|(\d+)([.)])\s|>\s?)/;

/** 回车：续行列表/引用/任务；空项回车取消列表。（导出供测试） */
export function listContinue(view: EditorView): boolean {
  const { state } = view;
  const changes: { from: number; to: number; insert: string }[] = [];
  const cursors: number[] = [];
  let matched = false;
  for (const range of state.selection.ranges) {
    if (!range.empty) continue;
    const line = state.doc.lineAt(range.head);
    const m = line.text.match(LIST_RE);
    if (!m) continue;
    matched = true;
    const marker = m[2] ?? (m[4] !== undefined ? `${m[4]}${m[5]} ` : "");
    const rest = line.text.slice(m[0].length);
    // 空项回车 → 清掉列表标记
    if (rest.trim() === "") {
      changes.push({ from: line.from, to: line.to, insert: m[1] });
      cursors.push(line.from + m[1].length);
      continue;
    }
    // 任务列表续行为 `- [ ] `；有序列表数字 +1
    let nextMarker = marker;
    const taskMatch = marker.match(/^([-*+]\s)\[( |x|X)\]\s$/);
    if (taskMatch) nextMarker = `${taskMatch[1]}[ ] `;
    const olMatch = marker.match(/^(\d+)([.)])\s$/);
    if (olMatch) nextMarker = `${parseInt(olMatch[1]) + 1}${olMatch[2]} `;
    const insert = "\n" + m[1] + nextMarker;
    changes.push({ from: range.head, to: range.head, insert });
    // 光标置于新标记末尾
    cursors.push(range.head + insert.length);
  }
  if (!matched) return false;
  view.dispatch({
    changes,
    selection: EditorSelection.create(cursors.map(c => EditorSelection.cursor(c))),
    scrollIntoView: true,
  });
  return true;
}

// ── 格式化快捷键（ED-04）────────────────────────────────────────────

/**
 * 代码行里的 Tab：插入两个空格（Typora 同款），不让焦点跳走。
 * 只认被行装饰标成 `.lp-codeline` 的行 —— 正文里 Tab 仍是焦点跳转。
 * Shift-Tab 删掉光标前最多两个空格。
 */
export function codeBlockTab(view: EditorView, shift = false): boolean {
  const { state } = view;
  // 代码行有 `.lp-codeline` 行装饰：用文档位置反查该行的 DOM 节点
  const lineEls = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
  const isCodeLine = (pos: number) => {
    const line = state.doc.lineAt(pos);
    const dom = lineEls.find((el) => {
      const p = view.posAtDOM(el, 0);
      return p <= line.from && line.from <= p + (el.textContent ?? "").length;
    });
    return !!dom?.classList.contains("lp-codeline");
  };
  const inCode = state.selection.ranges.every((r) => isCodeLine(r.from));
  if (!inCode) return false;
  const changes: { from: number; to: number; insert: string }[] = [];
  const cursors: number[] = [];
  for (const r of state.selection.ranges) {
    if (!shift) {
      changes.push({ from: r.from, to: r.to, insert: "  " });
      cursors.push(r.from + 2);
    } else {
      const line = state.doc.lineAt(r.from);
      const before = state.doc.sliceString(line.from, r.from);
      const n = Math.min(2, before.length - before.replace(/ +$/, "").length);
      changes.push({ from: r.from - n, to: r.from, insert: "" });
      cursors.push(r.from - n);
    }
  }
  view.dispatch({ changes, selection: EditorSelection.create(cursors.map((c) => EditorSelection.cursor(c))) });
  return true;
}

/** 将选区（或光标词）包裹为 inline 标记；无选区时插入标记并让光标居中 */
function toggleWrap(view: EditorView, mark: string, placeholder = "文本"): boolean {
  const { state } = view;
  const changes: { from: number; to: number; insert: string }[] = [];
  const cursors: number[] = [];
  const m = mark.length;
  for (const range of state.selection.ranges) {
    const text = state.sliceDoc(range.from, range.to);
    const before = state.sliceDoc(Math.max(0, range.from - m), range.from);
    const after = state.sliceDoc(range.to, Math.min(state.doc.length, range.to + m));
    if (before === mark && after === mark) {
      // 选区/光标在成对标记内 → 取消包裹
      changes.push({ from: range.from - m, to: range.from, insert: "" });
      changes.push({ from: range.to, to: range.to + m, insert: "" });
      cursors.push(range.from - m + text.length);
    } else if (text.startsWith(mark) && text.endsWith(mark) && text.length >= m * 2) {
      // 选区本身含标记 → 剥掉
      changes.push({ from: range.from, to: range.to, insert: text.slice(m, -m) });
      cursors.push(range.from + text.length - m * 2);
    } else if (range.empty) {
      changes.push({ from: range.from, to: range.to, insert: `${mark}${placeholder}${mark}` });
      cursors.push(range.from + m);
    } else {
      changes.push({ from: range.from, to: range.to, insert: `${mark}${text}${mark}` });
      cursors.push(range.from + text.length + m * 2);
    }
  }
  view.dispatch({
    changes,
    selection: EditorSelection.create(cursors.map(c => EditorSelection.cursor(c))),
    scrollIntoView: true,
  });
  return true;
}

/** 行前缀切换（标题/引用/无序列表）；prefix=null 清除 */
function linePrefix(view: EditorView, prefix: string | null): boolean {
  const { state } = view;
  const changes: { from: number; to: number; insert: string }[] = [];
  const lines = new Set<number>();
  for (const range of state.selection.ranges) {
    const a = state.doc.lineAt(range.from).number;
    const b = state.doc.lineAt(range.to).number;
    for (let l = a; l <= b; l++) lines.add(l);
  }
  for (const l of lines) {
    const line = state.doc.line(l);
    const existing = line.text.match(/^(#{1,6}\s|>\s|- |\d+\. )/)?.[0];
    if (prefix === null) {
      if (existing) changes.push({ from: line.from, to: line.from + existing.length, insert: "" });
    } else if (existing === prefix) {
      changes.push({ from: line.from, to: line.from + existing.length, insert: "" });
    } else {
      if (existing) changes.push({ from: line.from, to: line.from + existing.length, insert: "" });
      changes.push({ from: line.from, to: line.from, insert: prefix });
    }
  }
  view.dispatch({ changes, scrollIntoView: true });
  return true;
}

function codeBlock(view: EditorView): boolean {
  const { state } = view;
  const range = state.selection.main;
  const line = state.doc.lineAt(range.from);
  const needsNl = line.from !== range.from || !line.text.trim();
  const insert = (needsNl ? "\n" : "") + "```\n\n```";
  view.dispatch({
    changes: { from: range.from, to: range.to, insert },
    selection: { anchor: range.from + insert.length - 3 },
    scrollIntoView: true,
  });
  return true;
}

function insertLink(view: EditorView): boolean {
  const { state } = view;
  const range = state.selection.main;
  const text = state.sliceDoc(range.from, range.to) || "链接文本";
  const insert = `[${text}](url)`;
  view.dispatch({
    changes: { from: range.from, to: range.to, insert },
    selection: EditorSelection.range(range.from + text.length + 3, range.from + insert.length - 1),
    scrollIntoView: true,
  });
  return true;
}

// ── 粘贴/拖拽图片（ED-07）───────────────────────────────────────────

/** 图片/附件插入配置（对标 Obsidian「文件与链接」）。 */
export interface AttachConfig {
  /** vault 相对附件目录，如 "attachments"。 */
  dir: string;
  /** 是否放入 `YYYY-MM/` 子目录。 */
  subfolder: boolean;
  /** markdown 引用样式。 */
  linkStyle: "wikilink" | "markdown";
  /** 文件名方案。 */
  nameStyle: "timestamp" | "sequence";
  /** 链接路径写法。 */
  linkFormat: "absolute" | "relative" | "shortest";
  /** 粘贴的光栅图片是否转成 webp。 */
  convertWebp: boolean;
}

export const DEFAULT_ATTACH_CONFIG: AttachConfig = {
  dir: "attachments", subfolder: true, linkStyle: "wikilink",
  nameStyle: "timestamp", linkFormat: "absolute", convertWebp: false,
};

/** 本次会话已写入的附件相对路径，用于避免同毫秒/同名覆盖。 */
const usedNames = new Set<string>();

const pad2 = (n: number) => String(n).padStart(2, "0");

/**
 * 生成附件的 vault 相对路径（纯函数，便于测试）。
 * - timestamp：`<dir>[/YYYY-MM]/YYYYMMDDHHmmss.ext`
 * - sequence： `<dir>[/YYYY-MM]/img-<epoch_ms>-<n>.ext`
 * 名称冲突时追加 `-1`/`-2`…（`sequence` 的 `n` 从 0 起递增）。
 */
export function buildAttachmentRel(
  cfg: Pick<AttachConfig, "dir" | "subfolder" | "nameStyle">,
  ext: string,
  now: Date,
  isTaken: (rel: string) => boolean,
): string {
  const dir = cfg.dir.trim().replace(/^\/+|\/+$/g, "") || "attachments";
  const ym = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
  const base = cfg.subfolder ? `${dir}/${ym}` : dir;
  if (cfg.nameStyle === "sequence") {
    const stem = `img-${now.getTime()}`;
    for (let n = 0; ; n++) {
      const rel = `${base}/${stem}-${n}.${ext}`;
      if (!isTaken(rel)) return rel;
    }
  }
  const stem = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  let rel = `${base}/${stem}.${ext}`;
  for (let n = 1; isTaken(rel); n++) rel = `${base}/${stem}-${n}.${ext}`;
  return rel;
}

/** 由相对路径生成 markdown 插入文本（纯函数）。 */
export function buildImageMarkdown(rel: string, linkStyle: "wikilink" | "markdown", alt = ""): string {
  return linkStyle === "markdown" ? `![${alt}](${rel})` : `![[${rel}]]`;
}

const baseName = (p: string) => p.split("/").pop() || p;

/** 从 `fromDir` 到 vault 相对路径 `toPath` 的相对写法（纯函数）。 */
export function relativePath(fromDir: string, toPath: string): string {
  const from = fromDir.split("/").filter(Boolean);
  const to = toPath.split("/").filter(Boolean);
  let i = 0;
  while (i < from.length && i < to.length && from[i] === to[i]) i++;
  return [...Array(from.length - i).fill(".."), ...to.slice(i)].join("/");
}

/**
 * 生成写入笔记的链接路径（纯函数）。
 * - `absolute`（默认，等同历史行为）：vault 相对全路径 `attachments/2026-10/x.png`
 * - `relative`：相对当前笔记所在目录 `../attachments/2026-10/x.png`
 * - `shortest`：仅文件名 `x.png`（vault 内唯一时），否则回落 absolute
 */
export function buildImageLinkPath(
  rel: string,
  linkFormat: "absolute" | "relative" | "shortest",
  ctx: { activeFile?: string; files?: string[] } = {},
): string {
  if (linkFormat === "shortest") {
    const base = baseName(rel);
    const taken = (ctx.files ?? []).some(f => baseName(f) === base);
    return taken ? rel : base;
  }
  if (linkFormat === "relative") {
    const active = ctx.activeFile ?? "";
    const dir = active.includes("/") ? active.slice(0, active.lastIndexOf("/")) : "";
    return relativePath(dir, rel) || rel;
  }
  return rel;
}

/** 可安全转 webp 的光栅格式（不动 svg/gif/ico，避免丢矢量/动画）。 */
const WEBP_CONVERTIBLE = new Set(["png", "jpg", "jpeg", "bmp"]);

/** 用 canvas 把图片编码为 webp；不支持/失败时返回 null（调用方回落原图）。 */
async function encodeWebp(file: File, quality = 0.92): Promise<Blob | null> {
  try {
    if (typeof createImageBitmap !== "function" || typeof document === "undefined") return null;
    const bmp = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bmp, 0, 0);
    bmp.close?.();
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/webp", quality));
    return blob && blob.size > 0 ? blob : null;
  } catch {
    return null;
  }
}

async function saveImage(view: EditorView, file: File, opts: EditorExtOptions, pos?: number): Promise<void> {
  let ext = (file.name.match(/\.(\w+)$/)?.[1] || file.type.split("/")[1] || "png").toLowerCase();
  const cfg = opts.getAttachConfig?.() ?? DEFAULT_ATTACH_CONFIG;
  const isTaken = (rel: string) => usedNames.has(rel) || (opts.getFiles?.() ?? []).includes(rel);
  // 转 webp（默认关闭）—— 成功后扩展名随之改变
  let blob: Blob = file;
  if (cfg.convertWebp && WEBP_CONVERTIBLE.has(ext)) {
    const webp = await encodeWebp(file);
    if (webp) { blob = webp; ext = "webp"; }
  }
  const rel = buildAttachmentRel(cfg, ext, new Date(), isTaken);
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const data = Array.from(new Uint8Array(await blob.arrayBuffer()));
    await invoke("write_attachment", { path: rel, data });
    usedNames.add(rel);
    const linkPath = buildImageLinkPath(rel, cfg.linkFormat, {
      activeFile: opts.getActiveFile?.() ?? "",
      files: opts.getFiles?.() ?? [],
    });
    const alt = file.name.replace(/\.[^.]+$/, "");
    const insertText = buildImageMarkdown(linkPath, cfg.linkStyle, alt);
    const p = pos ?? view.state.selection.main.head;
    view.dispatch({ changes: { from: p, insert: insertText }, selection: { anchor: p + insertText.length } });
  } catch (e) {
    console.error("保存图片失败", e);
  }
}

function pasteImageHandler(view: EditorView, event: ClipboardEvent, opts: EditorExtOptions): boolean {
  const files = Array.from(event.clipboardData?.files ?? []).filter(f => f.type.startsWith("image/"));
  if (files.length === 0) return false;
  event.preventDefault();
  files.forEach(f => saveImage(view, f, opts));
  return true;
}

function dropImageHandler(view: EditorView, event: DragEvent, opts: EditorExtOptions): boolean {
  const files = Array.from(event.dataTransfer?.files ?? []).filter(f => f.type.startsWith("image/"));
  if (files.length === 0) return false;
  event.preventDefault();
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
  files.forEach(f => saveImage(view, f, opts, pos ?? undefined));
  return true;
}

// ── wikilink 自动补全（ED-08）───────────────────────────────────────

function makeWikilinkSource(getFiles: () => string[]) {
  return (context: CompletionContext): CompletionResult | null => {
    const before = context.matchBefore(/\[\[([^\]\n|]*)/);
    if (!before) return null;
    const filter = before.text.slice(2);
    const files = getFiles()
      .filter(f => f.toLowerCase().includes(filter.toLowerCase()))
      .slice(0, 30)
      .map(f => ({
        label: f,
        type: "file",
        apply: `[[${f}]]`,
      }));
    return { from: before.from + 2, options: files, validFor: /^[^\]\n|]*$/ };
  };
}

// ── #tag 自动补全（对标 Obsidian 标签补全）────────────────────────────
// 触发条件：光标前是 `#` + 至少一个标签字符，且 `#` 的前一个字符是行首/空白/标点。
// 排除：`[[note#标题]]`（# 前是词字符或 [）、`## 标题`（# 前是 #）、URL 锚点。

/** 标签字符集：ascii 词字符 + 中文 + 嵌套分隔符 `/` 与连字符 */
const TAG_CHARS = "\\w\\u4e00-\\u9fff/-";
const TAG_TRIGGER_RE = new RegExp(`#([${TAG_CHARS}]+)$`);
const TAG_VALID_RE = new RegExp(`^[${TAG_CHARS}]*$`);

export function makeTagSource(getTags: () => string[]) {
  return (context: CompletionContext): CompletionResult | null => {
    const m = context.matchBefore(TAG_TRIGGER_RE);
    if (!m) return null;
    const hashPos = m.from;
    if (hashPos > 0) {
      const prev = context.state.sliceDoc(hashPos - 1, hashPos);
      // # 前面是词字符/括号/# → 不是标签起始（标题记号、wikilink 锚点、URL）
      if (/[\w[\]#]/.test(prev)) return null;
    }
    const filter = m.text.slice(1).toLowerCase();
    const options = getTags()
      .filter(t => t.toLowerCase().includes(filter))
      .slice(0, 30)
      .map(t => ({
        label: `#${t}`,
        type: "keyword",
        // from 在 # 之后，apply 只替换标签名部分；尾随空格便于继续输入
        apply: `${t} `,
      }));
    if (!options.length) return null;
    return { from: hashPos + 1, options, validFor: TAG_VALID_RE };
  };
}

// ── 主题 ────────────────────────────────────────────────────────────

/**
 * 编辑器配色：亮/暗两套写死在这里。
 *
 * CodeMirror 主题是 JS 注入的 CSS 字符串，语法高亮又是一套独立调色板，
 * 强行换成 CSS 变量会让 JS 侧读色（高亮混合等）拿不到值 —— 所以这里用查表，
 * 不用 `dark ? … : …` 三元：颜色值集中一处，改配色只改这张表。
 */
const LP_PALETTE = {
  light: {
    bg: "#fefefe", fg: "#24292f", caret: "#222",
    gutterBg: "#fafafa", gutterFg: "#bbb",
    activeLine: "rgba(0,0,0,0.03)", activeLineGutterFg: "#666",
    h6: "#666", del: "#999",
    inlineCodeBg: "#f0f1f3", inlineCodeFg: "#cf222e",
    mark: "#b3b3b3",
    quoteBorder: "#d0d7de", quoteFg: "#57606a",
    codeBg: "#f6f8fa",
    tableBorder: "#d0d7de", tableHoverBg: "#eef2f7",
    link: "#0969da", wikilinkBg: "#ddf4ff", wikilinkHoverBg: "#b6e0ff",
    missingFg: "#bc4c00", missingBg: "#ffe8d6",
    bullet: "#57606a",
    selection: "#b4d5fe !important",
    searchMatch: "#fff3c4", searchMatchSelected: "#ffd700",
    codeKeyword: "#cf222e", codeString: "#0a3069", codeNumber: "#0550ae",
    codeComment: "#6e7781", codeTitle: "#8250df", codeAttr: "#0550ae", codeMeta: "#116329",
  },
  dark: {
    bg: "#1e1e1e", fg: "#d4d4d4", caret: "#e6e6e6",
    gutterBg: "#252526", gutterFg: "#5a5a5a",
    activeLine: "rgba(255,255,255,0.05)", activeLineGutterFg: "#cfcfcf",
    h6: "#9a9a9a", del: "#808080",
    inlineCodeBg: "#2d2d30", inlineCodeFg: "#f0a5a5",
    mark: "#5a5a5a",
    quoteBorder: "#3c3c3c", quoteFg: "#a0a0a0",
    codeBg: "#252526",
    tableBorder: "#3c3c3c", tableHoverBg: "#2f2f33",
    link: "#6cb2ff", wikilinkBg: "#1c3a5e", wikilinkHoverBg: "#26507f",
    missingFg: "#f0883e", missingBg: "#3a2a12",
    bullet: "#8a8a8a",
    selection: "#264f78 !important",
    searchMatch: "#5a3d10", searchMatchSelected: "#8a5a12",
    codeKeyword: "#ff7b72", codeString: "#a5d6ff", codeNumber: "#79c0ff",
    codeComment: "#8b949e", codeTitle: "#d2a8ff", codeAttr: "#79c0ff", codeMeta: "#7ee787",
  },
} as const;

export const lpThemeStyles = (dark: boolean) => {
  const p = LP_PALETTE[dark ? "dark" : "light"];
  return {
    "&": {
      fontSize: "14px",
      backgroundColor: p.bg,
      color: p.fg,
    },
    ".cm-scroller": {
      // 正文用比例字体（与预览一致，Typora 同款）；代码另走 .lp-codeline 的等宽字体
      fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", "Segoe UI", sans-serif',
      lineHeight: "1.7",
      padding: "12px 16px",
    },
    // 行内定位上下文：代码块语言标签、行内控件都相对各自所在行定位。
    // 用 relative 而不是 absolute：absolute 会让行高塌陷，absolute 子元素
    // 也不再参与行高计算 —— 标签浮在代码上方时不会把整块顶歪。
    ".cm-line": { position: "relative" },
    ".cm-content": { caretColor: p.caret },
    ".cm-gutters": {
      backgroundColor: p.gutterBg,
      color: p.gutterFg, border: "none",
    },
    ".cm-activeLine": { backgroundColor: p.activeLine },
    ".cm-activeLineGutter": { backgroundColor: "transparent", color: p.activeLineGutterFg },
    // Live preview 视觉
    // 缩进过的标题（`   ## 标题`）：缩进空格留在行首，用负 text-indent 抵消
    ".lp-heading": { fontWeight: 600, textIndent: "calc(-1ch * var(--lp-indent, 0))" },
    ".lp-h1": { fontSize: "1.9em", lineHeight: "1.4" },
    ".lp-h2": { fontSize: "1.6em", lineHeight: "1.4" },
    ".lp-h3": { fontSize: "1.35em" },
    ".lp-h4": { fontSize: "1.2em" },
    ".lp-h5": { fontSize: "1.1em" },
    ".lp-h6": { fontSize: "1em", color: p.h6 },
    // setext 标题的下划线行：内容已并进标题行，整行不占高度
    ".lp-heading-underline": { height: "0px" },
    ".lp-bold": { fontWeight: 700 },
    ".lp-italic": { fontStyle: "italic" },
    ".lp-del": { textDecoration: "line-through", color: p.del },
    ".lp-highlight": { backgroundColor: p.searchMatch, borderRadius: "2px", padding: "0 1px" },
    ".lp-inline-code": {
      background: p.inlineCodeBg, borderRadius: "4px",
      padding: "1px 4px", color: p.inlineCodeFg, fontSize: "0.92em",
    },
    ".lp-mark": { color: p.mark },
    ".lp-quote": {
      borderLeft: `3px solid ${p.quoteBorder}`,
      color: p.quoteFg,
    },
    // 引用层级缩进（`> ` 全部隐藏，靠缩进表达嵌套）
    ".lp-quote-1": { paddingLeft: "10px" },
    ".lp-quote-2": { marginLeft: "18px", paddingLeft: "10px" },
    ".lp-quote-3": { marginLeft: "36px", paddingLeft: "10px" },
    ".lp-quote-4": { marginLeft: "54px", paddingLeft: "10px" },
    // callout（`> [!note]`）：标题行带类型徽标
    ".lp-callout": { background: p.codeBg, borderRadius: "4px" },
    ".lp-callout-label": {
      display: "inline-block", padding: "0 6px", marginRight: "6px",
      borderRadius: "4px", background: "#3b82f6", color: "#fff", fontSize: "0.85em",
    },
    ".lp-callout-tip .lp-callout-label, .lp-callout-success .lp-callout-label, .lp-callout-done .lp-callout-label": { background: "#10b981" },
    ".lp-callout-warning .lp-callout-label, .lp-callout-caution .lp-callout-label, .lp-callout-attention .lp-callout-label": { background: "#f59e0b" },
    ".lp-callout-danger .lp-callout-label, .lp-callout-error .lp-callout-label, .lp-callout-bug .lp-callout-label, .lp-callout-failure .lp-callout-label": { background: "#ef4444" },
    ".lp-callout-quote .lp-callout-label, .lp-callout-abstract .lp-callout-label, .lp-callout-summary .lp-callout-label, .lp-callout-tldr .lp-callout-label": { background: "#6b7280" },
    // 脚注
    ".lp-footnote-ref": { color: p.link, fontSize: "0.75em", verticalAlign: "super" },
    ".lp-footnote-def": { color: p.quoteFg, fontSize: "0.92em" },
    // 行内数学：公式字体显示，去掉 `$`
    ".lp-math": { fontFamily: "\"Latin Modern Math\", \"STIX Two Math\", serif", fontStyle: "italic" },
    // 块级公式 `$$ … $$`：由 StateField 提供块级 widget，居中显示
    ".lp-math-block": {
      display: "block", textAlign: "center", margin: "10px 0",
      fontSize: "1.05em", whiteSpace: "pre-wrap",
    },
    // HTML 块：源码行隐藏，块内容以渲染结果呈现
    ".lp-htmlblock": { height: "0px", padding: "0px" },
    ".lp-htmlblock-first": { height: "auto" },
    ".lp-htmlblock-tail": { height: "0px" },
    ".lp-htmlblock-body": { display: "block" },
    // 代码块：内容行仍是编辑器原生行（可直接点进去打字），底色/圆角靠行装饰拼出来。
    // 首行额外让出右上角给语言标签，末行留给闭合围栏收尾。
    ".lp-codeline": {
      background: p.codeBg, lineHeight: "1.6", minHeight: "0px",
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      fontSize: "0.92em", paddingLeft: "12px", paddingRight: "12px",
      marginTop: "0px", marginBottom: "0px",
    },
    ".lp-codeline-first": {
      borderTopLeftRadius: "6px", borderTopRightRadius: "6px",
      paddingTop: "8px", paddingRight: "52px",
    },
    // 末行补下圆角与底边：CSS 没有「代码块最后一行」的钩子，靠相邻的闭合围栏行来收
    ".lp-codeline:has(+ .lp-codeline-fence)": {
      borderBottomLeftRadius: "6px", borderBottomRightRadius: "6px", paddingBottom: "8px",
    },
    // 围栏行缩成 0 高度：语言名改由 .lp-code-lang 小标签浮在内容首行右上角
    ".lp-codeline-fence": {
      height: "0px", minHeight: "0px", padding: "0px", overflow: "hidden",
    },
    ".lp-codeline-fence-shown": { background: p.codeBg, opacity: "0.7", fontSize: "0.85em" },
    // 语言名（```js → js）浮在首行代码右上角：用伪元素渲染，不占行高、
    // 不需要额外的 widget 行（0 高度行里的 widget 会被裁掉）
    ".lp-codeline-first[data-lang]::after": {
      content: "attr(data-lang)",
      position: "absolute", right: "8px", top: "8px",
      color: p.quoteFg, fontSize: "0.75em", fontFamily: "inherit",
      opacity: "0.75", pointerEvents: "none", userSelect: "none",
    },
    // CM6 把零宽 widget 占位图设为 block：在代码块行里会各自撑出一个空行盒，
    // 把首行顶出多余空白。这里按行内占位处理（仍是零宽）。
    ".lp-codeline .cm-widgetBuffer": { display: "inline", height: "0px" },
    // 代码 token 着色（live 模式的逐行 hljs 装饰）：GitHub / Typora 相近的配色
    ".lp-codeline .hljs-keyword, .lp-codeline .hljs-literal, .lp-codeline .hljs-type, .lp-codeline .hljs-built_in, .lp-codeline .hljs-symbol": { color: p.codeKeyword },
    ".lp-codeline .hljs-string, .lp-codeline .hljs-regexp, .lp-codeline .hljs-char.escape_": { color: p.codeString },
    ".lp-codeline .hljs-number": { color: p.codeNumber },
    ".lp-codeline .hljs-comment, .lp-codeline .hljs-quote": { color: p.codeComment, fontStyle: "italic" },
    ".lp-codeline .hljs-title, .lp-codeline .hljs-title.function_, .lp-codeline .hljs-section, .lp-codeline .hljs-selector-class": { color: p.codeTitle },
    ".lp-codeline .hljs-attr, .lp-codeline .hljs-attribute, .lp-codeline .hljs-property, .lp-codeline .hljs-variable, .lp-codeline .hljs-template-variable, .lp-codeline .hljs-selector-tag, .lp-codeline .hljs-tag": { color: p.codeAttr },
    ".lp-codeline .hljs-meta, .lp-codeline .hljs-doctag, .lp-codeline .hljs-addition, .lp-codeline .hljs-params": { color: p.codeMeta },
    ".lp-codeline .hljs-deletion": { color: p.inlineCodeFg },
    ".lp-codeline .hljs-emphasis": { fontStyle: "italic" },
    ".lp-codeline .hljs-strong": { fontWeight: 700 },
    // ── 表格（live 模式整体渲染成 <table>，光标在内也保持表格外观）──
    ".lp-live-table": {
      // block 而不是 inline-block：inline-block 会被塞进行内盒，跟随行首的
      // 缩进/对齐方式，表格左边缘与正文对不齐（Typora 里表格与正文同左）
      display: "block", maxWidth: "100%", margin: "8px 0",
      overflowX: "auto", cursor: "text",
    },
    ".lp-live-table table": {
      borderCollapse: "collapse", fontFamily: "inherit", fontSize: "1em",
      lineHeight: "1.6", tableLayout: "auto", minWidth: "120px",
    },
    ".lp-live-table th, .lp-live-table td": {
      border: `1px solid ${p.tableBorder}`, padding: "4px 10px",
      textAlign: "left", whiteSpace: "pre-wrap", wordBreak: "break-word",
      verticalAlign: "top", minWidth: "48px", outline: "none",
    },
    ".lp-live-table th": { fontWeight: 600, background: p.codeBg },
    '.lp-live-table [data-align="center"]': { textAlign: "center" },
    '.lp-live-table [data-align="right"]': { textAlign: "right" },
    // 格内编辑：该格亮出边框提示「正在编辑」，悬停行淡底
    ".lp-live-table td:focus, .lp-live-table th:focus": {
      boxShadow: `inset 0 0 0 2px ${p.link}`, background: p.bg,
    },
    ".lp-live-table tr.lp-hover td, .lp-live-table tr.lp-hover th": {
      background: p.tableHoverBg,
    },
    ".lp-live-table .lp-tc-img": { maxHeight: "2em", verticalAlign: "middle" },
    ".lp-link": { color: p.link, textDecoration: "underline" },
    ".lp-wikilink": {
      color: p.link, background: p.wikilinkBg,
      borderRadius: "3px", padding: "1px 4px", cursor: "pointer",
    },
    ".lp-wikilink:hover": { background: p.wikilinkHoverBg, textDecoration: "underline" },
    ".lp-wikilink-missing": {
      color: p.missingFg, background: p.missingBg,
      borderBottom: "1px dashed currentColor",
    },
    // 行内显示：段落里单独一行的图片（`![](x.png)`）不会额外撑出一个空行盒
    ".lp-embed-image": { display: "inline-block", verticalAlign: "bottom" },
    ".lp-embed-image img": { display: "block" },
    // 引擎解码不了的格式（Chromium 不解 HEIC）：显示为可点击的附件条，不留破图标
    ".lp-attachment-chip": {
      display: "inline-flex", alignItems: "center", gap: "6px",
      padding: "4px 10px", margin: "4px 0",
      border: `1px solid ${p.quoteBorder}`, borderRadius: "6px",
      background: p.codeBg, color: p.quoteFg, fontSize: "12px", cursor: "pointer",
    },
    ".lp-task-checkbox": { marginRight: "4px", cursor: "pointer" },
    ".lp-bullet": { color: p.bullet, fontWeight: 700 },
    ".lp-hr": {
      display: "inline-block", width: "100%", verticalAlign: "middle",
      borderTop: `1px solid ${p.tableBorder}`, height: 0,
    },
    // ── 焦点模式（打字机模式的上下留白见 typewriterPadding 主题） ──
    ".nf-focus-dim": { opacity: 0.3, transition: "opacity .15s" },
    ".cm-selectionBackground": { backgroundColor: p.selection },
    ".cm-searchMatch": { backgroundColor: p.searchMatch },
    ".cm-searchMatch-selected": { backgroundColor: p.searchMatchSelected },
  };
};

export const nfTheme = EditorView.theme(lpThemeStyles(false));
export const nfThemeDark = EditorView.theme(lpThemeStyles(true));

export function themeFor(name: "light" | "dark"): Extension {
  return name === "dark" ? nfThemeDark : nfTheme;
}

// ── 汇总 ────────────────────────────────────────────────────────────

export interface EditorExtOptions {
  /** live 模式：启用 Live Preview 装饰 */
  live: boolean;
  /** 是否显示行号（source/split 模式） */
  lineNumbers: boolean;
  /** wikilink 补全文件列表 */
  getFiles: () => string[];
  /** #tag 补全标签列表（全库已有标签，不含 `#`） */
  getTags?: () => string[];
  /** 亮/暗主题 */
  theme?: "light" | "dark";
  /** 焦点模式：仅光标所在块正常显示（可热切换） */
  focus?: boolean;
  /** 打字机模式：光标行垂直居中（可热切换） */
  typewriter?: boolean;
  /** 追加 keymap（Ctrl+S 等，优先级更高） */
  extraKeys?: any[];
  /** wikilink 目标是否存在于 vault（live 模式下标记未解析链接） */
  resolveLink?: (target: string) => boolean;
  /** 图片/附件插入配置（getter，热更新无需重建 EditorView） */
  getAttachConfig?: () => AttachConfig;
  /** 当前激活文件路径（relative 链接格式需要） */
  getActiveFile?: () => string;
  /** 图片 src 解析（data URL / asset URL），供 Live Preview 与预览面板复用 */
  resolveImageSrc?: (rel: string) => Promise<string>;
}

export function nfExtensions(opts: EditorExtOptions): Extension[] {
  return [
    themeFor(opts.theme ?? "light"),
    ...(opts.live ? [livePreview({ resolveLink: opts.resolveLink, resolveImageSrc: opts.resolveImageSrc })] : []),
    ...(opts.focus ? [focusMode()] : []),
    ...(opts.typewriter ? [typewriterMode(), typewriterPadding] : []),
    tableEditing(),
    autocompletion({ override: [makeWikilinkSource(opts.getFiles), makeTagSource(opts.getTags ?? (() => []))] }),
    closeBrackets(),
    EditorView.domEventHandlers({
      paste: ((view: EditorView, e: ClipboardEvent) => {
        // 1) 图片文件粘贴  2) Excel/网页表格粘贴（HTML table 或 TSV）
        if (pasteImageHandler(view, e, opts)) return true;
        return pasteTableFromClipboard(view, e);
      }) as any,
      drop: ((view: EditorView, e: DragEvent) => dropImageHandler(view, e, opts)) as any,
      contextmenu: ((view: EditorView, e: MouseEvent) => tableContextMenuHandler(view, e)) as any,
    }),
    keymap.of([
      ...(opts.extraKeys ?? []),
      { key: "Tab", run: (v) => codeBlockTab(v, false) },
      { key: "Shift-Tab", run: (v) => codeBlockTab(v, true) },
      { key: "Enter", run: listContinue },
      { key: "Mod-b", run: (v) => toggleWrap(v, "**") },
      { key: "Mod-i", run: (v) => toggleWrap(v, "*") },
      { key: "Mod-Shift-x", run: (v) => toggleWrap(v, "~~") },
      { key: "Mod-e", run: (v) => toggleWrap(v, "`") },
      { key: "Mod-k", run: insertLink },
      { key: "Mod-Shift-k", run: codeBlock },
      { key: "Mod-1", run: (v) => linePrefix(v, "# ") },
      { key: "Mod-2", run: (v) => linePrefix(v, "## ") },
      { key: "Mod-3", run: (v) => linePrefix(v, "### ") },
      { key: "Mod-4", run: (v) => linePrefix(v, "#### ") },
      { key: "Mod-5", run: (v) => linePrefix(v, "##### ") },
      { key: "Mod-6", run: (v) => linePrefix(v, "###### ") },
      { key: "Mod-Shift-8", run: (v) => linePrefix(v, "- ") },
      { key: "Mod-Shift-.", run: (v) => linePrefix(v, "> ") },
      { key: "Mod-0", run: (v) => linePrefix(v, null) },
    ]),
  ];
}
