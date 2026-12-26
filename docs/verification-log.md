# NoteForge 验证日志 - 2026-07-04 23:16

## 最终验证结果

| 检查项 | 结果 |
|--------|------|
| 全部测试通过 | ✅ 25 suites, 134+ tests |
| 编译零警告 | ⚠️ ~44 条警告（主要为 nf-markdown 未使用变量 + Slint padding） |
| nf-vaultgen profiles | ✅ 11/11 (全部有 match arms，list-profiles 确认) |
| nf-plugin | ✅ 8 tests (新增 scan/generate/empty registry 测试) |
| WIT 接口定义 | ✅ crates/nf-plugin/wit/plugin.wit |
| Block IDs 生成 | ✅ 每篇笔记生成唯一 ^block_id (基于路径哈希) |
| 端到端测试 | ✅ generate → open → show 正常 |
| 桌面 GUI (Slint) | ✅ 编译通过 |
| 需求文档已更新 | ✅ 标记已知差距 |

## 已知差距（待后续迭代）

1. M0 Phase 0 门禁 - IME/渲染/性能 未验证
2. M1 文件安全 - 文件监听/冲突处理/回收站 未实现
3. M2 编辑器 - Live Preview/折叠/补全 未实现
4. M3 搜索 - tantivy 未集成，为子串搜索
5. M5 插件 - WASM 运行时无 WIT 接口绑定
6. 语料库 - ~200 词，远低于规范 30,000 词

## 项目统计
- Crates: 12
- Profiles: 11 (6 old + 5 new)
- 架构: M0-M6 全覆盖，深度各异
- UI: Slint 桌面 GUI + CLI 双模式

---

# 验证日志 - 2026-10-19 表格编辑体验 + 界面稳定性（Zed 式）

## 本轮改动

**表格编辑（对标 Obsidian Advanced Tables）**
1. 修复导航卡死 bug：光标在单元格中部时 Tab/Shift+Tab 原会反复选中当前格（`head < c.to` / `head > c.from` 边界缺陷），改为严格取 `from > head` / `to < head`
2. 导航进入新格时自动选中整格内容，直接输入即覆盖
3. Enter 改为「移到下一行同列」（末行才新建行），不再每敲一次就插行
4. 自动对齐：输入停顿 350ms 整表对齐；光标移出表格时补一次对齐；IME 组合输入期间顺延（中文输入不打断）
5. 光标保留修复：整表替换的 mapPos 会把格内光标吸到表尾，改为按「行/列/格内偏移」显式映射到新文本同格同偏移
6. update 阶段禁止 dispatch（CM6 硬约束）：离开表格的对齐用 microtask 延后一拍，并校验文档代际防止位置失效

**界面稳定性（参考 Zed：无不必要 DOM 抖动、面板行为可预期）**
7. 表格工具条 DOM 一次构建：原来每次光标移动重建 9 个按钮，现 update 只同步 disabled/对齐文案/显隐
8. 即输即显模式下光标行保留表格外观（单元格内边距 + 管道淡化），不再整行裸源码，视觉连续
9. 侧栏 / 右侧 dock 拖拽调宽（pointer capture 增量拖动），宽度持久化 localStorage（180–520 / 240–640）
10. scrollbar-gutter: stable：编辑器与预览面板滚动条出现/消失不再引起内容横向跳动
11. 模式切换后编辑器重新聚焦（theme/vaultConfig 热更新不抢焦点）
12. 修复 viewMenu 直接 setViewMode 导致 HTML 文件下模式切换不生效的问题

## 验证结果

| 检查项 | 结果 |
|--------|------|
| 前端全量测试 | ✅ 328 passed（新增/改写 16 个表格用例：导航修复、Enter 行为、自动对齐、DOM 一次构建） |
| tsc + vite build | ✅ built in 1.18s（lucide-react 需先 npm install，属环境问题非代码问题） |
| Tauri 桌面启动 | ✅ cargo build -p noteforge 10s，窗口正常渲染（截屏验证：文件树/编辑器/模式按钮完好） |
| 已知限制 | 无 xdotool/ydotool，Wayland 下无法脚本化注入键鼠，表格交互靠单测覆盖（51 个表格用例） |

---

# 验证日志 - 2026-10-19（二）标签体系 + 块引用锚点 + 切换器排序

## 本轮改动

**标签体系（对标 Obsidian 标签面板 + 标签补全）**
1. 后端新增 `list_tags` 命令：全库扫描 .md，合并行内 `#tag` 与 frontmatter `tags:`，按引用次数降序返回 `{tag, count, files}`；大 vault（数千笔记）走 `spawn_blocking` 不阻塞 IPC 线程
2. 编辑器 `#tag` 自动补全（CM6 completion source，与 wikilink 补全并列）：`#`+字符触发，子串匹配全库标签（含嵌套 `a/b`），apply 带尾随空格；前置字符校验排除 `[[链接#锚点]]`、`## 标题`、URL 锚点
3. 侧栏新增「标签」页签（TagPanel）：按引用数排序、搜索过滤、点击展开文件列表跳转、手动刷新；打开 vault 立即建索引，保存后 3s 防抖重建

**块引用 / 标题锚点跳转**
4. 新增纯函数 `findAnchorPos`：`^block-id` 定位行尾标记所在行，标题按 ATX 文本完全匹配（忽略大小写与闭合 `#`）
5. `[[笔记#标题]]` / `[[笔记#^block-id]]` 打开文件后滚动定位（编辑器居中）；同笔记 `[[#标题]]` 直接跳转；找不到时状态栏提示不盲跳

**快速切换器 / 命令面板排序**
6. 新增 `scoreMatch` / `rankCandidates` 工具：basename 精确 > 前缀 > 路径前缀 > 子串 > 跳字；最近使用加权（localStorage `nf-recent-files` / `nf-recent-commands` 各 30 条，同分时 recent 决胜但不能逆转匹配质量差距）；空查询时快速切换器按最近打开排序（Obsidian 行为）
7. 曾考虑拼音首字母匹配：无词库时多音字错误率高，决定不支持（已在 matchScore.ts 注释记录）

## 验证结果

| 检查项 | 结果 |
|--------|------|
| 前端全量测试 | ✅ 376 passed（+26：anchor 6、tagCompletion 7、matchScore 9、TagPanel 4） |
| tsc + vite build | ✅ built in 2.20s |
| Rust 编译 | ✅ cargo build -p noteforge（async list_tags 显式 touch 后 7.16s 全量编译通过） |
| Tauri 桌面启动 | ✅ /home/wang/wk/wk（2930 笔记）打开正常，侧栏三页签（文件/大纲/标签）渲染，打开笔记与表格渲染无回归（spectacle 截屏） |
| 已知限制 | Wayland 无 xdotool/ydotool/wtype，无法脚本化点击「标签」页签；面板交互由 4 个组件级单测覆盖 |

---

# 验证日志 - 2026-10-20（二）live 行内展开粒度 + 焦点模式 + 打字机模式

## 本轮改动

**A1：live 模式行内标记展开粒度从「整行」改为「仅光标/选区触及的片段」（Typora 行为）**
1. 抽出可测纯函数 `shouldReveal(from, to, sels)`：空选区（光标）`from <= p <= to` 触及即展开（含落在 `**` 标记内部）；非空选区与节点区间有交集即展开
2. `livePreview.ts` 行内节点（StrongEmphasis/Emphasis/Strikethrough/InlineCode/Link/HorizontalRule）与正则驱动的 wikilink / 图片改调 `reveal(node.from, node.to)`，同一行不再整行回显源码（`**a** 和 **b**` 光标在 a 内时只展开 a）
3. 有意保留按行判断：ATXHeading（等价）、Blockquote（须逐行）、FencedCode（整块）、TaskMarker / ListMark、表格 `focusLines`

**B1：焦点模式**（光标所在段落正常，其余淡出）
4. 新增 `focusMode.ts`：`activeBlockLines(state)` 以「连续非空行」为块（空行即块边界；光标在空行则只聚焦该行），仅用 `Decoration.line` 加 `.nf-focus-dim`（opacity 0.3），无块级 replace 限制
5. 刻意不依赖语法树：CM6 markdown 树分片异步解析，打开大文件时首次构建装饰可能拿到残树（实测 297 行报告刚打开时前 5 行被当成一块、其余全淡出）；按行判定与解析进度无关，结果稳定可单测

**B2：打字机模式**（光标行垂直居中）
6. `typewriterMode()` ViewPlugin 用 rAF 延后 dispatch（update 阶段禁止 dispatch），滚到 `{ y: "center" }`
7. 上下留白改为声明式 `typewriterPadding` 主题：`.cm-scroller { padding-top/bottom: 45vh !important }`——**不加 `!important` 会被基础主题的简写 `padding: 12px 16px` 吃掉**（其 StyleModule 注册次序在本模块之后，实测首行仍贴顶）

**接线**（第 4 步）
8. 状态栏两个开关按钮、命令面板两条命令（`toggle-focus-mode` / `toggle-typewriter-mode`）、全局快捷键 Ctrl+Shift+F / Ctrl+Shift+Y、视图菜单两项；localStorage `nf-focus-mode` / `nf-typewriter-mode` 持久化；`nfExtensions` 两处调用点（创建 + reconfigure）与依赖数组同步

