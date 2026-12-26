/**
 * 运行环境探测 + 小屏断点。桌面（Tauri）行为完全不变，只在 HarmonyOS / 窄屏
 * 上切换布局策略 —— 两边共用同一套组件，差异集中在这里和 CSS 媒体查询。
 */

/** HarmonyOS（ArkWeb）宿主：由 shim 在启动时打标 */
export const IS_HARMONY: boolean =
  typeof window !== "undefined" &&
  ((window as any).__nfHarmony === true ||
    (typeof navigator !== "undefined" && /HarmonyOS|OpenHarmony/i.test(navigator.userAgent)));

/** 触控优先（手机 / 平板）：点击目标 ≥ 44vp，hover 态不依赖 */
export const IS_TOUCH: boolean =
  IS_HARMONY ||
  (typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true);

/** 小屏（手机竖屏 / 小折叠） */
export const IS_COMPACT: boolean =
  typeof window !== "undefined" &&
  (IS_HARMONY
    ? window.innerWidth < 720
    : window.matchMedia?.("(max-width: 719px)").matches === true);

/** 中等屏（平板 / 分屏）：侧栏可并列，但不放右侧 dock */
export const IS_MEDIUM: boolean =
  typeof window !== "undefined" && window.innerWidth < 1100;

/** 初始编辑器模式：触屏上没有键盘，分栏在手机上没法用 → 直接即输即显 */
export function defaultViewMode(saved: string | null): "source" | "preview" | "split" | "live" {
  if (saved === "source" || saved === "preview" || saved === "split" || saved === "live") return saved;
  return IS_COMPACT ? "live" : "split";
}
