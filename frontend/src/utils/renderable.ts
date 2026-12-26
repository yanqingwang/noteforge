/**
 * 可渲染文件判定（文件树与快速切换器共用）。
 *
 * 从 FileTree 抽出：两个组件都要用，留在组件文件里会打破 fast refresh
 * （组件文件同时导出函数时，热更新只能整页刷新）。
 */

/**
 * 树中展示的文件类型：Markdown 笔记 + HTML 报告 + **插件接管的扩展名**。
 *
 * extraExts 来自插件的 `registerExtensions(['mdx'], viewType)`（如 quadrant-chart）。
 * 不把它们算进来，.mdx 这类文件在文件树和快速切换器里直接消失 ——
 * 用户根本没法打开它们，功能等于没做。
 */
export function isRenderableFile(path: string, extraExts: readonly string[] = []): boolean {
  if (/\.(?:md|html?)$/i.test(path)) return true;
  if (!extraExts.length) return false;
  const dot = path.lastIndexOf(".");
  if (dot < 0) return false;
  const ext = path.slice(dot + 1).toLowerCase();
  return extraExts.some((e) => String(e).replace(/^\./, "").toLowerCase() === ext);
}

/**
 * 可作为图片内联渲染的扩展名（单一来源）。
 *
 * heic/heif 是 iPhone 默认拍照格式：WKWebView 原生可解码，Chromium 不行。
 * 用户 vault 里大量 `![[IMG_xxx.heic]]`，漏掉它们时嵌入会退化成纯文本。
 */
export const IMAGE_EXTS = [
  "png", "jpg", "jpeg", "gif", "svg", "webp", "bmp", "ico", "avif", "heic", "heif", "tif", "tiff",
] as const;

/** `x.heic` / `x.HEIF` → true（不看 query/hash 之后的片段） */
export function isImagePath(path: string): boolean {
  const clean = path.split(/[?#]/)[0];
  const dot = clean.lastIndexOf(".");
  if (dot < 0) return false;
  const ext = clean.slice(dot + 1).toLowerCase();
  return (IMAGE_EXTS as readonly string[]).includes(ext);
}
