# NoteForge 0.5.1

[English](README.en.md)

## 目标

Obsidian 用起来很舒服，但是太大了——不仅安装包大，启动也慢、运行时资源占用高。NoteForge 是用 Rust 实现的本地优先（local-first）Markdown 知识管理桌面应用，追求 Obsidian 的核心体验，而不是它的体积。

**数据主权 | 快速启动 | 可扩展 | 安全 | 全平台**

当前版本 **0.5.1**：桌面端（macOS / Windows / Linux）、HarmonyOS NEXT 手机/折叠屏/平板、Obsidian 插件兼容、即输即显表格与 AI Vault 内置集成。

## 特性

- **CM6 即输即显（Live Preview）**：CodeMirror 6 装饰式渲染——非光标行隐藏语法标记、光标行回显源码（Typora / MarkText 风格，IME 稳定、低资源占用）
- **Typora 式所见即所得表格**：始终显示表格外观（无 `| --- |` 与管道符），点击单元格即可直接打字/中文输入，Tab/Enter 格间导航，增删行列、对齐与列宽拖拽、撤销与复制粘贴均可用
- **四种编辑模式**：源码 / 预览 / 分栏 / 即输即显，切换不丢撤销栈
- **原地重命名（无弹窗）**：双击 / 长按 / F2 / 右键「重命名」直接在文件树行内改标题，自动保留 `.md` 扩展名；中文输入法确认词不会误提交，失焦即取消
- **搜索左对齐**：全局搜索与快速切换的文件名始终左对齐、摘要分行显示
- **Wikilink 双链**：`[[链接|别名]]` 胶囊渲染 + 自动补全 + 跳转导航 + 图谱视图
- **图片嵌入与粘贴**：`![[图片.png]]` 与标准 `![](图片.png)` 均可内联预览；支持 png/jpg/gif/svg/webp/bmp/avif 与 iPhone 默认的 **HEIC/HEIF**（macOS 原生解码）；粘贴/拖拽自动存入附件目录，插入方式可配置
- **编辑效率**：16 组格式快捷键、列表续行、自动配对、2 秒自动保存（原子写）
- **底部面板**：搜索 / 大纲 / 标签三页签，Ctrl+J 开合，高度可拖拽并持久化（对标 Zed 的 dock 模型）
- **统一快捷键**：菜单、命令面板、键盘绑定同源于 `commands.ts`，改键位只改一处
- **状态栏信息**：光标行列、选区字数、当前视图模式与两个沉浸开关同栏可见
- **亮 / 暗主题**：语义设计令牌（`--nf-*`）单点切换，状态色按 WCAG AA 校过对比度
- **Nextcloud 加密镜像同步**：vault 与 Nextcloud 目录 1:1 镜像，四象限增量，冲突双版本保留，双侧回收站防误删；内容 AES-256-GCM 加密后上传，服务器只存密文
- **大 Vault 优化**：SHA256 去重 → 缓存文件树 → 内存常驻 vault
- **源码语法高亮**：wikilink / 标题 / 加粗 / 代码着色 + 行号
- **Markdown 渲染**：comrak + GFM 扩展（渲染单一准绳）
- **Obsidian 插件兼容**：直接使用官方市场的插件（装在 `.obsidian/plugins/`，与 Obsidian 共用同一目录与 `data.json`）；内置插件市场可搜索并一键安装；插件命令、视图、设置页全部接入宿主 UI
- **HarmonyOS NEXT 原生适配**：手机单行顶栏 + 文件抽屉 + 底部动作面板，折叠屏/平板三档自适应布局，动态安全区避让，Joplin 青绿配色与 NF 分层图标
- **中文路径全链路**：中文文件夹/笔记的创建、读取、重命名、移动、删除、搜索与附件编码均原生支持

**截至 2026-12-01**：对官方市场按下载量分层抽样的 121 个真实插件——**78 个完全可用**、19 个视图出错、3 个设置页出错、4 个仅加载、17 个失败。兼容层与 Obsidian 共用同一份产物（`dist-harness/obsidian-shim.mjs`），逐插件独立进程、180s 硬杀，覆盖 require / 求值 / 构造 / onload / 视图创建 五个阶段。明细见下方「Obsidian 插件兼容性」。

## 安装

版本 **0.5.1** 的正式安装包由 GitHub Actions 生成（推送 `v*` 标签自动发布，或在 Actions 页面手动触发 `Release` / `Manual Package`）。各平台产物在对应 Action run 的 Artifacts 中下载：

