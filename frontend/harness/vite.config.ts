/** 预览壳专用配置：普通 SPA 打包，输出到 harness-dist（不参与应用构建）。 */
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

export default defineConfig({
  plugins: [react()],
  base: "./",
  logLevel: "warn",
  build: {
    outDir: "harness-dist",
    emptyOutDir: true,
    rollupOptions: { input: resolve(__dirname, "ui-preview.html") },
  },
});
