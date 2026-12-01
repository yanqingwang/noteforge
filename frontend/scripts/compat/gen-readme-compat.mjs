/**
 * 用 harness 的评测结果重写 README 的「Obsidian 插件兼容性」段落。
 *
 * 用法：node scripts/compat/gen-readme-compat.mjs
 * 依赖：scripts/compat/compat-results.json（由 run.mjs 产出）
 * 写法：README 里用 <!-- compat:begin --> / <!-- compat:end --> 包住生成区间，
 *      脚本只替换这两行之间的内容，区间外的正文原样保留。
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FRONTEND = resolve(HERE, "../..");
const REPO = resolve(FRONTEND, "..");

const BEGIN = "<!-- compat:begin -->";
const END = "<!-- compat:end -->";

const results = JSON.parse(readFileSync(resolve(HERE, "compat-results.json"), "utf8"));
const rows = results.results ?? [];
const s = results.summary ?? {};

/** 判定 → 展示名与口径 */
const KINDS = [
  ["passed", "✅ 完全可用"],
  ["viewError", "⚠️ 可用但视图出错"],
  ["settingsError", "⚠️ 可用但设置页出错"],
  ["loadOnly", "🟡 仅加载"],
  ["artifactMissing", "📦 产物不可达"],
  ["failed", "❌ 失败"],
];

/** harness 自带的分类字段 → README 的分类标题（按插件数从多到少排） */
const CATEGORY_ORDER = [
  ["数据视图", "📊 数据视图"],
  ["模板自动化", "⚡ 模板与自动化"],
  ["编辑写作", "✏️ 编辑写作"],
  ["导航大纲", "🗺 导航与大纲"],
  ["图谱白板", "📈 图表与白板"],
  ["AI 智能体", "🤖 AI 与智能体"],
  ["样式外观", "🎨 样式与外观"],
  ["媒体附件", "🖼 媒体与附件"],
  ["整理归档", "🗂 整理与归档"],
  ["同步集成", "🔄 同步与集成"],
  ["任务待办", "✅ 任务与待办"],
  ["日历日记", "📅 日历与日记"],
  ["其他", "🧩 其他"],
];

const passed = rows.filter((r) => r.status === "pass");
const byCategory = new Map();
for (const r of passed) {
  const c = r.category || "其他";
  if (!byCategory.has(c)) byCategory.set(c, []);
  byCategory.get(c).push(r.name);
}

const table = [
  "| 判定 | 数量 |",
  "| --- | ---: |",
  ...KINDS.filter(([k]) => s[k] !== undefined).map(([k, label]) => `| ${label} | ${s[k]} |`),
  `| **合计** | **${results.total ?? rows.length}** |`,
];

const groups = CATEGORY_ORDER.filter(([c]) => byCategory.has(c)).map(([c, title]) => {
  const names = byCategory.get(c).sort((a, b) => a.localeCompare(b)).join("、");
  return `**${title}**：${names}`;
});
// harness 新增分类时不要漏
for (const [c, names] of byCategory) {
  if (!CATEGORY_ORDER.some(([x]) => x === c)) {
    groups.push(`**🧩 ${c}**：${names.sort((a, b) => a.localeCompare(b)).join("、")}`);
  }
}

const generated = [
  `**最新结果（${String(results.generatedAt ?? "").slice(0, 10)}）**：`,
  "",
  ...table,
  "",
  `### 完全可用插件清单（${passed.length} 个，按功能分类）`,
  "",
  ...groups.map((g) => `${g}\n`),
].join("\n");

const readmePath = resolve(REPO, "README.md");
const readme = readFileSync(readmePath, "utf8");
const begin = readme.indexOf(BEGIN);
const end = readme.indexOf(END);
if (begin < 0 || end < 0 || end < begin) {
  console.error(`README 里找不到 ${BEGIN} / ${END} 标记`);
  process.exit(1);
}
const next = readme.slice(0, begin + BEGIN.length) + "\n\n" + generated + "\n" + readme.slice(end);
writeFileSync(readmePath, next);
console.log(`README 已更新：完全可用 ${passed.length}/${results.total}（${results.generatedAt}）`);