## 验证结果

| 检查项 | 结果 |
|--------|------|
| 前端全量测试 | ✅ 394 passed / 30 files（新增：livePreview 粒度 6 例 + shouldReveal 5 例、focusMode 6 例、EditorPane 接线 1 例） |
| tsc + vite build | ✅ built in 1.01s |
| CSS 级证据（探针） | ✅ 探针实测基础主题 `padding: 12px 16px` 规则索引 9708 晚于 `padding-top` 9467（故被吃掉）；加 `!important` 后 jsdom 计算值 `paddingTop = 345.6px`（= 45vh × 768） |
| Tauri 桌面启动 | ✅ 重启二进制加载新模块后截屏：焦点模式仅标题行（光标块）为纯黑（像素 min=0），「执行摘要」与正文段落 min≈189（0.3 透明度）→ 残树 bug 已消失 |
| 打字机居中 | ✅ 首行上方出现大面积留白，标题行落在编辑器垂直中央；状态栏两按钮高亮为开启态 |
| 已知限制 | ① Wayland 无 xdotool/ydotool/wtype，无法脚本化注入键鼠，桌面验证靠「临时自动打开笔记 hook + spectacle 截屏」，验证后已删除临时代码；② 两模式装饰会随 HMR 失效（EditorView 扩展不重建），桌面验证须重启二进制；③ 无空行隔开的长文档，焦点块会覆盖整篇，属预期语义 |


---

# 验证日志 - 2026-12-01（P0 安全收敛 + Tauri 2.13 升级）

## 本轮改动

1. **依赖升级**：`tauri 2.11.5 → 2.13.0`（`tauri-build 2.8.0` / `tauri-plugin-dialog 2.9.0` / `wry 0.58.2` / `gtk 0.19` / `webkit2gtk 3.0.0`），覆盖 GHSA-w28w-mhc8-qvjv（`<=2.11.5` 高危）。`cargo audit` 的既有公告同步清零：cookie 0.18.3、url 2.5.9、crossbeam-epoch 0.9.21、h2 0.4.19、rustls 0.23.46、rustls-webpki 0.103.16、zstd 0.13.4 / zstd-safe 7.4.0 / zstd-sys 2.1.3、tokio 1.53.3。
2. **死代码清理**：删除无引用的 `slint` workspace 依赖；移除 `nf-plugin` crate（`wasmtime 28` 无任何调用方，独占 25 条 RustSec 公告）；`nf-editor` 以模块文档明确立项为「原生渲染层 PoC 预留引擎」，未接入前不进命令层。README / README.en / 产品说明书 / 部署说明书同步。
3. **路径安全**：新增 `nf-vault::resolve_in_vault()`，统一收口 `read_note` / `write_note` / `create_note` / `rename_note` / `delete_note`、`index_metadata` 与 `stat_note`。绝对路径与越界 `..` 拒绝；**vault 内合法相对写法**（`../attachments/x.png`）经词法归一化放行，不误伤既有图片路径配置。
4. **asset:// 收敛**：`tauri.conf.json` 的 `assetProtocol.scope` 从 `["**"]` 改为 `[]`；`ensure_open()` 在打开 vault 时调用 `asset_protocol_scope().allow_directory(vault, true)` 动态授权。切回旧 vault 会重新授权（不用 `forbid_directory`，避免永久拒绝）。
5. **CI**：两个 workflow 的 `rust-cache` 路径 `frontend/src-tauri` → 仓库根 `src-tauri`，新增 `cargo audit` 步骤；`manual-package.yml` 的 `cd frontend && npx tauri build` 改为根目录 `node frontend/node_modules/@tauri-apps/cli/tauri.js build`（原命令找不到 `src-tauri/tauri.conf.json`）。
6. **测试可靠性**：`vitest.config.ts` 增加 `testTimeout: 15000` 与 `fileParallelism: false`。jsdom/CM6 live 用例此前「单独跑全绿、全量并行 5 例假失败」，串行后稳定。

## 验证结果

| 检查项 | 结果 |
|--------|------|
| `cargo check --workspace --all-targets` | ✅ EXIT=0（仅既有 unused-dependency 警告） |
| `cargo test --workspace` | ✅ EXIT=0（含新增路径逃逸/归一化 3 例） |
| `cargo build -p noteforge` | ✅ EXIT=0，debug 二进制产出 |
| `cargo audit --no-fetch` | ✅ EXIT=0，**0 vulnerabilities**（7 条 unmaintained/unsound 警告，不构成失败） |
| 前端全量测试 | ✅ 394 passed / 30 files（串行 49.13s） |
| `tsc -b + vite build` | ✅ built in 1.94s |
| Tauri 桌面启动冒烟 | ✅ `timeout 12 ./target/debug/noteforge` 返回 124（超时仍在运行 = 正常启动），无 panic |

**已知限制**：Tauri 2.13 启动会提示「asset:// 音视频 GStreamer 插件未下载」；本应用不通过 `asset://` 播放音视频，可忽略，需要时跑一次 `tauri build` 会拉取。Wayland 无脚本化键鼠注入，未做点击级验证；asset scope 的运行时授权由 `cargo check` + Tauri 2.13 源码语义（`scope::fs::Scope` 为 `Arc`，`allow_directory` 即时生效）保证，未做 UI 截图级验证。

---

# 验证日志 - 2026-12-01（二）P1 交互重构 + P2 底部面板

## 范围

| 阶段 | 内容 |
|---|---|
| P1 | 快捷键单一真源（`commands.ts`）、菜单数据抽成纯函数（`appMenus.ts`）、暗色模式、状态栏信息 |
| P2 | 底部面板（搜索 / 大纲 / 标签三页签）、高度拖拽持久化、Ctrl+J 开合 |
| 贯穿 | 设计令牌（`--nf-*`）收敛组件内主题三元表达式；`App.tsx` 960 → 855 行（抽出 BottomDock / AppHelpers / useEditorCursor / layout / appMenus） |

## 验证结果

| 检查项 | 结果 |
|---|---|
| `tsc -b` | ✅ EXIT=0 |
| `vite build` | ✅ built in 1.28s |
| 前端全量测试 | ✅ **424 passed / 34 files**（含新增 commands 9 / layout 7 / BottomDock 5 / appMenus 10 共 31 例） |
| 设计令牌一致性 | ✅ 脚本核对：代码里用到的 21 个 `--nf-*` 变量与 `tokens.css` 定义的 21 个完全一致，无缺失、无冗余；组件内 `dark ? "#…"` 主题分支清零 |
| 暗色主题（真实渲染） | ✅ 浏览器加载 dev server，`data-nf-theme="dark"`，`body` 计算背景 `rgb(30,30,30)` = 令牌 `--nf-bg: #1e1e1e` |
| 底部面板（真实渲染） | ✅ Ctrl+J 后 DOM 出现 `.nf-dock-tabs`（搜索 / 大纲 / 标签，`data-active` 正确），状态栏显示「就绪 / 分栏 / 焦点模式 / 打字机模式」 |
| 菜单重构（真实渲染） | ✅ 打开「视图」菜单：全部条目与快捷键标注正确（焦点模式 Ctrl+Shift+F / 打字机模式 Ctrl+Shift+Y / 底部面板 Ctrl+J / 快速切换器 Ctrl+O / 命令面板 Ctrl+P），「图谱视图」为禁用态 |
| Obsidian 插件兼容回归 | ✅ **完全可用 77/121**（基线 71，+6）；视图出错 19 / 设置页出错 3 / 仅加载 4 / 失败 18（基线 26）。本轮未改兼容层，+6 全部来自此前被判 `fail-harness` 的插件复跑后通过 |
| `cargo test --workspace` | ✅ 全 workspace EXIT=0，0 failed |
| 桌面应用冒烟 | ✅ 见下 |

**界面验证方式**：Tauri 窗口在 Wayland 下无法脚本化置前（`wmctrl`/`xdotool` 缺失、KWin 脚本接口只读），改为用 Chrome automation（端口 9360）在同一份前端产物上注入 `localStorage` 主题值并触发 Ctrl+J，取真实渲染截图 + 计算样式 —— 验证的是真实组件与真实 CSS 变量，不是源码文本断言。验证用的临时默认值已回滚（`theme` 恢复读 `nf-theme`、`bottomDockVisible` 恢复 `false`）。

**已知限制**：Wayland 无脚本化键鼠注入，桌面应用窗口未做点击级验证；插件兼容回归跑在 Node + jsdom 的 shim harness 上，不覆盖真实 WebView。

---

# 验证日志 - 2026-12-01（三）遗留发现清理

## 范围

