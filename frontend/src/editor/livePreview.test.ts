/**
 * Live Preview 装饰测试：图片/链接/行内标记/表格/代码/公式/HTML 块的渲染
 * 与「触及即展开」粒度，以及块内空白点击的重定向（contentPos / hiddenSourcePos）。
 */
import { describe, it, expect } from "vitest";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { EditorState, type StateEffectType, type StateField } from "@codemirror/state";
import { markdown } from "@codemirror/lang-markdown";
import { Language } from "@codemirror/language";
import { GFM } from "@lezer/markdown";
import { nfExtensions } from "./extensions";
import { buildLiveDecorationsForTest, shouldReveal, contentPos, hiddenSourcePos, liveTableField } from "./livePreview";
import { mdLanguage } from "./markdownLang";

/** 光标落在指定位置（用于「触及才展开」的粒度测试）。 */
function makeViewAt(doc: string, anchor: number) {
  return new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      selection: { anchor },
      extensions: [
        markdown({ extensions: [GFM] }),
        ...nfExtensions({ live: true, lineNumbers: false, getFiles: () => [] }),
      ],
    }),
  });
}

function makeView(doc: string) {
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      // 光标放末尾空行：首行成为“非光标行”，才会被 live 装饰
      selection: { anchor: doc.length },
      extensions: [
        markdown({ extensions: [GFM] }),
        ...nfExtensions({
          live: true, lineNumbers: false, getFiles: () => [],
          resolveImageSrc: async () => "data:image/png;base64,AAAA",
        }),
      ],
    }),
  });
  return view;
}

const countImages = (view: EditorView) => view.dom.querySelectorAll(".lp-embed-image").length;

describe("livePreview 图片渲染", () => {
  it("![[attachments/a.png]] 内联渲染", () => {
    const view = makeView("![[attachments/a.png]]\n\n");
    expect(countImages(view)).toBe(1);
    view.destroy();
  });

  it("![alt](attachments/b.png) 内联渲染", () => {
    const view = makeView("![x](attachments/b.png)\n\n");
    expect(countImages(view)).toBe(1);
    view.destroy();
  });

  it("非图片扩展名不渲染", () => {
    const view = makeView("![x](attachments/note.md)\n\n");
    expect(countImages(view)).toBe(0);
    view.destroy();
  });

  // iPhone 默认拍照格式：WKWebView 原生可解码，必须按图片渲染（此前退化成纯文本）
  it("![[IMG_xxx.heic]] 与 ![x](x.HEIF) 都按图片内联渲染", () => {
    const view = makeView("![[attachments/IMG_20261117_102354.heic]]\n\n![x](attachments/b.HEIF)\n\n");
    expect(countImages(view)).toBe(2);
    view.destroy();
  });

  it("图片解码失败时不留破图标：收起 img，改显示附件提示条", async () => {
    const view = makeView("![[attachments/a.heic]]\n\n");
    const img = view.dom.querySelector<HTMLImageElement>(".lp-embed-image img")!;
    img.dispatchEvent(new Event("error"));
    expect(view.dom.querySelector(".lp-embed-image img")).toBeNull();
    expect(view.dom.querySelector(".lp-attachment-chip")?.textContent).toContain("a.heic");
    view.destroy();
  });

  it("外链 http(s) 图片直接内联渲染", () => {
    const view = makeView("![x](https://example.com/a.png)\n\n");
    expect(countImages(view)).toBe(1);
    view.destroy();
  });

  it("非 http 协议外链不处理", () => {
    const view = makeView("![x](ftp://example.com/a.png)\n\n");
    expect(countImages(view)).toBe(0);
    view.destroy();
  });
});

