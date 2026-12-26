/**
 * 跟随视口宽度实时切换布局档位 —— 折叠屏合上/展开、手机旋转、分屏拖动都会改
 * innerWidth，必须在变化时重渲染，否则展开后仍停在旧布局（此前的 bug）。
 *
 * 同时把档位写到 <html data-nf-tier>，CSS 分支与 React 分支共用同一判定，
 * 不会出现「JS 认为是两栏、CSS 按手机画」的错位。
 */
import { useEffect, useState } from "react";
import { tierForWidth, INITIAL_TIER, type LayoutTier } from "../utils/platform";

function currentTier(): LayoutTier {
  return typeof window !== "undefined" ? tierForWidth(window.innerWidth) : "expanded";
}

export function useLayoutTier(): LayoutTier {
  const [tier, setTier] = useState<LayoutTier>(INITIAL_TIER);

  useEffect(() => {
    const apply = () => {
      const next = currentTier();
      setTier(next);
      document.documentElement.setAttribute("data-nf-tier", next);
      // 兼容旧 CSS 分支（data-nf-compact 仍被 platform.css 大量使用）
      if (next === "compact") document.documentElement.setAttribute("data-nf-compact", "1");
      else document.documentElement.removeAttribute("data-nf-compact");
    };
    apply();
    // resize 覆盖旋转 / 分屏拖动；ResizeObserver 兜底某些不触发 window.resize 的
    // 折叠场景（ArkWeb 折叠后可能只改视口尺寸而不派发 resize）。
    window.addEventListener("resize", apply);
    window.addEventListener("orientationchange", apply);
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(apply);
      ro.observe(document.documentElement);
    }
    return () => {
      window.removeEventListener("resize", apply);
      window.removeEventListener("orientationchange", apply);
      ro?.disconnect();
    };
  }, []);

  return tier;
}
