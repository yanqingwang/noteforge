/**
 * Vault 内路径的小工具：新建/重命名校验、笔记扩展名补全、目录改名后的路径映射。
 * 所有比较都按 "/" 分段的 vault 相对路径进行；中文与其它 Unicode 字符原样保留。
 */

/** 单段名称是否合法：非空、不含路径分隔符、不是 . 或 .. */
export function isValidEntryName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length > 0
    && !trimmed.includes("/")
    && !trimmed.includes("\\")
    && !trimmed.includes("\0")
    && trimmed !== "."
    && trimmed !== "..";
}

const NOTE_EXT_RE = /\.(?:md|markdown|html?)$/i;

/**
 * 新建笔记时仅在用户没写可渲染扩展名的情况下补 .md。
 * 例："我的计划" → "我的计划.md"；"v1.2" → "v1.2.md"；"首页.md" 保持不变。
 * extraExts 来自插件（如 mdx），这些扩展名也视为用户有意指定。
 */
export function ensureNoteFileName(name: string, extraExts: readonly string[] = []): string {
  const trimmed = name.trim();
  if (NOTE_EXT_RE.test(trimmed)) return trimmed;
  const ext = /\.([a-z][a-z0-9]{0,15})$/i.exec(trimmed)?.[1]?.toLowerCase();
  if (ext && extraExts.some((e) => e.replace(/^\./, "").toLowerCase() === ext)) return trimmed;
  return `${trimmed}.md`;
}

/** 文件/目录改名或移动后，把受影响的旧路径映射到新路径。 */
export function remapVaultPath(path: string, from: string, to: string, isDir: boolean): string {
  if (path === from) return to;
  if (isDir && path.startsWith(`${from}/`)) return `${to}${path.slice(from.length)}`;
  return path;
}