describe("livePreview 列表/分隔线/链接", () => {
  it("无序列表标记渲染为 •", () => {
    const view = makeView("- item a\n- item b\n\n");
    expect(view.dom.querySelectorAll(".lp-bullet").length).toBe(2);
    view.destroy();
  });

  it("有序列表保留数字，不出现 •", () => {
    const view = makeView("1. first\n2. second\n\n");
    expect(view.dom.querySelectorAll(".lp-bullet").length).toBe(0);
    view.destroy();
  });

  it("光标行回显源码（不渲染 •）", () => {
    // 光标落在首行（selection 默认 anchor=0 时 makeView 无法做到，这里直接构造）
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc: "- item a\n\n",
        selection: { anchor: 1 },
        extensions: [markdown({ extensions: [GFM] }),
          ...nfExtensions({ live: true, lineNumbers: false, getFiles: () => [] })],
      }),
    });
    expect(view.dom.querySelectorAll(".lp-bullet").length).toBe(0);
    view.destroy();
  });

  it("--- 渲染为横线", () => {
    const view = makeView("above\n\n---\n\n");
    expect(view.dom.querySelectorAll(".lp-hr").length).toBe(1);
    view.destroy();
  });

  it("行内链接隐藏标记与 URL，保留文字", () => {
    const view = makeView("see [示例](https://example.com) now\n\n");
    const link = view.dom.querySelector(".lp-link");
    expect(link?.textContent).toBe("示例");
    view.destroy();
  });
});

describe("shouldReveal（行内标记展开粒度）", () => {
  it("光标落在节点区间内 → 展开", () => {
    expect(shouldReveal(0, 5, [{ from: 2, to: 2 }])).toBe(true);
  });
  it("光标落在标记区间端点（两端）→ 展开", () => {
    expect(shouldReveal(0, 5, [{ from: 0, to: 0 }])).toBe(true);
    expect(shouldReveal(0, 5, [{ from: 5, to: 5 }])).toBe(true);
  });
  it("光标在节点区间外 → 不展开", () => {
    expect(shouldReveal(0, 5, [{ from: 6, to: 6 }])).toBe(false);
    expect(shouldReveal(8, 13, [{ from: 2, to: 2 }])).toBe(false);
  });
  it("选区与节点有交集 → 展开；无交集 → 不展开", () => {
    expect(shouldReveal(0, 5, [{ from: 3, to: 9 }])).toBe(true);
    expect(shouldReveal(0, 5, [{ from: 5, to: 9 }])).toBe(true);
    expect(shouldReveal(0, 5, [{ from: 6, to: 9 }])).toBe(false);
  });
  it("多光标：任一个触及即展开", () => {
    expect(shouldReveal(0, 5, [{ from: 20, to: 20 }, { from: 4, to: 4 }])).toBe(true);
  });
});

describe("live 行内标记：只展开被触及的那一个", () => {
  it("光标在第一个加粗内 → 只有第二个加粗保持渲染", () => {
    const doc = "**a** 和 **b**\n";
    const view = makeViewAt(doc, 2);   // 光标在 "a" 上
    expect(view.dom.querySelectorAll(".lp-bold").length).toBe(1);
    expect(view.dom.querySelector(".lp-bold")?.textContent).toBe("b");
    view.destroy();
  });

  it("光标在行尾 → 同一行的两个加粗都渲染", () => {
    const view = makeViewAt("**a** 和 **b**\n", 14);
    const bolds = Array.from(view.dom.querySelectorAll(".lp-bold")).map(e => e.textContent);
    expect(bolds).toEqual(["a", "b"]);
    view.destroy();
  });

  it("光标恰好落在标记端点 → 该节点源码回显", () => {
    const view = makeViewAt("**a** 和 **b**\n", 5);   // 第一个 `**a**` 的结束位置
    expect(view.dom.querySelectorAll(".lp-bold").length).toBe(1);
    expect(view.dom.querySelector(".lp-bold")?.textContent).toBe("b");
    view.destroy();
  });

  it("行内代码：光标触及第一个 → 只渲染第二个", () => {
    const view = makeViewAt("`a` 与 `b`\n", 1);
    expect(view.dom.querySelectorAll(".lp-inline-code").length).toBe(1);
    view.destroy();
  });

  it("wikilink：光标触及第一个 → 只渲染第二个", () => {
    const view = makeViewAt("[[a]] 与 [[b]]\n", 2);
    expect(view.dom.querySelectorAll(".lp-wikilink").length).toBe(1);
    view.destroy();
  });

  it("wikilink：光标不在任一个上 → 两个都渲染", () => {
    const view = makeViewAt("[[a]] 与 [[b]]\n", 14);
    expect(view.dom.querySelectorAll(".lp-wikilink").length).toBe(2);
    view.destroy();
  });

  it("标题：光标停在行首（打开文档时）也隐藏 `#` 标记", () => {
    const view = makeViewAt("# 标题\n\n正文\n", 0);
    expect(view.dom.textContent).toContain("标题");
    expect(view.dom.textContent).not.toContain("#");
    view.destroy();
  });

  it("标题：光标落在 `#` 标记内 → 回显源码以便修改级别", () => {
    const view = makeViewAt("# 标题\n\n正文\n", 1);
    expect(view.dom.textContent).toContain("#");
    view.destroy();
  });
});

