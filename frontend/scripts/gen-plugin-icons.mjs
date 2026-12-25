import fs from "node:fs";
import path from "node:path";

import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const dir = process.argv[2] ?? path.join(here, "../node_modules/lucide-react/dist/esm/icons");
const out = process.argv[3] ?? path.join(here, "../src/plugins/obsidian/bundled-icons.ts");
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".mjs"));
const defs = new Map(); // name -> node JSON
const re = /const __iconData = (\{[\s\S]*?\n\});/;
for (const f of files) {
  const src = fs.readFileSync(path.join(dir, f), "utf8");
  const m = src.match(re);
  if (!m) continue;
  const data = Function(`return (${m[1]});`)();
  if (data && Array.isArray(data.node)) defs.set(data.name, data.node);
}
// 别名：内容为 `export { default } from './x.mjs'` 的文件
const alias = new Map();
for (const f of files) {
  const src = fs.readFileSync(path.join(dir, f), "utf8");
  const m = src.match(/export \{ default \} from '\.\/(.+?)\.mjs'/);
  if (m) alias.set(f.replace(/\.mjs$/, ""), m[1]);
}
const resolve = (id) => defs.get(id) ?? (alias.has(id) ? defs.get(alias.get(id)) : undefined);
// 用法：node scripts/gen-plugin-icons.mjs            → 全量（去掉 -rtl 变体）
//      node scripts/gen-plugin-icons.mjs ids.txt    → 额外并入清单里的 id（插件自定义图标）
// 全量是默认值：社区插件很多直接写 lucide 的 id（addRibbonIcon("map") 这类），
// 漏掉就退化成首字母方块，这正是「卸载插件后工具栏显示不对」的成因。
const all = [...new Set([...files.map((f) => f.replace(/\.mjs$/, "")), ...defs.keys()])]
  .filter((id) => !id.endsWith("-rtl"))
  .sort();
const known = new Set(all);
const wanted = new Set(all);
const extraFiles = process.argv.slice(2).filter((p) => !p.startsWith("--"));
for (const p of extraFiles) {
  for (const line of fs.readFileSync(p, "utf8").split("\n")) {
    const id = line.trim();
    if (id && !id.startsWith("#") && known.has(id)) wanted.add(id);
  }
}
const ids = [...wanted].sort();
const entries = [];
for (const id of ids) {
  const node = resolve(id);
  if (!node) continue;
  // 只删顶层 attrs 里的 key 字段：属性值可能以 d 结尾（路径 "M12 8V4H8" 的键是 "d"），
  // 用简单的字符串替换会把 `"d":"…"` 里的 d 当成 key 的开头。
  const strip = (children) =>
    children.map(([tag, attrs, kids]) => {
      const { key: _key, ...rest } = attrs ?? {};
      return kids ? [tag, rest, strip(kids)] : [tag, rest];
    });
  const compact = JSON.stringify(strip(node));
  entries.push(`"${id}": ${compact}`);
}
const body = `/**
 * 内置插件图标表：从宿主依赖的 lucide-react 图标数据生成（ISC License，见 node_modules/lucide-react/LICENSE）。
 * 社区插件调用 addRibbonIcon("map") 时只写 id、不调 addIcon，宿主必须自带这张表，
 * 否则 setIcon 只能退化成首字母方块。新增图标：升级 lucide-react 后重跑 frontend/scripts/gen-plugin-icons.mjs。
 *
 * 节点格式与 lucide 一致：[tag, attrs, children?]，key 已去掉（只用于 React diff）。
 */
type IconNode = [string, Record<string, string | number>, IconNode[]?];

export const BUNDLED_ICONS: Record<string, IconNode[]> = {
${entries.join(",\n")}
};
`;
fs.writeFileSync(out, body);
console.log("icons:", entries.length, "bytes:", body.length);
