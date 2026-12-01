import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    setupFiles: ["./vitest.setup.ts"],
    // jsdom 重的插件集成测试在并行/负载下会超过 vitest 默认 5s；
    // 实测单独跑 2.4s 即通过，放宽到 15s 避免环境抖动造成假失败。
    testTimeout: 15000,
    // CM6 live 模式的组件测试依赖 DOM 测量，多文件并行时会出现
    // 「单独全绿、全量 5 例失败」的竞态；串行跑文件保证结果确定。
    fileParallelism: false,
  },
});