describe("live 代码块：围栏行隐藏", () => {
  const doc = "```ts\nconst a = 1;\nconsole.log(a);\n```\n\n";

  /** replace 装饰：零宽的是行装饰/widget，非零宽且无 widget 的就是 replace */
  const isReplace = (from: number, to: number, deco: Decoration) =>
    from < to && !deco.spec.widget;

  /** 取 live 装饰集合里覆盖 pos 的 replace 装饰范围 */
  const replacedAt = (view: EditorView, pos: number) => {
    const hits: Array<[number, number]> = [];
    const it = buildLiveDecorationsForTest(view).iter();
    while (it.value) {
      if (isReplace(it.from, it.to, it.value) && it.from <= pos && pos <= it.to) hits.push([it.from, it.to]);
      it.next();
    }
    return hits;
  };

  it("光标不在代码块内 → 围栏与语言标记不出现，代码内容保留", () => {
    const view = makeView(doc);
    const text = view.dom.textContent ?? "";
    expect(text).toContain("const a = 1;");
    expect(text).not.toContain("```");
    expect(text).not.toContain("ts\n");
    // 开/闭两条围栏行都被整行 replace（CodeText 行不动）
    expect(replacedAt(view, doc.indexOf("```"))).toContainEqual([0, doc.indexOf("\n")]);
    expect(replacedAt(view, doc.lastIndexOf("```"))).toContainEqual([doc.lastIndexOf("```"), doc.lastIndexOf("```") + 3]);
    view.destroy();
  });

  it("光标进入代码块正文 → 围栏保持隐藏，正文可直接编辑", () => {
    const view = makeView(doc);
    view.dispatch({ selection: { anchor: doc.indexOf("const") } });
    // Typora 同款：点进代码只编辑内容，围栏不跟着露出来
    expect(replacedAt(view, doc.indexOf("```"))).toContainEqual([0, doc.indexOf("\n")]);
    expect(view.dom.textContent).not.toContain("```");
    expect(view.dom.querySelector(".lp-codeline-first")?.getAttribute("data-lang")).toBe("ts");
    view.destroy();
  });

  it("光标落在围栏行上 → 回显围栏以便修改语言/位置", () => {
    const view = makeView(doc);
    view.dispatch({ selection: { anchor: 1 } });
    expect(replacedAt(view, doc.indexOf("```"))).toEqual([]);
    expect(view.dom.textContent).toContain("```ts");
    view.destroy();
  });

  it("空代码块：闭合围栏保留，光标仍可进入", () => {
    const view = makeView("```\n```\n\n");
    const close = "```\n```\n\n".lastIndexOf("```");
    expect(replacedAt(view, close)).toEqual([]);
    view.destroy();
  });

  it("代码块内含空行：不产生零长度 replace（否则整篇装饰失效、代码回显）", () => {
    const src = "```python\ndef f(x):\n\n    return x + 1\n\nprint(f(2))\n```\n\n尾段。\n";
    const view = makeView(src);
    expect(() => buildLiveDecorationsForTest(view)).not.toThrow();
    const blank = view.state.doc.line(3).from;
    expect(replacedAt(view, blank)).toEqual([]);
    // 内容行保持原生可编辑（Typora 式）：空行也带代码底色，不产生零长度 replace
    const lineEls = [...view.contentDOM.querySelectorAll(".cm-line")] as HTMLElement[];
    const blankEl = lineEls.find((el) => view.posAtDOM(el, 0) === blank);
    expect(blankEl?.classList.contains("lp-codeline")).toBe(true);
    expect(blankEl?.textContent).toBe("");
    expect(view.dom.textContent).toContain("    return x + 1");
    view.destroy();
  });
});

