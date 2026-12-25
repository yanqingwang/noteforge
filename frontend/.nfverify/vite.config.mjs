import { defineConfig } from "vite";
export default defineConfig({
  root: "/Users/ross/Documents/WK/code/noteforge/frontend/.nfverify",
  base: "./",
  resolve: { dedupe: ["@codemirror/state", "@codemirror/view", "@codemirror/language", "@codemirror/commands", "@lezer/common"] },
  build: { outDir: "/Users/ross/Documents/WK/code/noteforge/frontend/.nfverify/dist", emptyOutDir: true },
});
