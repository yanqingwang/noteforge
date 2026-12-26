/**
 * 浏览器里的 UI 预览壳（只用于核对布局，不参与应用打包）。
 *
 * 用手机视口打开 `harness/ui-preview.html?w=393&touch=1`，配 mockIPC 渲染真实
 * App 组件 —— 与 ArkWeb 跑的是同一套 Web 代码，方便在没有真机时检查手机布局。
 */
import React from "react";
import ReactDOM from "react-dom/client";
import "../src/styles/tokens.css";
import "../src/styles/global.css";
import "../src/styles/platform.css";

const q = new URLSearchParams(location.search);
const touch = q.get("touch") !== "0";
const compact = q.get("compact") !== "0";
const harmony = q.get("harmony") !== "0";
const w = parseInt(q.get("w") || "393", 10);
const tierParam = q.get("tier");
if (q.get("w")) document.documentElement.style.width = `${w}px`;
if (touch) document.documentElement.setAttribute("data-nf-touch", "1");
if (compact) document.documentElement.setAttribute("data-nf-compact", "1");
if (harmony) document.documentElement.setAttribute("data-nf-harmony", "1");
if (tierParam) document.documentElement.setAttribute("data-nf-tier", tierParam);
if (!tierParam || tierParam === "compact") document.documentElement.setAttribute("data-nf-compact", "1");


const mark = (m: string) => {
  const el = document.getElementById("probe")!;
  el.textContent = m;
  (window as any).__probe = m;
};

mark("importing App…");
if (q.get("shell")) {
  // 只渲染外壳（不碰 CodeMirror / IPC）：用于核对顶部栏与抽屉的布局。
  const { default: Shell } = await import("./shell");
  mark("shell imported; rendering…");
  ReactDOM.createRoot(document.getElementById("root")!).render(<Shell />);
  mark("rendered shell");
} else {
  // App 在模块顶层读 IS_COMPACT（按 innerWidth 判定），所以先设好视口宽度再加载。
  const { default: App } = await import("../src/App");
  mark("App imported; rendering…");
  ReactDOM.createRoot(document.getElementById("root")!).render(<App />);
  mark("rendered");
  setTimeout(() => mark("after 300ms"), 300);
}
