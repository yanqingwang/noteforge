import { describe, it, expect } from "vitest";
import { ensureNoteFileName, isValidEntryName, remapVaultPath } from "./vaultPath";

describe("vaultPath", () => {
  it("接受中文文件名与文件夹名", () => {
    for (const name of ["读书笔记", "《三体》读后感.md", "项目 A/".slice(0, -1), "会议记录 2026"]) {
      expect(isValidEntryName(name)).toBe(true);
    }
  });

  it("拒绝空名称、路径分隔符和点目录", () => {
    for (const name of ["", "   ", ".", "..", "目录/笔记", "目录\\笔记", "空\0名"]) {
      expect(isValidEntryName(name)).toBe(false);
    }
  });

  it("纯中文标题自动补 .md，已有扩展名保持不变", () => {
    expect(ensureNoteFileName("我的计划")).toBe("我的计划.md");
    expect(ensureNoteFileName("版本 1.2")).toBe("版本 1.2.md");
    expect(ensureNoteFileName("首页.md")).toBe("首页.md");
    expect(ensureNoteFileName("报告.html")).toBe("报告.html");
    expect(ensureNoteFileName("象限图", ["mdx"])).toBe("象限图.md");
    expect(ensureNoteFileName("象限图.mdx", ["mdx"])).toBe("象限图.mdx");
  });

  it("目录改名会映射其后代，文件改名只映射自身", () => {
    expect(remapVaultPath("读书/三体.md", "读书", "阅读", true)).toBe("阅读/三体.md");
    expect(remapVaultPath("读书笔记/三体.md", "读书", "阅读", true)).toBe("读书笔记/三体.md");
    expect(remapVaultPath("读书/三体.md", "读书/三体.md", "阅读/三体.md", false)).toBe("阅读/三体.md");
  });
});