| 平台 | 产物 | 安装 / 运行 |
|---|---|---|
| macOS (Apple Silicon) | `.app` / `.dmg` | 拖入「应用程序」或挂载 `.dmg` |
| Windows | `.exe` (NSIS) / `.msi` | 双击安装 |
| Debian / Ubuntu | `NoteForge_0.5.1_amd64.deb` | `sudo apt install ./NoteForge_0.5.1_amd64.deb` |
| Manjaro / Arch | `pkg/manjaro/noteforge-0.5.1-1-x86_64.pkg.tar.zst` | `sudo pacman -U noteforge-0.5.1-1-x86_64.pkg.tar.zst` |
| 任意发行版（免安装） | `NoteForge_0.5.1_amd64.AppImage` | `chmod +x NoteForge_0.5.1_amd64.AppImage && ./NoteForge_0.5.1_amd64.AppImage` |
| HarmonyOS NEXT | `entry-default-signed.hap` | 见下方「HarmonyOS NEXT（鸿蒙版）」 |

桌面安装内容：应用 `noteforge`、CLI `nf-app` / `nf-vaultgen`、桌面入口与图标。同版本号重复 `pacman -U` 会提示 `reinstall?`，确认即覆盖安装；卸载 `sudo pacman -Rns noteforge`。
产物自行构建见下方「快速构建」，Arch 包由 `pkg/manjaro/PKGBUILD` 生成。

## 图片插入与渲染设置

对标 Obsidian「文件与链接」，可在 **设置** 中配置。**默认值与旧行为逐字节一致**，改配置无需重建（加载方式除外）：

| 设置 | 默认 | 可选 |
|---|---|---|
| 图片链接样式 | Wiki 双链 `![[…]]` | Markdown `![](…)` |
| 链接路径写法 | 完整路径 `attachments/2026-10/x.png` | 相对当前笔记 `../attachments/…` · 仅文件名 `x.png`（vault 内唯一时） |
| 附件目录 | `attachments` | 任意 vault 相对目录 |
| 附件按月份分目录 | 开（`YYYY-MM/`） | 关 |
| 图片文件名 | 时间戳 `YYYYMMDDHHmmss` | 序号 `img-<epoch>-<n>` |
| 粘贴转 WebP | 关 | 开（仅 png/jpg/bmp；不动 svg/gif/ico） |
| 图片加载方式 | 内嵌 Data URL | 资源协议 `asset://`（需重构建生效） |

> `asset://` 模式需在 `tauri.conf.json` 启用 `assetProtocol`（`scope` 留空），并给 `tauri` 依赖加 `protocol-asset` feature；CSP `img-src` 放行 `http://asset.localhost`。**静态授权不再覆盖全盘**：应用打开 vault 时通过 `asset_protocol_scope().allow_directory(vault, true)` 只授权当前 vault 目录（含本会话已打开过的 vault），配置文件里的 `scope: ["**"]` 已移除。

## 架构

```
crates/
├── nf-core/        # 核心类型定义（NoteMeta, Link, VaultConfig）
├── nf-vault/       # 文件系统操作（原子读写）
├── nf-render/      # Markdown → HTML（comrak）
├── nf-markdown/    # Markdown 元数据解析（frontmatter, links, tags）
├── nf-index/       # 全文搜索索引 + 块引用 ID
├── nf-graph/       # 知识图谱（力导向布局）
├── nf-vaultgen/    # 测试 vault 生成器（11 种 profile，68 测试）
├── nf-workspace/   # 多 vault workspace
├── nf-sync/        # Nextcloud 镜像同步（filter + merge3 + conflict + purge + AES）
├── nf-crypto/      # AES-256-GCM + Argon2id
├── nf-app/         # 纯 CLI 版本
├── nf-ohos/        # HarmonyOS NAPI 宿主核心（JSON in/out，复用 nf-* crate）
src-tauri/          # Tauri 2 应用（含 sync_cmd.rs 同步命令）
frontend/           # React 前端（Vite + TSX + CodeMirror 6）
├── src/styles/       # tokens.css（设计令牌：明暗两套语义色）+ global.css
├── src/commands.ts   # 快捷键 / 命令 / 菜单的单一真源（HOTKEYS 表）
├── src/appMenus.ts   # 菜单数据（纯函数，动作由上下文注入）
├── src/hooks/        # useEditorCursor 等
├── src/utils/        # layout、htmlAssets、renderable、platform（三档布局）、vaultPath（中文路径）、uiDialog
└── src/editor/       # livePreview / extensions（含 LP_PALETTE 调色板表）/ highlight
ohos/               # HarmonyOS NEXT 宿主（ArkTS + shim + 签名与构建脚本）
docs/               # mobile-ui-prototype.html（手机/折叠屏/平板 UI 设计稿）等
```

