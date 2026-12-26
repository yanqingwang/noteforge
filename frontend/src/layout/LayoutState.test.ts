import { describe, it, expect } from "vitest";
import { createInitialState, createTabGroup, layoutReducer } from "./LayoutState";

describe("layoutReducer RENAME_PATH", () => {
  it("文件夹改名会更新所有标签及其后代路径", () => {
    const state = {
      ...createInitialState(),
      main: createTabGroup([
        { id: "t1", pinned: false, view: { kind: "markdown" as const, path: "读书/《三体》.md" } },
        { id: "t2", pinned: false, view: { kind: "markdown" as const, path: "读书笔记/其他.md" } },
      ]),
    };
    const next = layoutReducer(state, {
      type: "RENAME_PATH", from: "读书", to: "阅读", isDir: true,
    });
    const group = next.main as ReturnType<typeof createTabGroup>;
    expect(group.tabs.map((t) => t.view.path)).toEqual(["阅读/《三体》.md", "读书笔记/其他.md"]);
  });

  it("单文件改名不会误改其它目录中的同名文件", () => {
    const state = {
      ...createInitialState(),
      main: createTabGroup([
        { id: "t1", pinned: false, view: { kind: "markdown" as const, path: "首页.md" } },
        { id: "t2", pinned: false, view: { kind: "markdown" as const, path: "归档/首页.md" } },
      ]),
    };
    const next = layoutReducer(state, {
      type: "RENAME_PATH", from: "首页.md", to: "开始.md", isDir: false,
    });
    const group = next.main as ReturnType<typeof createTabGroup>;
    expect(group.tabs.map((t) => t.view.path)).toEqual(["开始.md", "归档/首页.md"]);
  });
});