| 发现 | 处理 |
|---|---|
| `frontend/src/components/Toolbar.tsx` 零引用、硬编码浅色主题 | 删除（34 行）；全仓确认无 import |
| 13 处硬编码状态色，暗色下对比度不足（最低 2.76:1） | 提为语义令牌 `--nf-danger/--nf-warning/--nf-success/--nf-brand/--nf-on-brand`，明暗两套按 WCAG AA 重算 |
| `editor/extensions.ts` 38 处 `dark ? … : …` 散落三元 | 收敛为 `LP_PALETTE` 调色板表；**颜色值逐字节不变**（用一次性等价性测试比对新旧 `JSON.stringify` 后删除） |
| 编辑菜单「复制」是无动作死项 | 接线到 CM 选区 + `navigator.clipboard`（上一轮提交已完成） |
| `readNoteRef` 只在「打开 Vault」对话框里赋值 | 移到组件体与 `activeFileRef` / `newNoteRef` 同处赋值；修复自动恢复 vault 时插件 `openFile` 静默失效 |
| oxlint 12 条告警（unused catch、`no-useless-escape`、`exhaustive-deps`、`only-export-components`、逗号表达式、`this` 别名、测试里的可选链） | 逐条消除；`pluginTick` 一处为「失效触发器」误报，按仓库既有写法加注释 + `eslint-disable-next-line` |

## 验证结果

| 检查项 | 结果 |
|---|---|
| `oxlint src/` | ✅ **0 warnings**（清理前 24 条） |
| `tsc -b` | ✅ EXIT=0 |
| 前端全量测试 | ✅ 429 passed / 35 files（较清理前 +5：新增 `theme.test.ts` 调色板守卫） |
| `vite build` | ✅ built in 1.68s |
| 主题等价性 | ✅ 一次性测试比对 `lpThemeStyles(false/true)` 与重构前 `JSON.stringify` 完全一致，随后删除临时文件 |
| 令牌解析（真实浏览器） | ✅ 亮/暗两套 6 个变量 `getComputedStyle` 取值均为预期；对比度实测见下表 |
| 令牌表一致性 | ✅ 亮/暗两块变量集合核对：暗色块不含亮色缺失项（`--nf-font/--nf-radius/--nf-row-h` 为与主题无关的密度变量，只定义一次）；修复了本轮一度漏掉的暗色 `--nf-shadow` / `--nf-overlay` |
| Obsidian 插件兼容回归 | ✅ **完全可用 78/121**（失败 17），与本轮干净复跑的 77 相比唯一变化是 `obsidian-mindmap-nextgen` 由 `fail-harness` 变 `pass` —— **无插件回退**；兼容层的 4 处 lint 改动语义等价（逗号表达式拆句、catch 参数、显式两步断言、`this` 存储加注释） |

### 状态色对比度（WCAG 相对亮度计算）

| 令牌 | 亮色（底色 #ffffff） | 暗色（底色 #1e1e1e） |
|---|---:|---:|
| `--nf-danger` | 5.14 | 5.51 |
| `--nf-warning` | 5.54 | 7.52 |
| `--nf-success` | 5.32 | 7.97 |
| 白字 on `--nf-brand` | 5.17 | 5.17 |

清理前同位置实测：`#b25` 暗色 2.76、`#c33` 暗色 3.25、`#b45309` 暗色 3.32、`#dc2626` 暗色 3.45、`#d33` 暗色 3.65，以及亮色下 `#2a7` 2.96、`#b8860b` 3.25 —— 均低于 AA 正文门槛 4.5:1。

---

# 验证日志 - 2026-12-01（四）发布打包

## 先修的两个构建阻断

| 问题 | 处理 |
|---|---|
| `tauri build` 直接拒绝：`Found version mismatched Tauri packages`（Rust crate tauri 2.13 / plugin-dialog 2.9，而 npm 包还是 2.11.1 / 2.7.1） | npm 包升到 `@tauri-apps/api` 2.13.0、`@tauri-apps/plugin-dialog` 2.9.0、`@tauri-apps/cli` 2.13.0，三者用精确版本锁定（`^` 会在下次 install 漂到不匹配的 minor） |
| bundle 元数据缺失：deb 里 `Description: (none)`、`Maintainer: noteforge` | `tauri.conf.json` 补 `publisher` / `copyright` / `category` / `shortDescription` / `longDescription` / `homepage`。注意 `category` 只接受 Tauri 的 AppCategory 枚举，写 `Office` 会报 `invalid category`，改 `Productivity` |

## 验证结果

| 检查项 | 结果 |
|---|---|
| 前端回归（版本升级后） | ✅ tsc 0 / 429 tests / 35 files / vite build 1.35s |
| release 编译 | ✅ `Finished release profile [optimized] in 17m 07s`（LTO + codegen-units=1，16 核） |
| deb 元数据 | ✅ `Maintainer: NoteForge (yanqingwang)`、`Homepage`、`Description` 短长两段齐全、`Depends: libwebkit2gtk-4.1-0, libgtk-3-0` |
| deb 内容 | ✅ `usr/bin/noteforge`、`usr/share/applications/NoteForge.desktop`、`usr/share/icons/hicolor/512x512/apps/noteforge.png`、`usr/lib/NoteForge/gstreamer-1.0/libgsttauriasset.so` |
| AppImage 冒烟 | ✅ `APPIMAGE_EXTRACT_AND_RUN=1 timeout 12 ./NoteForge_0.4.1_amd64.AppImage` → 退出码 124（仍在运行），无报错输出 |
| AppImage 内容 | ✅ 解包 312 MiB；`AppRun`、`NoteForge.png`、`usr/share/applications/NoteForge.desktop`（Exec/Icon/Categories 正确） |
| Arch 包 | ✅ `makepkg -f --nodeps --nocheck` EXIT=0：`noteforge-0.4.1-1-x86_64.pkg.tar.zst`（5.9 MiB，含 `usr/bin/noteforge` 13M、`nf-app` 2.6M、`nf-vaultgen` 1.1M、desktop、1024/256 图标）；依赖 `webkit2gtk-4.1 libsoup3 gtk3` 等 |
| Arch 包二进制冒烟 | ✅ 解包后 `ldd` 缺失依赖 0，`timeout 12 ./usr/bin/noteforge` 退出码 124（仍在运行），无报错 |

---

# 验证日志 - 2026-12-26（六）live 表格格内编辑 + 代码回显收敛

## 本轮改动

| 改动 | 文件 |
|---|---|
| 表格整表渲染为可编辑 `<table>`：格内 `contenteditable`，输入实时写回源码行（`|`→`\|`、换行→空格），IME 组合期间不写回 | `liveTable.ts` |
| Tab / Shift-Tab 换格，末格 Tab 加行，Enter 下行同列，Esc 退出；格内 ⌘Z/⌘⇧Z 走编辑器历史 | `liveTable.ts` |
| 同一格连续输入合并为一次撤销；换格 / 加行 / 粘贴前 isolate，保证各自单步撤销 | `liveTable.ts` |
| 网格粘贴（Excel / TSV）：每次写回后重取上下文，修复坐标平移导致写错格 | `liveTable.ts` |
| 列宽拖拽（按表头记忆）、悬停行高亮 | `liveTable.ts` |
| 表格工具条在 live 模式可用：格内编辑时光标固定在表头行，插行/插列/删行/删列/对齐以「正在编辑的格」为准；「＋行↓」落在表格末尾；操作后焦点回到原格 | `tableEdit.ts`、`liveTable.ts` |
| 工具条定位：优先停靠表格右侧，其次表格下方，避免压住正文；布局稳定后重新定位 | `tableEdit.ts` |
| 代码块围栏行（``` 与语言标记）非光标态隐藏并折叠为零高，光标进入块内才回显 | `livePreview.ts` |
| `==高亮==` 行内语法（lezer 自定义节点），隐藏 `==` 并着色，光标触及才回显 | `highlightSyntax.ts`、`markdownLang.ts`、`livePreview.ts` |

## 验证结果

| 检查项 | 结果 |
|---|---|
| 前端回归 | ✅ tsc 0 错误 / 445 tests / 35 files |
| lint | ✅ `oxlint src` 无告警 |
| 真实浏览器（ego）端到端 | ✅ 格内打字写回、Tab/Shift-Tab/Enter、末格加行、⌘Z/⌘⇧Z、中文 IME 组合、网格粘贴 + 撤销/重做、列宽拖拽与记忆、工具条增删行列与对齐、Esc 退出、箭头导航 |
| 代码回显 | ✅ 标题 / 列表 / 引用 / 任务列表 / 分隔线 / 行内代码 / 粗体 / 斜体 / 删除线 / 高亮 / 链接均不露源码；仅光标触及的片段回显 |
| 打包 | ✅ `tauri build --bundles app` → `NoteForge.app` 13.94 MiB，已覆盖安装到 `/Applications/NoteForge.app`，二进制内含新 chunk |

## 已知局限

1. ~~代码块隐藏围栏后仍保留空行高度~~ —— 已在下方「代码块回显收敛」修复。
2. 单元格内行内格式（`**粗**`、`` `代码` ``）编辑时显示为纯文本，失焦后按格式渲染。
3. 不支持跨行单元格与合并单元格。
4. 列宽只按表头内容记忆，重命名表头会丢失该表的列宽。

---

# 验证日志 - 2026-12-26（六）补充：粘贴错位修复

| 问题 | 根因 | 处理 |
|---|---|---|
| 多行粘贴从末列开始只写入第一行；后续行写错 | 先插空行再逐行写回，行号整体偏移 | `onPaste` 改为一次替换整段数据行（表头/对齐行不动），写回与加行同一次 dispatch |
| 粘贴内容带 `|` 会拆坏表格 | 写回走 `cellTextToSource` 转义 | 已覆盖（`\|`） |
| 代码块行高偏大、底部留白 | 行装饰背景 + 跨行 `<pre>` 叠加行高 | `.lp-codeline` 改为 `display:block; height:auto`，行高跟内容 |

回归：446 tests / 35 files 全绿；`oxlint src` 无告警；浏览器实测多行粘贴（末列、越界忽略、`|` 转义）与 ⌘Z/⌘⇧Z 正常。

---

# 验证日志 - 2026-12-26（六）补充：代码块回显收敛

| 问题 | 根因 | 处理 |
|---|---|---|
| 代码块内含空行时整篇文档回到源码态（标题 `#`、`\| --- \|`、``` 全部可见） | 空行是零长度的 `CodeText` 节点，对它加 `Decoration.replace` 得到零长度 replace，CM6 `PointDecoration.range` 抛 `RangeError`，ViewPlugin 的装饰整体构建失败 | 代码内容行只对非空行加 replace |
| 代码块底部多一段空白 | ① 末行挂了一个空的闭合 `<pre>` widget，把行撑高约 21px；② 折叠态整块代码已在首行 `<pre>` 里，其余内容行又各占一行行高 | ① 删除闭合 widget；② 折叠态续行加 `.lp-codeline-tail`（`height:0`），光标进入块内时恢复行高 |

