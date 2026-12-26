import { describe, it, expect, vi } from "vitest";
import { Events } from "./events";

describe("Events 异步回调兜底", () => {
  it("async 回调抛出的 rejection 会被捕获，不影响同一事件的其它监听器", async () => {
    const events = new Events();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const sync = vi.fn();
    events.on("active-leaf-change", async () => { throw new Error("overrideObsidianFontSize"); });
    events.on("active-leaf-change", sync);
    expect(() => events.trigger("active-leaf-change", null)).not.toThrow();
    expect(sync).toHaveBeenCalledTimes(1);
    await new Promise((r) => setTimeout(r, 0));
    expect(errorSpy).toHaveBeenCalled();
    expect(String(errorSpy.mock.calls[0][1])).toContain("overrideObsidianFontSize");
    errorSpy.mockRestore();
  });
});
