/**
 * 应用内对话框，替代原生 window.prompt / window.confirm。
 *
 * 原因：HarmonyOS 的 ArkWeb **不支持** window.prompt（直接返回 null，不弹窗），
 * 导致「新建笔记 / 新建文件夹 / 删除确认」等操作在手机上静默失败。
 * （重命名不走这里：文件树内原地编辑，见 components/FileTree.tsx）
 * 这里用纯 DOM 自绘一个轻量弹层，Promise 化，调用方式与原生一致：
 *
 *   const name = await uiPrompt({ title: "新建笔记", value: "新笔记.md" });
 *   if (!name) return;
 *   if (!(await uiConfirm({ title: "删除", message: "不可恢复" }))) return;
 *
 * 不依赖 React 树，任何模块（组件、回调、插件运行时）都能直接用。
 */

export interface PromptOptions {
  title: string;
  message?: string;
  value?: string;
  placeholder?: string;
  confirmText?: string;
  cancelText?: string;
  /** 多行输入（textarea） */
  multiline?: boolean;
}

export interface ConfirmOptions {
  title: string;
  message?: string;
  confirmText?: string;
  cancelText?: string;
  /** 危险操作（红色确认按钮） */
  danger?: boolean;
}

let activeOverlay: HTMLElement | null = null;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** 通用弹层骨架：遮罩 + 卡片 + 按钮行。返回 { overlay, card, body, ok, cancel, close } */
function buildShell(
  title: string,
  confirmText: string,
  cancelText: string,
  danger: boolean,
) {
  const overlay = el("div", "nf-dlg-overlay");
  const card = el("div", "nf-dlg");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");

  const head = el("div", "nf-dlg-title", title);
  const body = el("div", "nf-dlg-body");
  const foot = el("div", "nf-dlg-foot");

  const cancel = el("button", "nf-dlg-btn", cancelText);
  cancel.type = "button";
  const ok = el("button", "nf-dlg-btn nf-dlg-primary" + (danger ? " nf-dlg-danger" : ""), confirmText);
  ok.type = "button";
  foot.append(cancel, ok);
  card.append(head, body, foot);
  overlay.append(card);
  document.body.append(overlay);

  const close = () => {
    overlay.remove();
    if (activeOverlay === overlay) activeOverlay = null;
  };
  activeOverlay = overlay;
  return { overlay, card, body, ok, cancel, close };
}

/** 输入框弹窗：确定返回输入值（已 trim），取消返回 null。 */
export function uiPrompt(opts: PromptOptions): Promise<string | null> {
  return new Promise((resolve) => {
    const { body, ok, cancel, close, overlay } = buildShell(
      opts.title,
      opts.confirmText ?? "确定",
      opts.cancelText ?? "取消",
      false,
    );
    if (opts.message) body.append(el("div", "nf-dlg-msg", opts.message));

    const input = opts.multiline
      ? el("textarea", "nf-dlg-input")
      : el("input", "nf-dlg-input");
    if (input instanceof HTMLInputElement) input.type = "text";
    if (opts.placeholder) input.placeholder = opts.placeholder;
    input.value = opts.value ?? "";
    if (input instanceof HTMLTextAreaElement) input.rows = 4;
    body.append(input);

    let done = false;
    const finish = (v: string | null) => {
      if (done) return;
      done = true;
      close();
      resolve(v);
    };

    ok.onclick = () => finish(input.value.trim() ? input.value : null);
    cancel.onclick = () => finish(null);
    overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) finish(null); });
    // 中文输入法候选确认时也会发 Enter；除了 isComposing，ArkWeb/旧 WebView
    // 可能只留下 keyCode=229，二者都要挡住，否则会把拼音或半成品当文件名提交。
    let composing = false;
    input.addEventListener("compositionstart", () => { composing = true; });
    input.addEventListener("compositionend", () => { composing = false; });
    input.addEventListener("keydown", (ev) => {
      const e = ev as KeyboardEvent;
      if (e.key === "Enter" && !(input instanceof HTMLTextAreaElement)
        && !e.isComposing && !composing && e.keyCode !== 229) {
        e.preventDefault();
        ok.click();
      } else if (e.key === "Escape") {
        e.preventDefault();
        finish(null);
      }
    });

    // 等一帧再聚焦：确保元素已布局，移动端软键盘才会弹出
    requestAnimationFrame(() => {
      input.focus();
      input.select?.();
    });
  });
}

/** 确认弹窗：确定返回 true，取消返回 false。 */
export function uiConfirm(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const { body, ok, cancel, close, overlay } = buildShell(
      opts.title,
      opts.confirmText ?? "确定",
      opts.cancelText ?? "取消",
      !!opts.danger,
    );
    if (opts.message) body.append(el("div", "nf-dlg-msg", opts.message));

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); finish(false); }
      else if (e.key === "Enter") { e.preventDefault(); ok.click(); }
    };
    let done = false;
    const finish = (v: boolean) => {
      if (done) return;
      done = true;
      document.removeEventListener("keydown", onKey, true);
      close();
      resolve(v);
    };
    ok.onclick = () => finish(true);
    cancel.onclick = () => finish(false);
    overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) finish(false); });
    document.addEventListener("keydown", onKey, true);
    requestAnimationFrame(() => ok.focus());
  });
}