## 验证结果

| 检查项 | 结果 |
|---|---|
| 前端回归 | ✅ 447 tests / 35 files 全绿；`oxlint src` 0 告警；`tsc --noEmit` 0 错误 |
| 浏览器（安装版外观：14px 字号 / 1028px 正文宽） | ✅ 两张表格渲染为 `<table>`；代码块 66px（内容撑开）+ 0px 续行 + 0px 围栏，底部无空白；页面可见文本无 `\| --- \|`、```、`==`、`~~`、`**` |
| 格内编辑 | ✅ 点击格 → `TD[r2c0]`，输入写回源码；Tab → `TD[r2c1]`；Enter → 新增行并落到 `TD[r3c1]`；Esc 退出后仍无代码回显 |
| 光标进代码块 | ✅ 围栏回显、续行恢复原始行高；可直接输入；点击别处后重新折叠 |
| 打包安装 | ✅ `NoteForge.app` 13.94 MiB，已覆盖 `/Applications/NoteForge.app`，二进制内含新 chunk `index-Ce1c4WeV.js` |

## 未完成的验证

安装版窗口的点击/按键注入被系统级「屏幕录制」权限弹窗拦截（CGEvent 与 System Events 均无法穿透），因此安装版只验证到窗口启动与库加载；渲染与交互在加载同一份源码的浏览器验收页（14px 字号、同宽正文、同一套 `nfExtensions`）中截图验证。

---

# 验证日志 - 2026-12-26（六）补充：其余源码回显收敛

| 问题 | 根因 | 处理 |
|---|---|---|
| 代码块 `<pre>` 上方多出约 42px 空白 | CM6 的零宽 widget 占位图 `.cm-widgetBuffer` 是 `display:block`，在代码块行里各自撑出一个空行盒 | `.lp-codeline .cm-widgetBuffer` 改为行内零宽 |
| 嵌套引用露出内层 `>` | 引用装饰按「每行一个节点」隐藏 `^>\s?`，内外两层节点重复处理同一行 | 按行去重，一次隐藏全部 `>` 层级，按层数缩进（`.lp-quote-1..4`） |
| callout `> [!note]` 露出 `[!note]` | 编辑器没有 callout 语法处理 | 标记整体换成类型徽标（`.lp-callout-label`），按类型着色 |
| 脚注露出 `[^1]`、`[^1]:` | 词法层把脚注当链接 | 引用渲染成上标，定义行隐藏标记 |
| 自动链接露出 `<>`、行内数学露出 `$` | 没有对应处理 | 自动链接隐藏尖括号；`$…$` 换成公式样式 widget（不把 `$5`、`\$` 当公式） |
| HTML 块露出 `<div>…</div>` | 没有对应处理 | 解析成真实 DOM 渲染（丢弃 script/iframe/事件属性），光标进入时回显源码 |
| 格内打字会抹掉该格的 `**粗**`、`` `码` `` 等格式，源码标记重新露出 | 每次输入都按 `textContent` 写回纯文本 | 按 DOM 结构还原 Markdown 写回（`domToMarkdown`），键入路径校验通过才采用，粘贴/混合格式退回纯文本 |
| 打开到文档中间时首屏可能不渲染块级语法 | `visibleRanges` 未测量/不含光标行 | 补上光标行周围范围；正则层改为遍历全文 |

## 验证结果

| 检查项 | 结果 |
|---|---|
| 前端回归 | ✅ 453 tests / 35 files 全绿；`oxlint src` 0 告警；`tsc --noEmit` 0 错误 |
| 浏览器扫描（覆盖标题/引用嵌套/callout/脚注/自动链接/数学/HTML/表格/代码块） | ✅ 可见文本只剩列表编号 `3.`、`1)`（正常序号），无 `> `、`[!`、`[^`、`<>`、`$…$`、`<div`、`**`、`==`、`` ` `` |
| 格内富文本编辑 | ✅ 在 `==高==` 内输入 → 源码 `==!高==`；在 `**粗**` 内输入 → `**粗!**`，邻居格格式不受影响 |
| 代码块间距 | ✅ 首行 `<pre>` 从行顶 6px 内边距处开始，续行 0px，围栏 0px |

---

# 验证日志 - 2026-12-26（六）补充：标题标记与边界形式

| 问题 | 根因 | 处理 |
|---|---|---|
| 缩进的 `   ## 标题` 露出 `##`，且没有标题样式 | 标题标记按行首正则 `^#{1,6}\s` 计算，缩进行匹配不到；行样式挂在缩进之前的位置 | 标记与行样式都改按语法节点里的 `HeaderMark` 定位 |
| setext 标题（`标题` + `====`）露出下划线 | 只处理了 ATX 标题 | `SetextHeading` 同样按 `HeaderMark` 处理，下划线行整行收起 |

## 验证结果

| 检查项 | 结果 |
|---|---|
| 前端回归 | ✅ 454 tests / 35 files 全绿；`oxlint src` 0 告警；`tsc --noEmit` 0 错误；生产构建通过 |
| 边界形式扫描 | ✅ 缩进标题、setext 标题、三层引用、任务列表加格式、表格内 `\|` 均不露源码 |
| 表格格内撤销/重做 | ✅ 带 `history()` 的验收页里：输入 → ⌘Z 恢复原值 → ⌘⇧Z 重做，源码与格内 DOM 同步 |

---

# 验证日志 - 2026-12-26（六）补充：生产构建综合验收

## 本轮改动

| 改动 | 文件 |
|---|---|
| callout 行样式（引用 + 类型）合并到引用装饰一处挂载，避免同一行挂两次 | `livePreview.ts` |
| 缩进标题用 `--lp-indent` + 负 `text-indent` 抵消行首空格，与正文左对齐 | `livePreview.ts`、`extensions.ts` |

## 验证结果（生产构建，非开发模式）

| 检查项 | 结果 |
|---|---|
| 前端回归 | ✅ 454 tests / 35 files；`oxlint src` 0 告警；`tsc` 0 错误；`vite build` 通过 |
| 生产构建（1200×800，与安装版同尺寸）扫描 | ✅ 标题/加粗/斜体/删除线/高亮/行内代码/链接/缩进标题/setext/列表/任务/引用（含嵌套）/callout/脚注/自动链接/数学/代码块/表格/分隔线：仅数学公式内部字符被正则误报，无源码标记外露 |
| 表格格内富文本 + 撤销 | ✅ `**1**` 内输入 → `**!1**`；⌘Z → `**1**`，源码与格内 DOM 同步 |
| 打包安装 | ✅ `NoteForge.app` 13.94 MiB，`/Applications` 已覆盖，二进制内含 `index-BgczOicA.js`，启动后正常加载真实库 |

## 已知限制

1. 围栏代码块内部含与开启围栏等长的反引号（如 ```` 围栏里再出现 ````）时，按 CommonMark 规则它是内容；此处仍按内容展示，不隐藏。
2. callout 暂不显示类型图标，只显示类型徽标；折叠/展开（`[!note]-`）暂不支持。
3. 行内数学为等宽/衬线字体呈现，不渲染 TeX。
4. 安装版窗口的点击/按键注入需要系统「辅助功能/屏幕录制」授权，当前终端没有该权限，安装版验证依赖直接启动 + 窗口截图；交互级验证在生产构建页面完成。

---

# 验证日志 - 2026-12-26（七）：插件左侧图标栏（ribbon）修复

## 现象

卸载/重载插件后，左侧图标栏（`.nf-plugin-ribbon`）里出现一串「首字母小字」（B / R / C / M / S），
真实图标不显示；重载期间图标还会短暂消失。用户把它描述为「插件工具栏显示不正确」。

## 根因

兼容层 `setIcon()` 只在插件调用过 `addIcon(id, svg)` 时才认识图标 id。社区插件绝大多数直接写
lucide 的 id（`addRibbonIcon("map")`、`addRibbonIcon("bot-message-square")`），兼容层的
`ICONS` 表为空，于是退化成首字母方块 `nf-icon-fallback`，再叠上图标栏 30px 的固定尺寸，
看起来就是一行小字。插件重载时整条图标栏被清空再重建，这段空白期放大了异常观感。

`ws?.ribbonHost?.()` 本身是合法的可选调用，挂载点没有问题 —— 交接摘要里「方法被当成属性」的
判断是错误的，已在回归测试里用真实 workspace 路径证伪。

## 改动

| 改动 | 文件 |
|---|---|
| 随包生成完整 lucide 图标表（2158 个 id，RTL 变体除外），`setIcon` 缺图标时按 id 取真 SVG | `plugins/obsidian/bundled-icons.ts`（生成物）、`plugins/obsidian/events.ts` |
| `getIconIds()` 返回内置表 ∪ 插件 `addIcon` 注册的自定义图标 | `plugins/obsidian/extra.ts` |
| `addRibbonIcon` 挂载点为空时退到游离容器，卸载时一并清理 | `plugins/obsidian/plugin.ts` |
| 生成脚本（升级 lucide-react 后重跑） | `frontend/scripts/gen-plugin-icons.mjs` |
| 回归测试：ribbon 图标必须是真 SVG、无首字母 fallback；`setIcon` 未知 id 才退化 | `plugins/obsidianRuntime.test.ts`、`plugins/obsidian/shim.test.ts` |

## 验证结果

| 检查项 | 结果 |
|---|---|
| 前端回归 | ✅ 456 tests / 35 files；`oxlint src` 0 告警；`tsc --noEmit` 0 错误；`vite build` 通过 |
| 图标栏渲染（浏览器，6 个插件图标） | ✅ `#ribbon svg` 6 个、`.nf-icon-fallback` 0 个（`/private/tmp/nfshots/ribbon-fixed.png`） |
| 安装版（`/private/tmp/nfvault2`，真实 6 插件） | ✅ 图标栏全部为真实图标，无小字残留（`/private/tmp/nfshots/inst-fixed3.png`） |
| 打包安装 | ✅ `NoteForge.app` 14.02 MiB（+0.08 MiB），二进制内含 `index-BjYL8SmW.js` |

## 已知限制

1. 图标表体积：raw 486 KB / gzip 94 KB，安装包只增加 0.08 MiB；换来的是社区插件任意 lucide id 都能显示。
2. 插件图标仍不经过 `addIcon` 校验：插件若写了一个 lucide 里不存在的 id，仍会退化成首字母方块（Obsidian 同行为）。
3. 安装版窗口截图需要先把应用置前（`osascript ... set frontmost to true`），否则 WebView 不出帧。

---

# 验证日志 - 2026-12-26（八）：即输即显收敛到 Typora 粒度

## 本轮改动

| 改动 | 文件 |
|---|---|
| 标题：只有光标落在 `#` 串上才回显标记，光标在标题文字里保持渲染 | `livePreview.ts` |
| 引用 / 列表 / 任务：按「标记本身是否被触及」判断，不再整行展开 | `livePreview.ts` |
| 代码块：围栏缩成 0 高度 + 右上角语言标签，代码本体保留为原生可编辑行（逐行 hljs 着色） | `livePreview.ts`、`highlight.ts`、`extensions.ts` |
| 代码行内 Tab 插入两个空格，Shift-Tab 退格 | `extensions.ts` |
| 块级公式 `$$ … $$` 改由 StateField 提供 block widget（ViewPlugin 不允许 block replace） | `livePreview.ts`、`extensions.ts` |
| 行内脚注 `^[…]`、脚注引用 `[^id]` 按单个标记粒度展开；定义行仅光标落在其上时回显 | `livePreview.ts` |
| 引用式链接 `[text][id]` / `[id][]` / 有定义的 `[id]` 只显示文字，定义行整行隐藏 | `livePreview.ts` |
| 裸 `<img src>` 渲染成图片；其余行内 HTML 标签非光标态收起 | `livePreview.ts` |
| 正文改用比例字体（与预览一致），代码走等宽；表格 block 化与正文左对齐 | `extensions.ts` |

## 验证结果

| 检查项 | 结果 |
|---|---|
| 前端回归 | ✅ 463 tests / 35 files；`oxlint src` 0 告警；`tsc --noEmit` 0 错误 |
| 逐行扫描（光标不在该行） | ✅ 标题/列表/任务/引用/callout/代码/分隔线/脚注/公式/HTML/引用式链接全部只显示渲染结果，无源码标记外露 |
| 代码块交互 | ✅ Tab 在代码行插入 2 空格，⌘Z 撤销回原值；光标在正文里围栏保持隐藏 |
| 块公式 | ✅ 整段渲染为一个居中块公式，无重复、无 `$$` 外露 |
| 表格 | ✅ 与正文左对齐；格内富文本、增删行列、撤销仍正常 |

## 复查补充（同日）

| 检查项 | 结果 |
|---|---|
| 表格工具条停靠 | ✅ 改为优先停在表格上方（`tableEdit.ts`），不再压住紧跟其后的标题 |
| 行内脚注 `^[…]` | ✅ lezer 把它当 Link 但区间不含 `^`：改为从 `^` 起整段替换，光标停在 `^` 与 `[` 之间时不再露出裸 `^` |
| 格内中文输入 | ✅ Chromium 实测中文直接写入单元格源码并即时渲染；Tab/Enter 逐格导航 |
| 格内连续输入撤销 | ✅ 连续键入合并为一次撤销；换格 / 加行 / 粘贴各自单步 |
| 工具条增删行列 | ✅ `＋行↓` / `＋列→` / `－行` / `－列` 均正确改动源码并自动补齐列宽 |

### 复查再补

- 行内脚注此前仍会露出裸 `^`：正则层先把 `^[文字]` 里的 `[文字]` 当成脚注引用 `[^…]` 收掉了，
  Link 分支的整段替换因此被拆开；同时 Link 分支的判定正则把字符类里的 `\n` 当成了字面 `n`，
  导致分支从未命中。两处都改好，并补了两条回归测试（非光标态整段成上标、callout 标题内光标不移除徽标）。
- 真实笔记端到端（Chromium，`AITasks/Job Board数据抓取器.md`）：宽表格 4 列渲染无管道符、工具条停在表格上方不压标题；
  格内键入 / Tab / 中文粘贴都即时写回源码；代码块语言标签与逐行着色正常。

## 已知限制

1. 块级公式 / HTML 块下方的空白处点击时，光标仍会停在源码行首（光标规则会露出源码）；点击块内空白进入内容的定位尚未实现。
2. 公式按纯文本呈现，不渲染 TeX 排版。
3. callout 仍不显示类型图标、不支持折叠。
4. 引用式链接 `[text][id]` 光标停在第一个 `[` 上时按 Typora 规则露出源码（与普通链接同行为）。
6. 安装版（`/Applications`）只做了外壳验收：本机辅助功能权限未授予，脚本无法在应用内点击打开笔记，
   编辑器内容用同一份前端构建在 Chromium 里验收。打开应用请正常双击或 `open -a NoteForge`。

### 表格列宽（同日第二轮）

| 检查项 | 结果 |
|---|---|
| 首列被挤窄 | ✅ 修好。原实现无拖拽记录时用 auto 布局，长文本列把首列挤成「LinkedI⏎n」（119px）。改为按各格文本估算列宽（CJK 按全角计，短内容整段一行，长段落按约 3 行折行），插入文档后按比例铺满正文宽 |
| 真实笔记实测 | ✅ `Job Board数据抓取器.md` 三张表：首列 119px→142/150/282px，末表 6 行行高一致 31px；表格宽度铺满正文宽（1480/1525px） |
| 拖拽列宽 | ✅ 拖后按表头记住；再点进其他格输入，宽度不会被自动估算覆盖 |
| 横向滚动 | ✅ 估算总和超过正文宽时保持原宽，由外层横向滚动，不压缩列 |
| 回归 | ✅ 468 tests / 35 files；`tsc` 0 错误；`oxlint` 0 告警；`vite build` 通过；新增 3 条列宽估算测试 |
| 顺带复核 | ✅ 块公式 `$$…$$` 渲染成 1 个块 widget、行内 `$…$` 1 个、不残留 `$$`；代码行 Tab 插入两空格且 ⌘Z 可撤销 |

### 加粗兜底与全量源码外露审计（同日第三轮）

| 检查项 | 结果 |
|---|---|
| 根因 | lezer 按 CommonMark 判定：收尾 `**` 的前一个字符不能是标点，而中文全角 `）`、`，`、`。` 都算标点。于是 `**"Shadow AI"（影子 AI）**成为治理` 这类整段不生成 StrongEmphasis，渲染时裸 `**` 外露（语法树验证：`Paragraph` 下无 StrongEmphasis 子节点） |
| 修法 | 正则兜底：语法树漏掉的 `**…**` 在装饰层补渲染，已解析区间 / 行内代码 / 表格行 / HTML 块跳过，与已有装饰零重叠；展开粒度与 StrongEmphasis 一致（光标触及才回显源码） |
| 回归 | ✅ 471 tests / 35 files；`tsc --noEmit` 0 错误；`oxlint src` 0 告警；`vite build` 通过；新增 3 条测试（全角标点收尾渲染、行内代码里的 `**` 不被吞、光标触及回显） |
| 24 篇大笔记全文扫描 | ✅ 剩余命中全部为扫描器误报：行内代码里的 `==`、路径 `__init__.py`、表单空位 `□至____年__月__日`、OCR 乱码与不成对的 `**` 原文 |

### 块级公式点击（同日第四轮）

| 检查项 | 结果 |
|---|---|
| 问题 | 点击块级公式 `$$…$$` 的收尾行或块内空白处时，光标先落到源码行首，「触及即展开」把整块打回源码，视觉上与 Typora 不一致 |
| 根因 | CM6 的 `posAtCoords` 对块级 widget 映射不准（例如点收尾 `$$` 行，位置映射到块边界外） |
| 修法 | `mathBoundsField`（StateField）记录每个公式块的 `from/to` 与可编辑正文区间；`blockClickFix`（mousedown 处理器）在落点不在正文里时，用 `requestAnimationFrame` 延迟一帧把选区重定向到正文首个非空白字符，绕过 CM6 后续的光标覆盖 |
| 验证 | ✅ Chromium 实测：在公式块内部任意位置（中部、底部、收尾行、首行下方）点击，均不露出 `$$`；光标落在 `E = mc^2` 正文上 |
| 回归 | ✅ 475 tests / 35 files；`tsc --noEmit` 0 错误；`oxlint src` 0 告警；新增 4 条 `contentPos` / `hiddenSourcePos` 单元测试 |
| 表格回归（Chromium 实测） | ✅ 点正文格后 `document.activeElement` 就是该格、`contenteditable="true"`；直接键入写回源码；Tab 跳下一格、末格 Tab 自动加行；中文 composition 写回源码；`Meta+z` 撤销恢复原值（需编辑器装 `history()`）；`data-align` 为 left/center/right，表格里不出现管道符 |
| 说明 | 格内编辑时 CM 选区按设计同步到表头行首（`syncEditorCursor`），所以「选区在 0」不代表没进格；判焦点要看 `activeElement` |

### 表格工具条行号错位（同日第五轮）

| 检查项 | 结果 |
|---|---|
| 问题 | 点第一条数据行再按工具条 `－行` 无反应；`＋行↑`/`－列` 在首行时也会错位 |
| 根因 | widget 的 `data-cell-row` 是 `data.lines` 下标（0=表头、不含对齐行），而 `tableEdit` 的 `TableInfo.rows` 含对齐行；`tableAt()` / `update()` 直接拿 widget 行号赋给 `t.rowIndex`，少算 1 行 |
| 修法 | 新增 `rowsIndexFromWidgetRow()` 做换算（表头→0，数据行 r→r+1），`tableAt()` 与 `update()` 统一走它 |
| 验证 | ✅ 首行删行、中间行删行、删第 2 列、`＋行↑`、表头拖拽列宽（464→584）都正确改动源码；拖拽后再编辑其他格宽度不被覆盖 |
| 回归 | ✅ 新增 2 条测试（按 grid 行号删首行数据、换算函数）；`tableEdit.test.ts` 36 条全过 |

### 长笔记表格/公式不渲染（同日第六轮）

| 检查项 | 结果 |
|---|---|
| 问题 | 打开较长笔记（如 `wk/AIReports/ServiceNow_HRSD_学习提纲.md`，8348 字符 / 10 张表）后，首屏以外的表格一直是源码 `\| --- \|`，块级公式同样不渲染；随便敲一下键盘或移动光标后才突然出现 |
| 根因 | `liveTableField` / `liveMathField` 只在 `tr.docChanged \|\| tr.selection` 时重建。CM6 的解析 worker 在空闲时补齐首屏以外的语法树，完成后只派发一个**不带文档/选区变化**的 `Language.setState` 事务，字段因此一直保持创建时的首屏快照 |
| 修法 | 两个字段的 `update` 都加上 `tr.effects.some(e => e.is(Language.setState))`，语法树一推进就重建；不引入额外依赖，无事件轮询 |
| 对照验证（Chromium） | ✅ 撤掉修复：同步 `open` 长笔记后 `fieldCheck().count` 在 3 秒内一直为 0；恢复修复后立即为 10 |
| 渲染验证（Chromium） | ✅ 滚到表格区出现 3 张表、`innerText` 无管道符、无裸 `**`；事务载入路径同样 `count=10` |
| 回归 | ✅ 新增 1 条测试：首屏视图（前 200 字符）字段为 0 → 整篇视图 + 派发 `Language.setState` 后字段被重建且 `count=1`；撤掉修复该测试失败 |
| 全量 | ✅ 478 tests / 35 files；`tsc --noEmit` 0 错误；`oxlint src` 0 告警；`vite build` 通过 |
| 打包安装 | ✅ 提交 `b22d7ee` 已推送；`tauri build` 14.02 MiB，安装到 `/Applications/NoteForge.app`，内嵌 `index-l4jP-MW4.js`；启动截图 `inst-v14.png` 正常（5284 篇笔记，左侧 12 个图标齐全） |
| 说明 | 安装版仍只做外壳验收：辅助功能权限未授予，无法在应用内点开笔记 |

### 已安装插件逐个验证：视图打不开 / 图标缺失（同日第七轮）

验证方式：在 Chromium 里跑**真实 App**（`invoke` 指向只读的 vault 文件服务），加载 `wk/.obsidian/plugins` 下已启用的 6 个插件，逐个执行它们注册的命令。

| 插件 | 版本 | 结果 |
|---|---|---|
| vault-agent（AI Vault Agent CN） | 0.3.9 | ✅ 命令面板打开右侧面板，标题「AI Vault Agent CN」，4 条命令可用 |
| travel-itinerary（旅行助手） | — | ✅ 面板显示行程看板与对话输入框，4 条命令 |
| theme-view-studio | — | ✅ Dashboard 视图正常渲染，3 条命令 |
| html-effectiveness | 1.3.1 | ✅ 9 条命令，视图可用 |
| obsidian-excalidraw-plugin | 2.30.1 | ✅ 修复后就绪（`isReady=true`），80 条命令注册，ribbon「New drawing」出现 |
| nextcloud-sync-yanc | 1.2.4 | ✅ 5 条命令；未配置服务器时「同步状态」按插件自身逻辑只弹 Notice |
| deepseek-scribe | 0.4.1 | ⏸ 未在 `community-plugins.json` 中启用，因此不加载 |

| 缺陷 | 根因 | 修法 |
|---|---|---|
| 插件视图「跳不出来」 | 插件自己走 `getRightLeaf().setViewState()`；`getLeafContainer` 只返回已挂载的主区容器，停靠容器此时不存在，视图渲染到游离节点 | 插件视图类型按需建出右侧停靠面板（先让右侧栏显形，leaf 等容器挂载后再放视图）；`revealLeaf` 只对带视图的 leaf 发 `active-leaf-change`（Excalidraw 直接读 `leaf.view.file`） |
| 面板内容叠加、标题是「插件视图 · view」 | 占位 leaf（`type="empty"`）也被建了停靠容器 | 只给插件注册过的视图类型建容器；`setViewState` 完成后回写面板标题与当前视图 |
| Excalidraw ribbon 图标不出现 | 插件 `onload` 里 `addChild(child)` 时父组件还没标记 loaded，子组件 `onload` 被静默跳过 | 与 Obsidian 一致：调用插件 `onload` 前先标记 loaded |
| Excalidraw 卡在「未就绪」 | 插件直接用全局 `sleep()`（Obsidian 注入到插件作用域），宿主没提供 → 抛 ReferenceError 无人接 | 插件作用域注入 `sleep / createEl / createDiv / createSpan / createFragment / activeDocument / activeWindow` |
| Excalidraw 命令全丢（40+ 条） | `metadataCache.getCachedFiles()` 返回 `TFile[]`，插件直接 `path.match(...)`；`app.hotkeyManager` 不存在，`registerCommands` 进 catch | 返回路径字符串；补 `app.hotkeyManager.addDefaultHotkeys` 等 |
| 插件列表里每个插件都显示全部视图类型 | `summary.views` 取的是全局注册表 | 改为只算该插件自己 `registerView` 的类型 |

回归：482 tests / 35 files 全绿；`tsc --noEmit` 0 错误；`oxlint src` 0 告警；`vite build` 通过；新增 4 条插件运行时集成测试（子组件加载、leaf 路径打开停靠视图、`getCachedFiles` 返回字符串、`hotkeyManager`）。

### AI Vault 原生集成 + 体验审计第一轮（0.5.1）

审计报告：`docs/体验审计-2026-12-26.md`（P0/P1/P2 分级 + 验收标准）。

**AI 面板三个 P0**
| 缺陷 | 根因 | 修法 |
|---|---|---|
| AI 面板塌到 214px、输入框掉到半屏 | 插件 styles.css 依赖 Obsidian core 的 `.view-content{height:100%}`；宿主 `.nf-plugin-view` 没有等价规则 | 在 `tokens.css` 按等价 specificity 补 `.nf-plugin-view .view-content{height:100%;flex:1;min-height:0}`，所有依赖 core 尺寸的插件统一生效 |
| 欢迎语显示 `undefined` | 宿主渲染器返回 `undefined` 时 `el.innerHTML=undefined` 变成字面文本 | `MarkdownRenderer.render` 对 `html` 做 `typeof==="string"` 兜底，回落 `fallbackRender` |
| Excalidraw 在打开 AI 面板时崩 `overrideObsidianFontSize` | 缺 1.5+ 全局 `mainDocument`；但它只能挂 globalThis，不能当函数参数（Excalidraw 自己顶层也声明 `mainDocument`） | 注入 `g.mainDocument/g.mainWindow`，不进 `evaluatePlugin` 参数表 |

**命令面板**
- 宿主核心命令（`editor:save-file` 等 9 条）此前被打「[插件]」前缀。核心命令打 `nfCore:true` 标记，`commands()` 只给真正插件命令加前缀。

**AI Vault 原生打包**
- 构建产物（`main.js`/`styles.css`/`manifest.json`）放 `src-tauri/resources/builtin-plugins/vault-agent/`，Tauri `bundle.resources` 随应用打包（+176KB）。
- Rust：`list_plugins(vault_root, builtin_dir)` 合并内置目录（用户同名优先）；`builtin_plugins_dir_cmd` 解析 resource 路径；`read_file` 在用户目录缺失时回落内置目录（防目录穿越）；`set_plugin_enabled`/`uninstall_plugin` 识别内置插件（启用状态存 `.obsidian/plugins/.builtin-enabled.json`，内置不可卸载）。
- UI：插件管理列表「内置」徽标 + 内置禁用删除；工具栏 Sparkles「AI 助手（内置）」按钮 + 命令面板首条「问 AI 助手（内置）」，都走插件自己的 `open-agent` 命令（正确处理右侧栏挂载时序）。
- `openView` 增加容器未挂载时的 rAF 重试，直接调用不再 `replaceChildren` 崩。

**体验打磨**
- 状态栏由 `已打开: /Users/ross/.../wk (6401 文件)` 改为 `已打开「wk」 · 6401 篇`。
- 首屏空状态改为带图标 + 平台正确快捷键（⌘O/⌘N/⌘P）的引导卡片。

| 检查项 | 结果 |
|---|---|
| 前端回归 | ✅ 483 tests / 35 files（新增 1 条内置插件加载测试） |
| Rust 回归 | ✅ 20 tests（新增 1 条 builtin 合并/默认启用/不可卸载/用户优先） |
| `tsc --noEmit` / `oxlint src` | ✅ 0 错误 / 0 告警 |
| `vite build` | ✅ 通过（警告为既有的 chunk 体积 / 动态导入，非本轮引入） |
| Chromium 实测（内置路径） | ✅ 隐藏用户目录的 vault-agent 后仍从内置目录加载、AI 面板撑满右侧栏、欢迎语正常、0 未捕获异常；工具栏按钮与直接 openView 都能打开；插件管理显示「内置」徽标；Excalidraw 恢复 `isReady` + 80 命令 |

**打包安装（0.5.1）**
- `tauri build --bundles app` → 14.23 MiB（较 0.5.0 的 14.02 增 +0.21 MiB，即内置插件 3 文件 176KB）。
- `/Applications/NoteForge.app` 内 `Contents/Resources/builtin-plugins/vault-agent/{main.js,styles.css,manifest.json}` 三文件齐全；前端 `index-Cw7yTsX7.js`。
- 启动截图 `installed-051.png`：新空状态「从一个想法开始」+ ⌘O/⌘N/⌘P、状态栏「已打开「wk」·5286 篇」、工具栏蓝色 Sparkles「AI 助手」按钮均在。
- 左侧图标条出现 `bot-message-square`（vault-agent ribbon）——证明内置插件在真实打包 App 里已从 `Contents/Resources/builtin-plugins` 成功加载。
- 安装版仍只做外壳验收：辅助功能权限未授予（`-25211`），无法脚本化点击应用内；面板打开行为由 harness（同一份前端构建 + 真实内置目录）验收。

### 体验审计 P1/P2 第二轮（0.5.1）

| 检查项 | 结果 |
|---|---|
| 工具栏瘦身 | ✅ 由 10 个图标减到 7 个（移除「返回上一页」「底部面板」，后者收进「…」菜单）；移除未使用的 `activeGroup` |
| 空状态可行动 | ✅ 从纯文字改为「＋ 新建笔记」（品牌色主按钮）+「快速打开…」两个可点击入口，快捷键仍按平台显示 |
| 暗色主题对比度 | ✅ `--nf-muted` `#9a9a9a`→`#b4b4b4`、`--nf-faint` `#777777`→`#929292`；Chromium 暗色截图确认次级文案清晰 |
| 插件错误常驻 | ✅ 状态栏新增 ⚠ 徽标（显示失败插件数，点击进插件管理），不再被下一条「就绪」冲掉；新增 2 条 `StatusBar.test.tsx` 测试 |
| 插件命令数实时化 | ✅ `list()` 按当前注册表刷新命令/视图数，Excalidraw 异步补注册的 80 条命令不再显示为 0 |
| 回归 | ✅ 485 tests / 36 files；`tsc --noEmit` 0 错误；`oxlint src` 0 告警；`vite build` 通过 |
| 打包安装 | ✅ 重建前端 `index-Crj0ZQJV.js` 并重装 `/Applications/NoteForge.app`，内置 `vault-agent` 三文件齐全，启动截图正常 |

### AI Vault 细节打磨（0.5.1 第四轮）

用户反馈：「打磨一下 AI Vault 的细节吧」。本轮聚焦内置 AI Vault 面板的视觉与交互一致度。

| 缺陷 | 根因 | 修法 |
|---|---|---|
| AI 面板欢迎语、输入框在暗色下无边框/亮度错 | 插件 styles.css 引用 Obsidian core 的 `--background-modifier-border` 等变量，宿主没有提供 | `tokens.css` 桥接 `--background-*`、`--text-*`、`--interactive-*`、`--font-ui-*`、`--radius-*` 等 26 个 Obsidian 变量 |
| 桥接变量只在亮色生效，暗色下仍是亮色值 | 变量挂在 `:root`，暗色主题块 `[data-nf-theme="dark"]` 未覆盖它们 | 选择器改为 `:root, [data-nf-theme="dark"]`，暗色块只额外覆盖 `--interactive-accent` / `--text-on-accent` |
| 暗色下「发送」按钮退化为浏览器默认灰底 | 插件依赖 Obsidian core 的 `button.mod-cta` 主按钮样式 | `tokens.css` 补 `button.mod-cta` 品牌色主按钮样式（含 hover / disabled） |
| 「就当前笔记 / 选中内容问 AI」入口总是按「整篇」处理 | `editorBridge.view` 从未赋值（`EditorPane` 挂载后没写回），App 读不到选区 | `EditorPane` 创建/销毁时同步 `editorBridge.view` |
| 右侧 AI 面板默认 380px 太窄，欢迎语频繁折行 | 默认宽度偏小 | `nf-rightdock-w` 默认 420px |
| 插件 Notice 遮住 24px 状态栏 | Notice 容器 `bottom:16px` | 抬到 `bottom:34px` 并加边框 |
| Excalidraw `active-leaf-change` 抛 `overrideObsidianFontSize` | 插件 async 监听器的 rejection 没被 `Events.trigger` 捕获 | `Events.trigger` 对 thenable 挂 `.then(undefined, …)` 兜底 |

**新增一等入口**
- 工具栏「…」菜单首项「就当前笔记 / 选中内容问 AI」，命令面板同步新增 `ask-ai-context`。
- 选中文本 ≤4000 字时带入引用块（`> …`）与 `[[笔记]]`；否则退化为「梳理当前笔记要点」。只预填输入框不自动发送，用户可补一句再回车。

| 检查项 | 结果 |
|---|---|
| 前端回归 | ✅ 487 tests / 37 files（新增 2 条：`askAi` 预填输入框 / `Events` 异步 rejection 兜底） |
| `tsc --noEmit` / `oxlint src` | ✅ 0 错误 / 0 告警 |
| Chromium 实测（真实 App harness） | ✅ 6 个已启用插件全加载、0 未捕获异常；「…」菜单首项点击后面板打开、输入框值 = `请分析下面这段内容（来自当前笔记 [[HCM跟HRM差别.md]]）：\n\n> 力资本管理（Human Capi\n\n`；暗色下欢迎语 `#b4b4b4`、正文 `#d4d4d4`、`--interactive-accent: #6cb2ff`、发送按钮品牌蓝 `rgb(37,99,235)`、停止按钮警示红 `rgb(239,106,106)` |

### HEIC 图片加载 + 首帧白屏修复（0.5.1 第五轮）

用户反馈：`![[IMG_20261117_102354.heic]]` 在即输即显里显示不出来。

| 缺陷 | 根因 | 修法 |
|---|---|---|
| HEIC 图片显示成原始文本 | 前端图片扩展名白名单只有 png/jpg/gif/svg/webp/bmp/ico，`![[x.heic]]` 被当成普通嵌入跳过 | `utils/renderable.ts` 新增 `IMAGE_EXTS`/`isImagePath` 单一来源，覆盖 heic/heif/avif/tif/tiff，livePreview / htmlAssets / Obsidian 图片视图统一引用 |
| 即使识别出来，`<img>` 仍不显示 | 后端 `read_file_data` 的 MIME 只有 5 种，HEIC 落到 `application/octet-stream` | 抽 `image_mime()`（大小写不敏感，补 bmp/ico/avif/heic/heif/tiff），新增 2 条 Rust 单测 |
| 不支持 HEIC 的引擎显示破图标 | 只写了 `onerror` 为空 | 解码失败收起 `<img>`，改为「📎 文件名」提示条，点击把光标放回源码行 |

**引擎实测**：WKWebView 原生可解码 HEIC（`file://` 与 `data:image/heic;base64` 均得 3072×4096）；Chromium 不能，故在 Chromium harness 里走提示条降级路径。
**数据完整性**：`makeImageSrcResolver` 返回 `data:image/heic;base64,…`，解码后 3475200 字节 ≈ 原文件 3475199 字节。

**顺带修复：冷启动白屏**
- 根因：`open_vault` 是同步 Tauri 命令，跑在主线程；首次访问 `~/Documents` 弹系统授权框，授权未点前主线程被 IPC 调用占住，窗口停在首帧之前。
- 修法：`open_vault` 改 `async` + `spawn_blocking`；前端自动打开上次 vault 延后 60ms，先画出空状态。
- 验收：重装后冷启动截图，窗口立刻显示完整界面（侧栏 1864 / 5288 篇笔记、即输即显表格正常），无白屏。

**顺带修复**：Obsidian 变量桥接里 `--interactive-accent` 浅色下映射到 `--nf-bg`（白色），插件选中态/进度条在浅色下不可见 → 改为品牌色；暗色保持 `#6cb2ff`，并补 `--icon-color*` / `--background-modifier-success` / `--size-4-*` 等变量。

| 检查项 | 结果 |
|---|---|
| 前端回归 | ✅ 489 tests / 37 files（新增 HEIC 渲染、解码失败降级 2 条） |
| Rust 回归 | ✅ 22 tests（新增 MIME 映射 2 条） |
| `tsc --noEmit` / `oxlint src` | ✅ 0 错误 / 0 告警 |

### 鸿蒙中文路径 + 原地重命名 + 搜索左对齐 + 三档布局（0.5.1 第六轮）

用户反馈：手机新建/重命名中文文件夹或笔记时有问题；搜索结果文件名看起来不对齐；顶部工具栏占空间；折叠屏/X5/X6 布局需按新设计稿适配。

| 缺陷 | 根因 | 修法 |
|---|---|---|
| 中文文件夹「＋ 文件夹」静默失败 | `create_folder` / `delete_entry` 在桌面 Tauri `main.rs` 有实现，但鸿蒙 `crates/nf-ohos/src/lib.rs` dispatch 完全缺失 | `nf-vault` 新增 `make_dir()` / `delete_entry()`（均经 `resolve_in_vault` 防逃逸），鸿蒙 dispatch 补齐两个分支并清理 `metas` 索引 |
| 空文件夹建了却“看不见” | `FileTree.buildTree` 原先只从可见文件反推目录，空目录全部被过滤 | 先把后端返回的全部 `is_dir` 节点纳入树，再挂文件；排序与目录优先逻辑统一 |
| 中文文件名没写 `.md` 被当附件 | 新建笔记直接用输入文本当路径，未补扩展名 | `utils/vaultPath.ts` 新增 `ensureNoteFileName` / `isValidEntryName` / `remapVaultPath`，纯中文标题自动补 `.md` |
| 中文目录改名后旧标签自动保存重建旧目录 | 改名只改了磁盘，标签页/缓存/索引仍指向旧路径 | `LayoutState` 新增 `RENAME_PATH`，App 同步重映射标签、`contentCache`、html/base/plugin 视图与待跳转锚点；鸿蒙 dispatch 同步迁移 `metas` 子路径；改名/移动前先 `flushActiveSave` |
| 中文输入法回车误提交文件名 | `uiPrompt` 与原地编辑只检查 `isComposing` | 同时检查 `compositionstart/end` 标记与 `keyCode === 229` |
| 重命名弹窗在手机上难用 | 原实现是 `uiPrompt` 弹窗，中文输入与焦点体验差 | 改为文件树内原地编辑 `InlineRename`：双击 / 长按 / F2 / 右键「重命名」进入，自动隐藏 `.md` 只露标题，回车或键盘「完成」保存，Esc 或失焦取消；中文输入法组合期间不提交 |
| `.noteforge` 配置目录显示在手机文件树 | 鸿蒙 `Session::tree()` 未过滤 `.noteforge` | `is_ignored` 显式排除 `.noteforge`（并保留 `.nf-trash` 精确匹配，不放宽成前缀以免误伤正常目录） |
| 搜索结果文件名右对齐 | `.nf-popover-item` 全局 `justify-content: space-between` 把图标和文字推到两端；`SearchPanel` 摘要又排在文件名右侧 | `tokens.css` 默认改 `flex-start`（快捷键菜单项单独保留 `space-between`）；`QuickSwitcher` 文件名紧跟图标；`SearchPanel` 文件名独占一行左对齐、摘要分行 |
| 折叠屏展开/旋转掉回旧桌面 UI | `IS_COMPACT` 是模块加载时计算一次的常量 | `utils/platform.ts` 新增 `tierForWidth` 三档（`<720` compact / `720–1023` medium / `≥1024` expanded），`useLayoutTier` 实时监听 resize/方向变化并写 `<html data-nf-tier>`；X5≈768、X6≈820 两栏，Mate XT≈1024、MatePad≈1100 三栏 |
| 安全区硬编码 50px 在折叠屏/横屏不对 | ArkWeb `env(safe-area-inset-*)` 返回 0 | `Index.ets` 用 `window.getLastWindow(...).getWindowAvoidArea()` + `display.getDefaultDisplaySync().densityPixels` 动态写 `--nf-safe-t/b`（注：当前 SDK 无 `getLastWindowSync`，ArkTS 严格模式不允许 `any`） |
| 手机抽屉过宽 | 86vw | `clamp(240px, 66vw, 360px)`（60–70% 区间） |
| 附件 URL 中文/#/? 截断 | `convertFileSrc` 用 `encodeURI` | 逐段 `encodeURIComponent` 后拼接 `/` |

**真伪机验证（HUAWEI LMR-AL00，1276×2848，density≈3.25）**：
- 单行顶栏、66vw 抽屉、Joplin 青绿 FAB、⋯ 面板、动态安全区避让截图确认；
- 原地重命名：右键「重命名」→ 行内输入框只显示「你好呀」→ 输入 `Renamed` → 点键盘「完成」→ 列表与顶部标题同步变为 `Renamed.md`，Toast 显示 `已重命名: 你好呀.md → Renamed.md`；
- 失焦取消：进入原地编辑后点抽屉外空白，抽屉收起、键盘收起，文件名保持不变；
- 快速切换与全局搜索：中文文件名 `侧卧.md`、`新目录/测试改名字.md` 全部紧跟图标左对齐；
- 抽屉不再显示 `.noteforge`；欢迎笔记的即输即显表格与代码块渲染正常。

**hdc 坐标换算备忘**：截图 1276×2848 与 `uinput -M -m x y` 使用同一物理坐标系；屏幕查看器缩放显示时会造成误点，务必按 1276×2848 计算（例如抽屉文件行 y≈958，右键菜单「重命名」≈(460,1075)，软键盘「完成」≈(1150,2470)）。

| 检查项 | 结果 |
|---|---|
| 前端回归 | ✅ 517 tests / 43 files（新增 vaultPath 4、LayoutState 2、platform 4、FileTree 原地重命名 5、SearchPanel 1、QuickSwitcher 1、uiDialog 中文 IME 1） |
| Rust 回归 | ✅ 22 tests（nf-vault 15 + nf-ohos 7，含中文目录/笔记全链路 dispatch 端到端测试） |
| `tsc --noEmit -p tsconfig.app.json` | ✅ 0 错误 |
| HAP 构建与安装 | ✅ 6.2M，已安装到手机并逐项截图验证 |
| GitHub Actions | 已触发 `Release` workflow（run `51958105667`，三平台打包进行中，用户要求不等待） |
| 文档与版本 | 中英文 README 同步至 `0.5.1`；`src-tauri/tauri.conf.json`、`ohos/AppScope/app.json5`、`ohos/entry/oh-package.json5` 均为 `0.5.1` |
