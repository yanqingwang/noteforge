import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles/tokens.css";
import "./styles/global.css";
import "./styles/platform.css";
import { INITIAL_TIER, IS_HARMONY, IS_TOUCH } from "./utils/platform";

// 布局分支只靠 CSS 属性选择器，组件里不需要到处 if —— 桌面不写任何属性。
const root = document.documentElement;
if (IS_TOUCH) root.setAttribute("data-nf-touch", "1");
// 档位属性由 useLayoutTier() 在运行时维护（折叠/旋转会变）；这里先按启动宽度
// 打一次，避免首帧闪成桌面布局。
root.setAttribute("data-nf-tier", INITIAL_TIER);
if (INITIAL_TIER === "compact") root.setAttribute("data-nf-compact", "1");
if (IS_HARMONY) root.setAttribute("data-nf-harmony", "1");
// 触屏上禁用 HTML5 拖拽（CodeMirror 的块拖动 / 图片拖入）—— 长按会触发
// 系统文本选择菜单，反而挡住正常输入；粘贴插入图片仍然可用。
if (IS_TOUCH) {
  document.addEventListener("dragstart", (e) => {
    const t = e.target as HTMLElement | null;
    if (t?.closest?.(".cm-content, .markdown-body")) e.preventDefault();
  });
  // 编辑聚焦时打标：隐藏窄屏右下角 FAB，避免软键盘弹出时挡住表格/正文
  document.addEventListener("focusin", (e) => {
    if ((e.target as HTMLElement | null)?.closest?.(".cm-editor")) {
      root.setAttribute("data-nf-editing", "1");
    }
  });
  document.addEventListener("focusout", (e) => {
    const next = e.relatedTarget as HTMLElement | null;
    if (!next?.closest?.(".cm-editor")) root.removeAttribute("data-nf-editing");
  });
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
