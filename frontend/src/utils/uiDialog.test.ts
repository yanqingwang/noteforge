/**
 * 应用内对话框（utils/uiDialog.ts）。
 * 背景：ArkWeb 不支持 window.prompt，必须自绘弹层，这里覆盖确定/取消/回车/Esc。
 */
import { describe, it, expect, afterEach } from "vitest";
import { uiPrompt, uiConfirm } from "./uiDialog";

const flush = () => new Promise<void>((r) => setTimeout(r, 20));

afterEach(() => {
  document.querySelectorAll(".nf-dlg-overlay").forEach((n) => n.remove());
});

describe("uiPrompt", () => {
  it("渲染输入框，点确定返回输入值", async () => {
    const p = uiPrompt({ title: "新建笔记", value: "新笔记.md" });
    await flush();
    const input = document.querySelector<HTMLInputElement>(".nf-dlg-input")!;
    expect(input).toBeTruthy();
    expect(input.value).toBe("新笔记.md");
    expect(document.querySelector(".nf-dlg-title")!.textContent).toBe("新建笔记");

    input.value = "  周报.md  ";
    document.querySelector<HTMLButtonElement>(".nf-dlg-primary")!.click();
    await expect(p).resolves.toBe("  周报.md  ");
    expect(document.querySelector(".nf-dlg-overlay")).toBeNull();
  });

  it("点取消返回 null", async () => {
    const p = uiPrompt({ title: "重命名", value: "a.md" });
    await flush();
    const btns = document.querySelectorAll<HTMLButtonElement>(".nf-dlg-btn");
    btns[0].click();
    await expect(p).resolves.toBeNull();
  });

  it("回车确认，Esc 取消", async () => {
    const p1 = uiPrompt({ title: "t", value: "x" });
    await flush();
    const inp = document.querySelector<HTMLInputElement>(".nf-dlg-input")!;
    inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await expect(p1).resolves.toBe("x");

    const p2 = uiPrompt({ title: "t", value: "y" });
    await flush();
    document.querySelector<HTMLInputElement>(".nf-dlg-input")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await expect(p2).resolves.toBeNull();
  });

  it("中文输入法组合期间的 Enter 不提交，组合结束后才确认", async () => {
    const p = uiPrompt({ title: "新建文件夹", value: "" });
    await flush();
    const inp = document.querySelector<HTMLInputElement>(".nf-dlg-input")!;
    inp.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    inp.value = "shu ru";
    inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flush();
    expect(document.querySelector(".nf-dlg-overlay")).toBeTruthy();

    inp.value = "输入";
    inp.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await expect(p).resolves.toBe("输入");
  });
});

describe("uiConfirm", () => {
  it("确定返回 true，取消返回 false", async () => {
    const p1 = uiConfirm({ title: "删除", message: "不可恢复", danger: true });
    await flush();
    expect(document.querySelector(".nf-dlg-danger")).toBeTruthy();
    expect(document.querySelector(".nf-dlg-msg")!.textContent).toContain("不可恢复");
    document.querySelector<HTMLButtonElement>(".nf-dlg-primary")!.click();
    await expect(p1).resolves.toBe(true);

    const p2 = uiConfirm({ title: "删除" });
    await flush();
    document.querySelectorAll<HTMLButtonElement>(".nf-dlg-btn")[0].click();
    await expect(p2).resolves.toBe(false);
  });
});
