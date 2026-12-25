import { EditorView, keymap } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { history, historyKeymap } from "@codemirror/commands";
import { mdLanguage } from "../src/editor/markdownLang";
import { nfExtensions, nfTheme } from "../src/editor/extensions";

const DOC = `# 一级标题

## 二级 **加粗** 标题

正文：**粗** *斜* ~~删~~ ==高亮== \`行内代码\` [链接](https://example.com)

   ### 缩进的三级标题

Setext 标题
==========

- 无序一
- 无序二 **粗**
  - 嵌套

1. 有序一
2. 有序二

- [ ] 待办
- [x] 完成

> 引用 **粗** 与 \`代码\`
> > 嵌套引用

> [!warning] 注意
> callout 正文 ==高亮==

脚注引用[^1] 与自动链接 <https://example.com>，行内数学 $a^2+b^2=c^2$ 与美元 $5。

[^1]: 脚注内容 **粗**。

\`\`\`ts
const a = 1;
console.log(a + 2);
\`\`\`

| 名称 | 值 | 说明 |
| :--- | ---: | :---: |
| a | **1** | \`x\` |
| b | 2 | ==y== |

---

尾段 **粗** 结尾。
`;

const view = new EditorView({
  parent: document.getElementById("host"),
  state: EditorState.create({
    doc: DOC,
    selection: { anchor: DOC.length },
    extensions: [mdLanguage(), nfTheme, history(), keymap.of(historyKeymap), EditorView.lineWrapping,
      ...nfExtensions({ live: true, lineNumbers: false, getFiles: () => [] })],
  }),
});
const w = window;
w.view = view;
w.cell = (r, c) => document.querySelector(`.lp-live-table td[data-cell-row="${r}"][data-cell-col="${c}"]`);
w.tableSrc = () => view.state.doc.toString().split("\n").filter(l => l.startsWith("|"));
w.lines = () => [...document.querySelectorAll(".cm-line")].map(l => Math.round(l.getBoundingClientRect().height) + ":" + l.className.replace("cm-line", "").trim() + ":" + JSON.stringify(l.innerText.slice(0, 40)));
w.active = () => { const a = document.activeElement; return a ? a.tagName + (a.dataset && a.dataset.cellRow !== undefined ? `[r${a.dataset.cellRow}c${a.dataset.cellCol}]` : "") : "none"; };
w.leaks = () => {
  const pats = [["pipe", /\|/], ["dash3", /-{3}/], ["bold", /\*\*/], ["hi", /==/], ["strike", /~~/], ["tick", /`/], ["hash", /^\s*#{1,6}\s/], ["paren", /\]\(/], ["wiki", /\[\[/], ["bang", /!\[/], ["foot", /\[\^/], ["gt", /^\s*>\s/], ["callout", /\[!/], ["autolink", /<https?:/], ["math", /\$[^$\s]/]];
  const out = [];
  [...document.querySelectorAll(".cm-line")].forEach((l, i) => {
    if (l.querySelector("pre.lp-codeblock")) return;
    const t = l.innerText;
    const hits = pats.filter(([, re]) => re.test(t)).map(([n]) => n);
    if (hits.length) out.push(i + ":" + hits.join(",") + ":" + JSON.stringify(t.slice(0, 40)));
  });
  return out;
};
