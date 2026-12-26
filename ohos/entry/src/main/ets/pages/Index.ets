import { webview } from "@kit.ArkWeb";
import { common } from "@kit.AbilityKit";
import { hilog } from "@kit.PerformanceAnalysisKit";
import { window } from "@kit.ArkUI";
import { display } from "@kit.ArkUI";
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
  // onAreaChange 在拖拽/旋转时高频触发，上一次还没量完就跳过这一帧
  private safeAreaBusy: boolean = false;

  /**
   * 把真实安全区高度注入 Web 的 CSS 变量 —— ArkWeb 的 env(safe-area-inset-*)
   * 在鸿蒙上返回 0，硬编码 50px 在折叠屏 / 横屏 / 三折外屏上都不对。这里读
   * 系统避让区，折叠或旋转后 onAreaChange 会重新推一次。
   * 当前 SDK 没有 getLastWindowSync，只能用 Promise 版；ArkTS 严格模式也不允许
   * catch 到 any，所以失败时直接给前端回落到 CSS 里的兜底值。
   */
  private pushSafeArea(): void {
    if (this.safeAreaBusy) return;
    this.safeAreaBusy = true;
    window.getLastWindow(getContext(this)).then((win: window.Window) => {
      const top = win.getWindowAvoidArea(window.AvoidAreaType.TYPE_SYSTEM);
      const bottom = win.getWindowAvoidArea(window.AvoidAreaType.TYPE_NAVIGATION_INDICATOR);
      const cut = win.getWindowAvoidArea(window.AvoidAreaType.TYPE_CUTOUT);
      // WindowProperties 没有屏幕密度；避让区是 px，CSS 要 vp，从 display 取换算比
      const density = display.getDefaultDisplaySync().densityPixels;
      const px2vp = (px: number): number => density > 0 ? Math.round(px / density) : px;
      const t = Math.max(px2vp(top.topRect.height), px2vp(cut.topRect.height));
      const b = px2vp(bottom.bottomRect.height);
      this.controller.runJavaScript(
        `document.documentElement.style.setProperty('--nf-safe-t','${t}px');` +
        `document.documentElement.style.setProperty('--nf-safe-b','${b}px');`
      ).then(() => {
        this.safeAreaBusy = false;
      }).catch(() => {
        this.safeAreaBusy = false;
      });
    }).catch(() => {
      this.safeAreaBusy = false;
      hilog.warn(0x0000, TAG, "pushSafeArea: getLastWindow failed, using CSS fallback");
    });
  }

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
            this.pushSafeArea();
          })
          .onAreaChange(() => { this.pushSafeArea(); })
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
