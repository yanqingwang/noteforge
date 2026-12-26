/**
 * HarmonyOS（ArkWeb）构建：单文件输出。
 *
 * ArkWeb 通过 `resource://rawfile/...` 加载页面时不支持 fetch()、也不支持外部
 * ES module，多文件 bundle 会静默白屏。这里把 JS/CSS 全部内联成一个
 * index.html（inline module script），并用 rawfile 协议直接加载，零解压、秒开。
 *
 * 注意：inlineDynamicImports 会把所有 import() 合并进主 chunk，因此代码里
 * 不能出现 `@vite-ignore` 的动态路径导入（见 highlight.ts）。
 */
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";

export default defineConfig({
  plugins: [react(), viteSingleFile({ removeViteModuleLoader: true })],
  clearScreen: false,
  base: "./",
  define: {
    "import.meta.env.VITE_PLATFORM": JSON.stringify("harmony"),
  },
  build: {
    target: "es2020",
    cssCodeSplit: false,
    assetsInlineLimit: 1024 * 1024 * 16,
    rollupOptions: {
      output: { inlineDynamicImports: true },
    },
  },
});