## 快速构建

```bash
# 依赖
#   macOS：Xcode Command Line Tools（自带 clang / otool / ar）
#   Linux：libxkbcommon fontconfig libgl webkit2gtk-4.1

# 前端
cd frontend && npm install && npm run build

# Tauri 应用（必须用 tauri-cli：它会注入 custom-protocol 特性，
# 否则产物会去连 vite devUrl，真机打开是空白）
# Linux 产物：target/release/bundle/{deb,appimage}/；macOS 用 --bundles app
node frontend/node_modules/@tauri-apps/cli/tauri.js build --bundles deb,appimage

# 运行（开发模式，需先 npm run dev 起 vite）
node frontend/node_modules/@tauri-apps/cli/tauri.js dev
```

> `@tauri-apps/api` / `plugin-*` 的 npm 版本必须与 `Cargo.lock` 中同名 crate 的 minor 一致，
> 否则 tauri-cli 直接拒绝构建（`Found version mismatched Tauri packages`）。

### 仅 CLI 版本

```bash
cargo run --bin nf-app -- --help
```

## 测试

```bash
# 全部 workspace 测试（含 nf-sync 23 项）
cargo test --workspace

# 特定 crate
cargo test -p nf-sync

# 前端：类型检查 / 单测 / lint
cd frontend && npx tsc -b
cd frontend && npm test        # vitest：517 项 / 43 文件
cd frontend && npm run lint    # oxlint：当前 0 警告
```

验证记录（每轮改动的实测结果、已知限制）见 [docs/verification-log.md](docs/verification-log.md)。

## Obsidian 插件兼容性

对官方市场按下载量分层抽样的 121 个真实插件，用应用侧同一份兼容层代码（构建为 `dist-harness/obsidian-shim.mjs`）在 Node+jsdom 中执行产物，逐插件独立进程、180s 硬杀，覆盖 require / 求值 / 构造 / onload / 视图创建 五个阶段。

<!-- compat:begin -->

**最新结果（2026-12-01）**：

| 判定 | 数量 |
| --- | ---: |
| ✅ 完全可用 | 78 |
| ⚠️ 可用但视图出错 | 19 |
| ⚠️ 可用但设置页出错 | 3 |
| 🟡 仅加载 | 4 |
| 📦 产物不可达 | 0 |
| ❌ 失败 | 17 |
| **合计** | **121** |

### 完全可用插件清单（78 个，按功能分类）

**📊 数据视图**：Dataview、Dataview Autocompletion、Dataview Publisher、Dataview Serializer、Dataview to Properties、Dataview Toggle、Projects Plus、Smart Connections Visualizer

**⚡ 模板与自动化**：Auto Note Mover、Auto Template Trigger、Default Template、From Template、Hotkeys for templates、Macros、QuickAdd、YouTube Template

**✏️ 编辑写作**：Better Word Count、Editing Toolbar、Linter、Markdown Formatting Assistant、Novel word count、Prettier Format、Text Format

**🗺 导航与大纲**：Auto Link Title、Consistent Attachments and Links、Custom File Explorer sorting、File Explorer Note Count、Find orphaned files and broken links、Outliner、Quick Explorer

**📈 图表与白板**：Advanced Canvas、Charts、Charts View、Diagrams、Enhancing Mindmap、Excalidraw、Mindmap NextGen、Simple CanvaSearch

**🤖 AI 与智能体**：AI Providers、ChatGPT MD、ExcaliBrain、Karpathy LLM Wiki、Smart Second Brain、Typing Assistant、Vault Agent

**🎨 样式与外观**：Code Styler、Colored Tags Wrangler、Colored Text、File Color、File Hider、Hider、Minimal Theme Settings

**🖼 媒体与附件**：Better Export PDF、Clear Unused Images、Image Converter、Image in Editor、Mousewheel Image zoom、Paste image rename

**🗂 整理与归档**：Auto Archive、Auto File Organizer、Folder Note、Folder notes、Note archiver、Settings Sidebar Organizer

**🔄 同步与集成**：Actions URI、Advanced URI、Google Drive Sync、Self-hosted LiveSync

**✅ 任务与待办**：TaskNotes、Tasks、Todoist Sync

**📅 日历与日记**：Heatmap Calendar、Periodic Notes、Reminder

**🧩 其他**：Advanced Tables、BRAT、Homepage、Importer

<!-- compat:end -->