describe("==高亮== 行内语法", () => {
  it("光标不在该处：隐藏 == 并着色；光标在内：回显源码", () => {
    const doc = "带 ==重点== 的一段\n\n";
    const mk = (anchor: number) => new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc,
        selection: { anchor },
        extensions: [mdLanguage(), ...nfExtensions({ live: true, lineNumbers: false, getFiles: () => [] })],
      }),
    });
    const plain = mk(doc.length);
    expect(plain.dom.querySelectorAll(".lp-highlight").length).toBe(1);
    expect(plain.dom.textContent).not.toContain("==");
    plain.destroy();
    const editing = mk(doc.indexOf("重点"));
    expect(editing.dom.textContent).toContain("==重点==");
    editing.destroy();
  });
});

describe("live 模式：其余源码标记也不外露", () => {
  const mk = (doc: string, anchor = 0) => new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      selection: { anchor },
      extensions: [mdLanguage(), ...nfExtensions({ live: true, lineNumbers: false, getFiles: () => [] })],
    }),
  });

  it("嵌套引用隐藏全部 `>` 层级并按层缩进", () => {
    const view = mk("> 外\n> > 内\n\n");
    const lines = [...view.contentDOM.querySelectorAll(".cm-line")];
    expect(lines[0].className).toContain("lp-quote-1");
    expect(lines[1].className).toContain("lp-quote-2");
    expect(lines[1].textContent).toBe("内");
    view.destroy();
  });

  it("缩进标题与 setext 标题同样隐藏源码标记", () => {
    const doc = "   ## 缩进标题\n\nSetext 标题\n==========\n\n尾\n";
    const view = mk(doc, doc.length);
    const lines = [...view.contentDOM.querySelectorAll(".cm-line")];
    expect(lines[0].className).toContain("lp-h2");
    expect(lines[0].textContent).not.toContain("##");
    expect(lines[2].className).toContain("lp-h1");
    expect(lines[2].textContent).toBe("Setext 标题");
    expect(lines[3].className).toContain("lp-heading-underline");
    expect(lines[3].textContent).toBe("");
    view.destroy();
  });

  it("callout：`> [!note] 提示` 的标记换成类型徽标", () => {
    const doc = "> [!note] 提示\n> 正文\n\n";
    const view = mk(doc, doc.length);
    expect(view.contentDOM.querySelector(".lp-callout-label")?.textContent).toBe("注意");
    expect(view.contentDOM.textContent).not.toContain("[!note]");
    expect(view.contentDOM.textContent).toContain("提示");
    view.destroy();
  });

  it("callout：光标停在标题文字里时仍显示类型徽标（不整行展开）", () => {
    const doc = "> [!note] 提示\n> 正文\n\n";
    const view = mk(doc, doc.indexOf("提示") + 1);
    expect(view.contentDOM.textContent).not.toContain("[!note]");
    expect(view.contentDOM.querySelector(".lp-callout-label")?.textContent).toBe("注意");
    view.destroy();
  });

  it("行内脚注 `^[…]`：非光标态整段收成上标，光标进入才回显源码", () => {
    const doc = "前文 ^[行内脚注] 后文\n\n";
    const view = mk(doc, 0);
    expect(view.contentDOM.textContent).not.toContain("^");
    expect(view.contentDOM.querySelector(".lp-footnote-ref")?.textContent).toBe("行内脚注");
    view.dispatch({ selection: { anchor: doc.indexOf("行内") + 1 } });
    expect(view.contentDOM.textContent).toContain("^[行内脚注]");
    view.destroy();
  });

  it("脚注引用渲染成上标，定义行隐藏 `[^1]:`", () => {
    const doc = "引用[^1]\n\n[^1]: 注释\n\n";
    const view = mk(doc, doc.length);
    expect(view.contentDOM.querySelector(".lp-footnote-ref")?.textContent).toBe("1");
    expect(view.contentDOM.textContent).not.toContain("[^1]");
    expect(view.contentDOM.textContent).not.toContain("]:");
    view.destroy();
  });

  it("自动链接隐藏尖括号，行内数学隐藏 `$`", () => {
    const doc = "见 <https://e.com> 与 $a^2+b^2=c^2$ 和 $5\n\n";
    const view = mk(doc, doc.length);
    const text = view.contentDOM.textContent ?? "";
    expect(text).toContain("https://e.com");
    expect(text).not.toContain("<https");
    expect(text).not.toContain("$a^2");
    expect(text).toContain("a^2+b^2=c^2");
    expect(text).toContain("$5");
    view.destroy();
  });

  it("HTML 块渲染成真实节点，光标进入时回显源码", () => {
    const doc = "<div class=\"x\">块</div>\n\n尾段\n\n";
    const view = mk(doc, doc.length);
    const body = view.contentDOM.querySelector(".lp-htmlblock-body") as HTMLElement;
    expect(body?.querySelector(".x")?.textContent).toBe("块");
    expect(view.contentDOM.textContent).not.toContain("<div");
    view.dispatch({ selection: { anchor: 1 } });
    expect(view.contentDOM.textContent).toContain("<div");
    view.destroy();
  });

  it("标题：光标在标题文字里保持渲染，只有碰到 `#` 才回显标记", () => {
    const doc = "## 标题\n\n尾\n";
    const view = mk(doc, 3);
    expect(view.contentDOM.textContent).not.toContain("##");
    view.dispatch({ selection: { anchor: 2 } });
    expect(view.contentDOM.textContent).toContain("##");
    view.destroy();
  });

  it("引用：光标在引用文字里隐藏 `>`，碰到 `>` 才回显", () => {
    const doc = "> 引用 **粗**\n\n尾\n";
    const view = mk(doc, 3);
    expect(view.contentDOM.textContent).not.toContain(">");
    expect(view.contentDOM.textContent).toContain("粗");
    view.dispatch({ selection: { anchor: 1 } });
    expect(view.contentDOM.textContent).toContain("> 引用");
    view.destroy();
  });

  it("列表与任务：光标在条目文字里保持圆点/复选框", () => {
    const doc = "- 条目\n- [ ] 待办\n\n尾\n";
    const view = mk(doc, 3);
    expect(view.contentDOM.querySelector(".lp-bullet")).toBeTruthy();
    expect(view.contentDOM.querySelector(".lp-task-checkbox")).toBeTruthy();
    view.destroy();
  });

  it("代码块：光标在正文里围栏保持隐藏，首行带语言标签", () => {
    const doc = "```js\nconst a = 1;\n```\n\n尾\n";
    const view = mk(doc, doc.indexOf("const") + 3);
    expect(view.contentDOM.textContent).not.toContain("```");
    expect(view.contentDOM.querySelector(".lp-codeline-first")?.getAttribute("data-lang")).toBe("js");
    expect(view.contentDOM.querySelector(".hljs-keyword")?.textContent).toBe("const");
    view.destroy();
  });

  it("块级公式：整段渲染成块公式，光标离开时不露 `$$`", () => {
    const doc = "$$\nE = mc^2\n$$\n\n尾\n";
    const view = mk(doc, doc.length);
    expect(view.contentDOM.querySelector(".lp-math-block")?.textContent).toBe("E = mc^2");
    expect(view.contentDOM.textContent).not.toContain("$$");
    view.destroy();
  });

  it("引用式链接：只显示链接文字，定义行整行隐藏", () => {
    const doc = "[参考][ref] 与 [ref]\n\n[ref]: https://e.com\n\n尾\n";
    const view = mk(doc, doc.length);
    expect(view.contentDOM.textContent).toContain("参考");
    expect(view.contentDOM.textContent).not.toContain("https://e.com");
    expect(view.contentDOM.textContent).not.toContain("[ref]");
    view.destroy();
  });

  it("加粗兜底：全角标点收尾的 **…** 也渲染", () => {
    const doc = '- **"Shadow AI"（影子 AI）**成为治理\n\n尾\n';
    const view = mk(doc, doc.length);
    const bold = view.contentDOM.querySelector(".lp-bold");
    expect(bold?.textContent).toBe('"Shadow AI"（影子 AI）');
    expect(view.contentDOM.textContent).not.toContain("**");
    view.destroy();
  });

  it("加粗兜底：行内代码里的 ** 不被吞", () => {
    const doc = "`a**b` 与 **c（d）**\n\n尾\n";
    const view = mk(doc, doc.length);
    expect(view.contentDOM.querySelector(".lp-inline-code")?.textContent).toBe("a**b");
    const bolds = Array.from(view.contentDOM.querySelectorAll(".lp-bold")).map(e => e.textContent);
    expect(bolds).toEqual(["c（d）"]);
    view.destroy();
  });

  it("加粗兜底：光标触及才回显源码", () => {
    const doc = '- **"x"（y）** 后\n\n尾\n';
    const view = mk(doc, 3);
    expect(view.contentDOM.querySelector(".lp-bold")).toBeNull();
    expect(view.contentDOM.textContent).toContain('**"x"（y）**');
    view.destroy();
  });
});
describe("contentPos / hiddenSourcePos（块内空白点击）", () => {
  it("contentPos 返回正文首个非空白字符", () => {
    const doc = "$$\nE = mc^2\n$$\n\n";
    const state = EditorState.create({ doc, extensions: [markdown({ extensions: [GFM] })] });
    const bodyFrom = state.doc.line(1).to + 1;
    const bodyTo = state.doc.line(3).from;
    expect(contentPos(state, bodyFrom, bodyTo)).toBe(bodyFrom);
  });

  it("contentPos 跳过前导空白", () => {
    const doc = "$$\n  E = mc^2\n$$\n";
    const state = EditorState.create({ doc, extensions: [markdown({ extensions: [GFM] })] });
    const bodyFrom = state.doc.line(1).to + 1;
    const bodyTo = state.doc.line(3).from;
    expect(contentPos(state, bodyFrom, bodyTo)).toBe(bodyFrom + 2);
  });

  it("hiddenSourcePos 判定定界符行为隐藏（含边界）", () => {
    const bounds = { from: 2, to: 20, bodyFrom: 9, bodyTo: 18 };
    expect(hiddenSourcePos(2, bounds)).toBe(true);
    expect(hiddenSourcePos(20, bounds)).toBe(true);
    expect(hiddenSourcePos(9, bounds)).toBe(false);
    expect(hiddenSourcePos(18, bounds)).toBe(false);
    expect(hiddenSourcePos(0, bounds)).toBe(false);
    expect(hiddenSourcePos(22, bounds)).toBe(false);
  });

  it("hiddenSourcePos：whole 块任意位置都算隐藏", () => {
    const bounds = { from: 0, to: 10, bodyFrom: 0, bodyTo: 10, whole: true };
    expect(hiddenSourcePos(5, bounds)).toBe(true);
    expect(hiddenSourcePos(0, bounds)).toBe(true);
  });
});

