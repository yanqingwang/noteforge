/**
 * 布局三档：折叠屏合上/展开、手机旋转靠这一处判定，错了整屏布局都会不对。
 */
import { describe, it, expect } from "vitest";
import { tierForWidth } from "./platform";

describe("tierForWidth", () => {
  it("手机与合盖态 → compact（<720）", () => {
    for (const w of [320, 360, 393, 430, 600, 719]) expect(tierForWidth(w)).toBe("compact");
  });

  it("折叠屏展开 → medium（720–1023）", () => {
    // Mate X5 ≈768、X6 ≈820、Pocket 2 展开 ≈390 归手机档
    for (const w of [720, 768, 820, 900, 1023]) expect(tierForWidth(w)).toBe("medium");
  });

  it("三折 / 平板 → expanded（≥1024）", () => {
    for (const w of [1024, 1100, 1280, 1600]) expect(tierForWidth(w)).toBe("expanded");
  });

  it("边界不重叠", () => {
    expect(tierForWidth(719)).toBe("compact");
    expect(tierForWidth(720)).toBe("medium");
    expect(tierForWidth(1023)).toBe("medium");
    expect(tierForWidth(1024)).toBe("expanded");
  });
});