复跑说明（2026-12-01）：完全可用数从 71 升到 78，但**兼容层这两轮没有功能性改动** —— 涨的 7 个插件此前都被判 `fail-harness`（harness 子进程超时/异常退出）：ChatGPT MD、Importer、Outliner、Reminder、Simple CanvaSearch、TaskNotes、Mindmap NextGen；另有 calendar-bases、local-gpt 从 `fail-harness` 变为「仅加载」。也就是说这个数字对 harness 的机器负载敏感，跨轮次 ±1~2 属正常抖动（本轮两次复跑分别是 77 和 78）。上表与清单由 `frontend/scripts/compat/gen-readme-compat.mjs` 从 `compat-results.json` 自动生成，不要手改。

## 架构要点

### 同步拆分

nf-sync 的 `mirror` 模块按单一职责拆成 6 个独立文件，`mod.rs` 只做编排：

| 模块 | 职责 |
|---|---|
| `filter.rs` | 文件 / 目录过滤（扩展名、黑名单、隐藏文件、懒同步附件） |
| `diff.rs` | 四象限 diff：本地 vs 基线 × 远端 vs 基线 → ActionPlan |
| `merge.rs` | 三向合并（LCS DP，上限 4M） |
| `conflict.rs` | 冲突策略决策 + MassDeleteGuard 断路器 |
| `base_store.rs` | 合并基线持久化（`.noteforge/bases/<rel>`） |
| `purge.rs` | 因扩展名被排除的远端文件清理 |

### 加密层

AES-256-GCM 对 vault 内容加密后再上传，salt 发布在远端 `nf-sync-meta.json` 供密钥派生。服务器只存密文，与 Nextcloud 插件兼容。

## 技术栈

| 层 | 技术 |
|---|---|
| 桌面框架 | Tauri 2.13（`Cargo.lock` 锁定，含 GHSA-w28w-mhc8-qvjv 修复） |
| 前端 | React 19 + TypeScript + Vite |
| 编辑器 | CodeMirror 6（装饰式 Live Preview） |
| Markdown | comrak (Rust) — GFM 扩展 |
| 同步 | WebDAV（Nextcloud）+ AES-256-GCM |
| 插件 | Obsidian 插件 JS 兼容层（`obsidian-shim.mjs`） |
| 元数据 | redb（嵌入式 KV） |
| 图算法 | 力导向布局 |
| 设计令牌 | CSS 变量语义层（`--nf-*`），亮/暗只换一组变量 |

## HarmonyOS NEXT（鸿蒙版）

参考 Joplin 的 ArkWeb + 原生桥思路，同一套 React 前端与 Rust 核心复用到鸿蒙：

| 层 | 实现 |
|---|---|
| 宿主 | ArkTS `EntryAbility` + `Web`（`resource://rawfile/web/index.html`） |
| 桥接 | `javaScriptProxy("nfNative")` → `NativeBridge` → `libnf_ohos.so`（NAPI，JSON in/out） |
| 核心 | `crates/nf-ohos` 复用 `nf-core/nf-vault/nf-markdown/nf-render/nf-graph`，零 Tauri 依赖 |
| 前端产物 | `vite-plugin-singlefile` 单文件内联（ArkWeb 的 `resource://` 不支持 fetch 与外部 ES module） |
| 布局 | 三档自适应（`useLayoutTier` + `platform.css`）：手机/合盖 `<720vp` 单行顶栏 + 66vw 抽屉、折叠屏展开 `720–1023vp` 两栏、三折/平板 `≥1024vp` 三栏；ArkTS 按真实避让区动态注入 `--nf-safe-t/b` |
| 交互 | 单行顶栏 + 右下角悬浮 `＋` 新建笔记、文件抽屉内 `＋ 文件夹`、底部 `⋯` 动作面板、原地重命名、应用内对话框（ArkWeb 不支持 `window.prompt`） |
| 数据 | 应用沙箱 `filesDir/vault/`，首次启动自动预置欢迎笔记，无权限弹窗；中文目录/文件名全链路 UTF-8 安全，`convertFileSrc` 逐段编码 |
| 配色与图标 | Joplin 青绿 `#0A584F` + 橙 `#F6AB4F`，NF 分层图标 |

构建与安装（需 DevEco Studio 6 / SDK API 26，先运行 `ohos/scripts/sign-setup.sh` 配置调试签名）：

```bash
cd ohos
./scripts/build.sh     # Rust 交叉编译 → 前端单文件 → hvigor 签名 HAP
./scripts/run.sh       # 安装到已连接设备/模拟器并启动
```

产物：`ohos/entry/build/default/outputs/default/entry-default-signed.hap`（约 6.2MB）。

## License

Apache-2.0 OR MIT
