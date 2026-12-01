/**
 * 布局计算工具：从 App.tsx 抽出，供面板宽度/高度拖拽与状态树查询复用。
 */

/** 面板宽度夹取：非有限值退化为 min。 */
export function clampWidth(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

/** 底部 dock 高度夹取：默认 200，范围 120–480。 */
export function clampHeight(v: number, min = 120, max = 480): number {
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

/** 从工作区状态树中找出当前激活标签页的路径。 */
export function findActivePath(node: unknown): string | null {
  if (!node || typeof node !== "object") return null;
  if ("tabs" in node) {
    const tabs = node.tabs;
    if (Array.isArray(tabs) && tabs.length > 0) {
      const activeIndex = "activeIndex" in node && typeof node.activeIndex === "number" ? node.activeIndex : 0;
      const active = tabs[activeIndex];
      if (active && typeof active === "object" && "view" in active) {
        const view = active.view;
        if (view && typeof view === "object" && "path" in view && typeof view.path === "string") return view.path;
      }
      return null;
    }
  }
  if ("children" in node) {
    const children = node.children;
    if (Array.isArray(children)) return findActivePath(children[0]);
  }
  return null;
}
