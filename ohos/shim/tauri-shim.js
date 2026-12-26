// NoteForge HarmonyOS：把 Tauri IPC 伪装成 `window.__TAURI_INTERNALS__`，
// 让未改动的桌面前端（React + CodeMirror）直接跑在 ArkWeb 上。
//
// 必须在应用 bundle 之前执行：构建时由 build.sh 内联进 index.html，
// 插在第一个 module 脚本之前。注意：本文件里不能出现 "script" 的闭合标签
// 字样，否则内联后会提前结束脚本块。
(function () {
  var pending = {};
  var seq = 0;
  var callbacks = {};
  var callbackSeq = 0;

  // 平台标记：前端用它切换布局 / 默认编辑模式（见 utils/platform.ts）
  window.__nfHarmony = true;

  function callNative(method, argsJson) {
    try {
      // nfNative 由 ArkTS 通过 javaScriptProxy 注入
      if (window.nfNative && typeof window.nfNative.dispatch === "function") {
        return window.nfNative.dispatch(method, argsJson);
      }
    } catch (e) {
      throw new Error((e && e.message) || String(e));
    }
    throw new Error("nfNative 桥未注入（HarmonyOS 宿主未就绪）");
  }

  function invoke(cmd, args) {
    // 文件/目录选择对话框：宿主用固定 vault（HarmonyOS 沙箱），直接返回
    if (cmd === "plugin:dialog|open" || cmd === "plugin:dialog|save") {
      return Promise.resolve(window.__nfDialogOpen ? window.__nfDialogOpen() : null);
    }
    if (cmd === "plugin:event|listen") {
      // 事件系统：接受但不会真正订阅（宿主主动 emit 走 __nfEmit）
      return Promise.resolve(0);
    }
    if (cmd && cmd.indexOf("plugin:") === 0) {
      // 其他插件命令（shell/sync 等）在鸿蒙版不可用，返回 null 让调用方降级
      return Promise.resolve(null);
    }
    // 桌面端同步/市场/宿主扩展命令在鸿蒙沙箱里没有对应实现：
    // 返回与调用方期望类型一致的空值，避免错误日志刷屏和 UI 崩溃。
    if (cmd === "sync_get_config") return Promise.resolve({});
    if (cmd === "marketplace_index" || cmd === "marketplace_stats") return Promise.resolve(null);
    if (cmd === "get_host_info") return Promise.resolve({ os: "harmony", arch: "arm64" });
    var json = args === undefined || args === null ? "{}" : JSON.stringify(args);
    var raw;
    try {
      raw = callNative(cmd, json);
    } catch (e) {
      return Promise.reject(e && e.message ? e.message : String(e));
    }
    if (raw === undefined || raw === null || raw === "") return Promise.resolve(null);
    var val;
    try {
      val = JSON.parse(raw);
    } catch (_e) {
      val = raw;
    }
    // Rust dispatch 出错时返回 {__error}
    if (val && typeof val === "object" && "__error" in val) {
      return Promise.reject(val.__error);
    }
    return Promise.resolve(val);
  }

  function convertFileSrc(p) {
    // 桌面版是 `asset://localhost/<urlencoded>`；ArkWeb 没有自定义协议，
    // 但 fileAccess 打开后能直接加载沙箱里的 file://（vault 就在沙箱里）。
    // encodeURI 不转义 # / ?，文件名带这些字符时 URL 会被截断；
    // 逐段 encodeURIComponent 保留路径分隔符 /，同时把中文、空格、#、? 编成合法 URL。
    var abs = p.replace(/\\/g, "/");
    return "file://" + abs.split("/").map(encodeURIComponent).join("/");
  }

  // Tauri 事件系统的最小实现（SettingsDialog 的 sync-progress 等）
  function transformCallback(cb, once) {
    var id = ++callbackSeq;
    callbacks[id] = { cb: cb, once: !!once };
    return id;
  }
  function unregisterCallback(id) {
    delete callbacks[id];
  }

  window.__TAURI_INTERNALS__ = {
    invoke: invoke,
    convertFileSrc: convertFileSrc,
    transformCallback: transformCallback,
    unregisterCallback: unregisterCallback,
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    plugins: {},
    postMessage: function () {},
  };

  // 暴露一个极简 emit 给宿主主动推送事件
  window.__nfEmit = function (name, payload) {
    for (var id in callbacks) {
      var entry = callbacks[id];
      try {
        entry.cb({ event: name, id: Number(id), payload: payload });
      } catch (_e) {}
      if (entry.once) delete callbacks[id];
    }
  };

  // plugin-dialog 的 open()：返回宿主预置的 vault 路径（没有则返回 null，让 App 走空状态）
  window.__nfDialogOpen = function () {
    try {
      var raw = callNative("get_default_vault", "{}");
      var v = JSON.parse(raw);
      // 注意：这里必须返回裸字符串，`@tauri-apps/plugin-dialog` 的 open() 会把
      // invoke 结果原样交给调用方（不是再 JSON 解一层）。
      if (typeof v === "string" && v) return v;
      if (v && typeof v.path === "string") return v.path;
      return null;
    } catch (_e) {
      return null;
    }
  };
})();
