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

/**
 * 布局三档 —— 按**展开后的逻辑宽度**判定，折叠屏必须能随折叠/展开/旋转实时切换，
 * 所以这里只提供「按宽度算」的纯函数；组件用 useLayoutTier() 订阅变化。
 *
 *  · compact  <720vp  ：手机、Pocket 2 外屏、X6/X5 合盖态 → 单栏 + 文件抽屉
 *  · medium   720–1023：Mate X6(≈820) / X5(≈768) 展开 → 两栏（列表常驻 + 正文）
 *  · expanded ≥1024   ：Mate XT 三折、MatePad Pro(≈1100) → 三栏（细图标栏 + 列表 + 正文）
 */
export type LayoutTier = "compact" | "medium" | "expanded";

export const COMPACT_MAX = 720;   // [0, 720)
export const EXPANDED_MIN = 1024; // [1024, ∞)

export function tierForWidth(w: number): LayoutTier {
  if (w < COMPACT_MAX) return "compact";
  if (w < EXPANDED_MIN) return "medium";
  return "expanded";
}

/** 启动时的档位（模块级常量，组件首帧用；之后用 hook 跟随变化） */
export const INITIAL_TIER: LayoutTier =
  typeof window !== "undefined" ? tierForWidth(window.innerWidth) : "expanded";

/** @deprecated 用 useLayoutTier() —— 常量在折叠/旋转后不会更新 */
export const IS_COMPACT: boolean = INITIAL_TIER === "compact";

/** 中等屏（平板 / 分屏）：侧栏可并列，但不放右侧 dock */
export const IS_MEDIUM: boolean =
  typeof window !== "undefined" && window.innerWidth < 1100;

/** 初始编辑器模式：触屏上没有键盘，分栏在手机上没法用 → 直接即输即显 */
export function defaultViewMode(saved: string | null): "source" | "preview" | "split" | "live" {
  if (saved === "source" || saved === "preview" || saved === "split" || saved === "live") return saved;
  return IS_COMPACT ? "live" : "split";
}
