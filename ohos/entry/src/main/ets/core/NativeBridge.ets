import native from "libnf_ohos.so";
import { hilog } from "@kit.PerformanceAnalysisKit";

const TAG = "NativeBridge";

/**
 * Web ↔ Rust 桥。
 *
 * 前端（React + CodeMirror）原样复用桌面版，它调用 `@tauri-apps/api` 的 `invoke`。
 * 我们在 Web 加载前注入 `window.__TAURI_INTERNALS__` shim，把 invoke 路由到
 * 这里 `dispatch()`，再到 Rust `nf-ohos`。
 *
 * 返回类型限制：ArkWeb 的 javaScriptProxy 只允许 string/number/boolean 同步返回，
 * 因此 dispatch 统一返回 JSON 字符串（Rust 侧已是 JSON out）。
 */
export class NativeBridge {
  /** 由 Web 调用：method + JSON 参数 → JSON 字符串结果 */
  dispatch(method: string, argsJson: string): string {
    try {
      return native.dispatch(method, argsJson);
    } catch (e) {
      // NAPI 抛的是普通 Error，转成 JSON 让前端 catch 拿到可读信息
      const msg = e instanceof Error ? e.message : String(e);
      hilog.error(0x0000, TAG, "dispatch %{public}s failed: %{public}s", method, msg);
      return JSON.stringify({ __error: msg });
    }
  }
}
