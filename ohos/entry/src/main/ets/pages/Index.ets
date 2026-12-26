import { webview } from "@kit.ArkWeb";
import { common } from "@kit.AbilityKit";
import { hilog } from "@kit.PerformanceAnalysisKit";
import { NativeBridge } from "../core/NativeBridge";

const TAG = "NoteForge";
/**
 * 前端以「单文件」形态打进 rawfile（JS/CSS/shim 全部内联在 index.html）。
 * ArkWeb 的 resource:// 协议不支持 fetch 与外部 ES module，但对内联 module
 * script 完全支持 —— 单文件既绕开限制，又省掉启动时解压到沙箱的开销。
 */
const WEB_URL = "resource://rawfile/web/index.html";

@Entry
@Component
struct Index {
  controller: webview.WebviewController = new webview.WebviewController();
  // ArkWeb 要求注入对象在生命周期内保持同一引用
  private bridge: NativeBridge = new NativeBridge();
  @State url: string = WEB_URL;

  aboutToAppear(): void {
    const ctx = getContext(this) as common.UIAbilityContext;
    // 把应用沙箱 filesDir 交给 Rust，自动建 vault 目录
    try {
      this.bridge.dispatch("setBaseDir", JSON.stringify(ctx.filesDir));
    } catch (e) {
      hilog.error(0x0000, TAG, "setBaseDir failed %{public}s", String(e));
    }
    hilog.info(0x0000, TAG, "web url = %{public}s", this.url);
  }

  build() {
    Column() {
      if (this.url !== "") {
        Web({ src: this.url, controller: this.controller })
          .javaScriptAccess(true)
          .domStorageAccess(true)
          .fileAccess(true)
          .imageAccess(true)
          .onlineImageAccess(true)
          .mixedMode(MixedMode.All)
          .overviewModeAccess(false)
          .darkMode(WebDarkMode.Auto)
          .verticalScrollBarAccess(false)
          .horizontalScrollBarAccess(false)
          .javaScriptProxy({
            object: this.bridge,
            name: "nfNative",
            methodList: ["dispatch"],
            controller: this.controller,
          })
          .onPageEnd(() => {
            hilog.info(0x0000, TAG, "page loaded");
          })
          .onConsole((event) => {
            hilog.info(0x0000, TAG, "[web] %{public}s", event.message.getMessage());
            return false;
          })
          .width("100%")
          .height("100%")
          .backgroundColor("#FFFFFF")
          // Web 自身铺满全屏（沉浸式），由前端 CSS 用 env(safe-area-inset-*)
          // 给工具栏/状态栏做避让 —— 桌面端同一套变量，零分支。
          .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
      }
    }
    .width("100%")
    .height("100%")
  }
}
