/**
 * HTML 资源路径解析与重写（从 HtmlViewer 抽出：纯函数，可独立测试）。
 *
 * - 预览：src/href 与 CSS url() 中的相对路径改写为 data URL，
 *   图片/字体走 read_file_data，css/js/html 走 read_file + base64。
 * - 外链、锚点、data: 一律不动；同一资源只加载一次。
 */
import { invoke } from "@tauri-apps/api/core";

const SKIP_URL = /^(?:[a-z][a-z0-9+.-]*:|#)/i; // http(s)/data/asset/app/mailto/锚点等一律不动
const IMAGE_RE = /\.(?:png|jpe?g|gif|svg|webp|ico|bmp|avif|heic|heif|tiff?)$/i;
const FONT_RE = /\.(?:woff2?|ttf|otf|eot)$/i;
const CSS_RE = /\.css$/i;
const JS_RE = /\.m?js$/i;
const HTML_RE = /\.html?$/i;

/**
 * 把 HTML 中的相对 URL 解析为 vault 内相对路径。
 * "/x" 视为 vault 根相对；"../" 正常回退；外链/锚点/data 等返回 null。
 */
export function resolveVaultPath(url: string | undefined, fileDir: string): string | null {
  const u = (url ?? "").trim();
  if (!u || SKIP_URL.test(u)) return null;
  const joined = u.startsWith("/") ? u.slice(1) : fileDir ? `${fileDir}/${u}` : u;
  const out: string[] = [];
  for (const seg of joined.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return out.join("/") || null;
}

/** UTF-8 文本 → data URL（分块避免超大字符串展开栈） */
function textToDataUrl(text: string, mime: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return `data:${mime};base64,${btoa(bin)}`;
}

export function dirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i > 0 ? path.slice(0, i) : "";
}

/** 按扩展名加载资源为 data URL；不认识的类型返回 null（保持原 URL） */
async function loadDataUrl(rel: string): Promise<string | null> {
  const lower = rel.toLowerCase();
  try {
    if (IMAGE_RE.test(lower) || FONT_RE.test(lower)) {
      return await invoke<string>("read_file_data", { path: rel });
    }
    if (CSS_RE.test(lower)) {
      return textToDataUrl(await invoke<string>("read_file", { path: rel }), "text/css;charset=utf-8");
    }
    if (JS_RE.test(lower)) {
      return textToDataUrl(await invoke<string>("read_file", { path: rel }), "text/javascript;charset=utf-8");
    }
    if (HTML_RE.test(lower)) {
      return textToDataUrl(await invoke<string>("read_file", { path: rel }), "text/html;charset=utf-8");
    }
  } catch {
    /* 单个资源读不到时保持原样，不阻塞整页渲染 */
  }
  return null;
}

/**
 * 重写 HTML 中的相对路径引用为 data URL。
 * 覆盖 src/href 属性与 CSS url(...)（内联 style 与 <style> 均在全文中处理）。
 * 外链、锚点、data: 保持不变；同一资源只加载一次。
 */
export async function rewriteHtml(html: string, fileDir: string): Promise<string> {
  const attrRe = /\b(src|href)(\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi;
  const urlRe = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^'")]+))\s*\)/gi;

  const rels = new Set<string>();
  for (const m of html.matchAll(attrRe)) {
    const rel = resolveVaultPath(m[3] ?? m[4], fileDir);
    if (rel) rels.add(rel);
  }
  for (const m of html.matchAll(urlRe)) {
    const rel = resolveVaultPath(m[1] ?? m[2] ?? m[3], fileDir);
    if (rel) rels.add(rel);
  }
  if (rels.size === 0) return html;

  const resolved = new Map<string, string>();
  await Promise.all(
    [...rels].map(async (rel) => {
      const url = await loadDataUrl(rel);
      if (url) resolved.set(rel, url);
    }),
  );

  const out1 = html.replace(attrRe, (full, attr, eq, dq, sq) => {
    const rel = resolveVaultPath(dq ?? sq, fileDir);
    const repl = rel ? resolved.get(rel) : undefined;
    return repl ? `${attr}${eq}"${repl}"` : full;
  });
  return out1.replace(urlRe, (full, dq, sq, bare) => {
    const rel = resolveVaultPath(dq ?? sq ?? bare, fileDir);
    const repl = rel ? resolved.get(rel) : undefined;
    return repl ? `url("${repl}")` : full;
  });
}
