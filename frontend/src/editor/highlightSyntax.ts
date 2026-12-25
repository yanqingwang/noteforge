/**
 * `==高亮==` 行内语法（Obsidian / Typora 通用）。
 *
 * GFM 不带高亮语法，这里按 lezer-markdown 的 GFM 删除线写法补一个节点：
 * 解析出 Highlight / HighlightMark 两个节点，装饰层据此隐藏 `==` 并着色。
 */
import { tags } from "@lezer/highlight";
import type { MarkdownConfig } from "@lezer/markdown";

const Punctuation = /[!-/:-@[-`{-~]/;
const HighlightDelim = { resolve: "Highlight", mark: "HighlightMark" };

export const Highlight: MarkdownConfig = {
  defineNodes: [
    { name: "Highlight", style: { "Highlight/...": tags.special(tags.content) } },
    { name: "HighlightMark", style: tags.processingInstruction },
  ],
  parseInline: [
    {
      name: "Highlight",
      parse(cx, next, pos) {
        if (next !== 61 /* '=' */ || cx.char(pos + 1) !== 61 || cx.char(pos + 2) === 61) return -1;
        const before = cx.slice(pos - 1, pos);
        const after = cx.slice(pos + 2, pos + 3);
        const sBefore = /\s|^$/.test(before);
        const sAfter = /\s|^$/.test(after);
        const pBefore = Punctuation.test(before);
        const pAfter = Punctuation.test(after);
        return cx.addDelimiter(
          HighlightDelim, pos, pos + 2,
          !sAfter && (!pAfter || sBefore || pBefore),
          !sBefore && (!pBefore || sAfter || pAfter),
        );
      },
      after: "Emphasis",
    },
  ],
};