describe("live 表格/公式字段跟随语法树更新", () => {
  const countBlocks = (field: DecorationSet) => {
    let n = 0;
    field.between(0, 1 << 30, () => { n++; });
    return n;
  };

  it("后台解析补完语法树后（只有 Language.setState 事务）表格装饰随之出现", () => {
    const table = "| 指标 | 数据 |\n|------|------|\n| 全球岗位 | 31,000+ |\n";
    const filler = Array.from({ length: 60 }, (_, i) => `## 段落 ${i}\n\n这是第 ${i} 段正文。\n`).join("\n");
    const doc = `${filler}\n${table}\n## 结尾\n\n尾段。\n`;
    const makeView = (d: string) => new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc: d,
        selection: { anchor: 0 },
        extensions: [mdLanguage(), ...nfExtensions({ live: true, lineNumbers: false, getFiles: () => [] })],
      }),
    });
    // 首屏（只有前 200 字符）：表格还没解析出来，字段为空
    const head = makeView(doc.slice(0, 200));
    expect(countBlocks(head.state.field(liveTableField))).toBe(0);
    head.destroy();
    const view = makeView(doc);
    const before = view.state.field(liveTableField);
    expect(countBlocks(before)).toBe(1);
    // 解析 worker 补完时只派发 Language.setState（带上新 LanguageState）：字段必须被重建
    const langStatics = Language as unknown as {
      state: StateField<unknown>;
      setState: StateEffectType<unknown>;
    };
    const lang = view.state.field(langStatics.state);
    view.dispatch({ effects: langStatics.setState.of(lang) });
    const after = view.state.field(liveTableField);
    expect(after).not.toBe(before);
    expect(countBlocks(after)).toBe(1);
    view.destroy();
  });
});
