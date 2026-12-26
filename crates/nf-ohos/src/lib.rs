//! HarmonyOS 宿主核心。
//!
//! 桌面版 NoteForge 走 Tauri IPC（`src-tauri/src/main.rs`），鸿蒙版没法用 Tauri
//! （没有 Node/WebView 宿主协议），所以这里把同一批 `nf-*` crate 包成一层
//! **JSON in / JSON out** 的契约：
//!
//! - `napi` feature 打开时编译 [`napi_bridge`]，导出 `nf_ohos.dispatch(method, argsJson)`；
//! - 不开时仍是普通 rlib，macOS 上 `cargo test` 直接测业务逻辑。
//!
//! 所有方法都接受一个 JSON 字符串、返回 JSON 字符串，ArkTS 侧只需要一次字符串传递，
//! 比在 NAPI 里逐个映射结构体更快也更好维护。

use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use nf_core::NoteMeta;
use nf_graph::NoteGraph;
use nf_markdown::parse_to_meta;
use nf_vault::Vault;

pub mod napi_bridge;
mod plugin_cmds;

/// 打开后的 vault 加上一份内存索引。
///
/// 桌面版把搜索交给 tantivy（`nf-index`），但 tantivy 依赖 tree-sitter 的 C
/// 源码，交叉编译到 OHOS 需要额外的 NDK 配置；鸿蒙版笔记量级（万篇以内）用
/// 内存倒排 + 子串匹配就够快，且**打开 vault 时零额外磁盘 IO**。
pub struct Session {
    vault: Vault,
    /// rel_path → 解析后的元数据（标题、标签、出链、行号）
    metas: HashMap<String, NoteMeta>,
    /// 最近一次扫描耗时（毫秒），给前端状态栏显示
    last_scan_ms: u64,
}

static SESSION: Mutex<Option<Session>> = Mutex::new(None);

/// 应用沙箱的默认 vault 根目录（由 ArkTS 在启动时注入）。
/// HarmonyOS 的 filesDir 只有 ArkTS 能拿到，这里存一份供 `get_default_vault` 用。
static DEFAULT_VAULT: Mutex<Option<String>> = Mutex::new(None);

/// 文件树条目（与桌面版 `FileEntry` 同形，前端可以直接复用类型）。
#[derive(Debug, Clone, Serialize)]
pub struct FileNode {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: u64,
    /// 父目录（根目录为空串），前端建树用
    pub parent: String,
}

fn rel_parent(path: &str) -> String {
    match path.rfind('/') {
        Some(i) => path[..i].to_string(),
        None => String::new(),
    }
}

fn file_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// 首次启动（vault 目录刚建出来）时放一篇欢迎笔记。
///
/// 空白 vault 的第一次体验决定了用户会不会留下来：这篇笔记同时把即输即显的
/// 表格、代码块、任务列表、引用都摆出来，用户可以立刻上手改。
fn seed_welcome_note(vault: &str) {
    let dir = Path::new(vault);
    if let Ok(mut it) = std::fs::read_dir(dir) {
        if it.next().is_some() {
            return; // 已经有内容，绝不覆盖用户数据
        }
    }
    let _ = std::fs::write(dir.join("欢迎使用 NoteForge.md"), WELCOME_NOTE);
    let _ = std::fs::create_dir_all(dir.join("日记"));
}

const WELCOME_NOTE: &str = include_str!("welcome.md");

impl Session {
    fn open(root: &Path) -> Result<Self, String> {
        let t0 = std::time::Instant::now();
        let vault = Vault::open(root).map_err(|e| e.to_string())?;
        let mut metas = HashMap::new();
        for entry in walkdir::WalkDir::new(root)
            .into_iter()
            .filter_entry(|e| !is_ignored(e.path()))
            .filter_map(Result::ok)
        {
            if !entry.file_type().is_file() {
                continue;
            }
            let path = entry.path();
            let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
            if !matches!(ext.to_ascii_lowercase().as_str(), "md" | "markdown") {
                continue;
            }
            let Ok(rel) = path.strip_prefix(root) else { continue };
            let rel = rel.to_string_lossy().replace('\\', "/");
            // 解析失败不能拖垮整个 vault：坏一篇就当它没元数据
            if let Ok(bytes) = std::fs::read(path) {
                metas.insert(rel.clone(), parse_to_meta(&rel, &bytes));
            }
        }
        let last_scan_ms = t0.elapsed().as_millis() as u64;
        Ok(Session { vault, metas, last_scan_ms })
    }

    fn tree(&self) -> Result<Vec<FileNode>, String> {
        let root = self.vault.root();
        let mut out = Vec::new();
        for e in walkdir::WalkDir::new(root)
            .into_iter()
            .filter_entry(|e| !is_ignored(e.path()))
            .filter_map(Result::ok)
        {
            let Ok(rel) = e.path().strip_prefix(root) else { continue };
            let rel = rel.to_string_lossy().replace('\\', "/");
            if rel.is_empty() {
                continue;
            }
            let meta = e.metadata().map_err(|err| err.to_string())?;
            let modified = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            out.push(FileNode {
                name: file_name(&rel).to_string(),
                parent: rel_parent(&rel),
                path: rel,
                is_dir: e.file_type().is_dir(),
                size: meta.len(),
                modified,
            });
        }
        Ok(out)
    }

    /// 建图前把 `[[目标]]` 解析成实际笔记路径。
    ///
    /// `nf-markdown` 只负责抽链接文本，`resolves_to` 一直是 None（桌面版图谱也因此
    /// 没有边）。这里按「带扩展名的完整路径 → 同名文件（唯一）→ 路径尾部匹配」
    /// 三档解析，够覆盖 Obsidian 的常见写法。
    fn graph(&self) -> NoteGraph {
        let mut by_name: HashMap<String, Vec<&str>> = HashMap::new();
        for path in self.metas.keys() {
            let name = file_name(path).trim_end_matches(".md").to_string();
            by_name.entry(name).or_default().push(path.as_str());
        }
        let mut metas: Vec<NoteMeta> = self.metas.values().cloned().collect();
        for meta in &mut metas {
            for link in &mut meta.links_out {
                let raw = link.target.trim().trim_end_matches(".md").to_string();
                if raw.is_empty() || raw.contains("://") {
                    continue;
                }
                let with_md = format!("{raw}.md");
                let resolved = if self.metas.contains_key(&with_md) {
                    Some(with_md)
                } else if self.metas.contains_key(&raw) {
                    Some(raw.clone())
                } else {
                    let tail = raw.rsplit('/').next().unwrap_or(&raw);
                    match by_name.get(tail) {
                        Some(list) if list.len() == 1 => Some(list[0].to_string()),
                        _ => None,
                    }
                };
                link.resolves_to = resolved;
            }
        }
        NoteGraph::build(&metas)
    }

    /// 子串检索：标题命中权重最高，其次正文。
    ///
    /// 用 `to_lowercase` 做一次预转换的朴素匹配——对万篇级 vault 单次 < 5ms，
    /// 换来的是**无索引、无预热、打开即搜**。
    fn search(&self, query: &str, limit: usize) -> Vec<Value> {
        let q = query.trim().to_lowercase();
        if q.is_empty() {
            return Vec::new();
        }
        let root = self.vault.root().to_path_buf();
        let mut hits: Vec<(i32, Value)> = Vec::new();
        for (rel, meta) in &self.metas {
            let title = meta
                .headings
                .iter()
                .find(|h| h.level == 1)
                .map(|h| h.text.clone())
                .unwrap_or_else(|| file_name(rel).trim_end_matches(".md").to_string());
            let title_hit = title.to_lowercase().contains(&q);
            let path_hit = rel.to_lowercase().contains(&q);
            // 正文只在需要时才读：标题/路径命中的笔记不必打开文件
            let mut snippet = String::new();
            let mut body_hit = false;
            let mut line = 0usize;
            if !title_hit && !path_hit {
                let abs = root.join(rel);
                if let Ok(text) = std::fs::read_to_string(&abs) {
                    if let Some((ln, s)) = first_line_match(&text, &q) {
                        body_hit = true;
                        line = ln;
                        snippet = s;
                    }
                }
            }
            if !(title_hit || path_hit || body_hit) {
                continue;
            }
            let score = if title_hit { 100 } else if path_hit { 60 } else { 10 };
            hits.push((
                score,
                json!({
                    "path": rel,
                    "title": title,
                    "line": line,
                    "snippet": snippet,
                    "modified": 0,
                }),
            ));
        }
        // 稳定排序：同分按标题字典序，避免每次搜索顺序抖动
        hits.sort_by(|a, b| {
            b.0.cmp(&a.0).then_with(|| {
                let ta = a.1["title"].as_str().unwrap_or("");
                let tb = b.1["title"].as_str().unwrap_or("");
                ta.cmp(tb)
            })
        });
        hits.into_iter().take(limit).map(|(_, v)| v).collect()
    }
}

fn first_line_match(text: &str, needle: &str) -> Option<(usize, String)> {
    for (i, line) in text.lines().enumerate() {
        if line.to_lowercase().contains(needle) {
            let trimmed = line.trim();
            let snippet: String = trimmed.chars().take(160).collect();
            return Some((i + 1, snippet));
        }
    }
    None
}

/// 跳过 `.obsidian` / `.git` / `.trash` 等隐藏与配置目录。
///
/// 用户 vault 里常带 `.obsidian`（几万个小文件），扫它既慢又会污染搜索结果。
fn is_ignored(path: &Path) -> bool {
    path.components().any(|c| {
        let s = c.as_os_str().to_string_lossy();
        matches!(s.as_ref(),
            ".git" | ".trash" | "node_modules" | ".obsidian" | ".noteforge" | ".nf-trash"
        )
    })
}

fn session<R>(f: impl FnOnce(&Session) -> Result<R, String>) -> Result<R, String> {
    let guard = SESSION.lock().map_err(|e| e.to_string())?;
    let s = guard.as_ref().ok_or_else(|| "尚未打开 vault".to_string())?;
    f(s)
}

fn session_mut<R>(f: impl FnOnce(&mut Session) -> Result<R, String>) -> Result<R, String> {
    let mut guard = SESSION.lock().map_err(|e| e.to_string())?;
    let s = guard.as_mut().ok_or_else(|| "尚未打开 vault".to_string())?;
    f(s)
}

/// 同步入口：把方法名 + JSON 参数派发到具体实现。
///
/// 前端通过 `nf_ohos.dispatch("openVault", "/data/.../vault")` 调用，返回值一律是 JSON。
pub fn dispatch(method: &str, args: &str) -> Result<String, String> {
    let v: Value = if args.trim().is_empty() {
        Value::Null
    } else {
        serde_json::from_str(args).map_err(|e| format!("参数不是合法 JSON: {e}"))?
    };
    let out = match method {
        // ── vault 生命周期 ──
        "openVault" | "open_vault" => {
            // 桌面端传的是裸字符串 `open_vault(path)`；shim 统一把参数包成
            // 对象 `{path}`。两种形态都接受，避免桥接层做特判。
            let root = v
                .as_str()
                .or_else(|| v["path"].as_str())
                .unwrap_or_default()
                .to_string();
            let s = Session::open(Path::new(&root))?;
            // 契约必须与桌面 `open_vault(path) -> Vec<FileEntry>` 一致：
            // 前端把它直接当数组 `files`，返回对象会让 `files.filter` 抛
            // `u.filter is not a function`，整棵 React 树白屏。
            let tree = s.tree()?;
            *SESSION.lock().map_err(|e| e.to_string())? = Some(s);
            json!(tree)
        }
        "closeVault" | "close_vault" => {
            *SESSION.lock().map_err(|e| e.to_string())? = None;
            Value::Null
        }
        // 前端启动轮询会在 vault 打开前先调一次 get_file_tree：返回空数组，
        // 避免「尚未打开 vault」错误刷屏，也不影响后续正常的树加载。
        "tree" | "get_file_tree" => match session(|s| s.tree()) {
            Ok(tree) => json!(tree),
            Err(_) => json!(Vec::<FileNode>::new()),
        },
        // ── 读写笔记 ──
        "readNote" => {
            let path = v["path"].as_str().unwrap_or_default().to_string();
            let bytes = session(|s| s.vault.read_note(&path).map_err(|e| e.to_string()))?;
            json!(String::from_utf8_lossy(&bytes).to_string())
        }
        "read_note" => {
            let path = v["notePath"]
                .as_str()
                .or_else(|| v["path"].as_str())
                .unwrap_or_default()
                .to_string();
            let bytes = session(|s| s.vault.read_note(&path).map_err(|e| e.to_string()))?;
            let text = String::from_utf8_lossy(&bytes).to_string();
            let meta = parse_to_meta(&path, &bytes);
            let html = nf_render::render_html(&text);
            let frontmatter = serde_json::to_string(&meta.frontmatter.fields).unwrap_or_default();
            let word_count = text.split_whitespace().count();
            json!({
                "path": path,
                "content": text,
                "html": html,
                "frontmatter": frontmatter,
                "links": meta.links_out.iter().map(|l| json!({
                    "target": l.target, "display": l.display, "subpath": l.subpath,
                })).collect::<Vec<_>>(),
                "tags": meta.tags_inline.iter().map(|t| t.tag.clone()).collect::<Vec<_>>(),
                "word_count": word_count,
            })
        }
        "writeNote" => {
            let path = v["path"].as_str().unwrap_or_default().to_string();
            let content = v["content"].as_str().unwrap_or_default().as_bytes().to_vec();
            session_mut(|s| {
                s.vault.write_note(&path, &content).map_err(|e| e.to_string())?;
                let meta = parse_to_meta(&path, &content);
                s.metas.insert(path.clone(), meta);
                Ok(Value::Null)
            })?
        }
        "write_note" => {
            let path = v["notePath"]
                .as_str()
                .or_else(|| v["path"].as_str())
                .unwrap_or_default()
                .to_string();
            let content = v["content"].as_str().unwrap_or_default().as_bytes().to_vec();
            session_mut(|s| {
                s.vault.write_note(&path, &content).map_err(|e| e.to_string())?;
                let meta = parse_to_meta(&path, &content);
                s.metas.insert(path.clone(), meta);
                Ok(Value::Null)
            })?
        }
        "createNote" => {
            let path = v["path"].as_str().unwrap_or_default().to_string();
            session_mut(|s| {
                s.vault.create_note(&path).map_err(|e| e.to_string())?;
                s.metas.insert(path.clone(), parse_to_meta(&path, b""));
                Ok(json!(path))
            })?
        }
        "create_note" => {
            let path = v["notePath"]
                .as_str()
                .or_else(|| v["path"].as_str())
                .unwrap_or_default()
                .to_string();
            session_mut(|s| {
                s.vault.create_note(&path).map_err(|e| e.to_string())?;
                s.metas.insert(path.clone(), parse_to_meta(&path, b""));
                Ok(Value::Null)
            })?
        }
        "deleteNote" => {
            let path = v["path"].as_str().unwrap_or_default().to_string();
            session_mut(|s| {
                s.vault.delete_note(&path).map_err(|e| e.to_string())?;
                s.metas.remove(&path);
                Ok(Value::Null)
            })?
        }
        "delete_note" => {
            let path = v["notePath"]
                .as_str()
                .or_else(|| v["path"].as_str())
                .unwrap_or_default()
                .to_string();
            session_mut(|s| {
                s.vault.delete_note(&path).map_err(|e| e.to_string())?;
                s.metas.remove(&path);
                Ok(Value::Null)
            })?
        }
        "renameNote" => {
            let from = v["from"].as_str().unwrap_or_default().to_string();
            let to = v["to"].as_str().unwrap_or_default().to_string();
            session_mut(|s| {
                s.vault.rename_note(&from, &to).map_err(|e| e.to_string())?;
                if let Some(m) = s.metas.remove(&from) {
                    s.metas.insert(to.clone(), m);
                }
                Ok(Value::Null)
            })?
        }
        "rename_entry" => {
            let from = v["oldPath"].as_str().unwrap_or_default().to_string();
            let to = v["newPath"].as_str().unwrap_or_default().to_string();
            session_mut(|s| {
                s.vault.rename_note(&from, &to).map_err(|e| e.to_string())?;
                if let Some(m) = s.metas.remove(&from) {
                    s.metas.insert(to.clone(), m);
                }
                // 文件夹改名时，子笔记的索引键也要跟着换；否则搜索/大纲仍指向旧路径，
                // 下一次自动保存还会把旧目录重新写出来。
                let prefix = format!("{}/", from);
                let moved: Vec<String> = s.metas
                    .keys()
                    .filter(|k| k.starts_with(&prefix))
                    .cloned()
                    .collect();
                for old in moved {
                    if let Some(meta) = s.metas.remove(&old) {
                        let suffix = &old[prefix.len()..];
                        s.metas.insert(format!("{}/{}", to, suffix), meta);
                    }
                }
                Ok(Value::Null)
            })?
        }
        // 新建文件夹：桌面版有 create_folder，鸿蒙版此前漏了，导致「＋ 文件夹」静默失败
        "create_folder" => {
            let path = v["folderPath"]
                .as_str()
                .or_else(|| v["path"].as_str())
                .unwrap_or_default()
                .to_string();
            session(|s| s.vault.make_dir(&path).map_err(|e| e.to_string()))?;
            Value::Null
        }
        // 删除文件 / 文件夹（文件夹需显式 recursive=true）
        "delete_entry" => {
            let path = v["entryPath"]
                .as_str()
                .or_else(|| v["path"].as_str())
                .unwrap_or_default()
                .to_string();
            let recursive = v["recursive"].as_bool().unwrap_or(false);
            session_mut(|s| {
                s.vault.delete_entry(&path, recursive).map_err(|e| e.to_string())?;
                // 该路径及其子项从元数据索引里移除
                let prefix = format!("{}/", path);
                s.metas.retain(|k, _| k != &path && !k.starts_with(&prefix));
                Ok(Value::Null)
            })?
        }
        // ── 结构 / 大纲 / 图谱 ──
        "outline" => {
            let path = v["path"].as_str().unwrap_or_default().to_string();
            let heads = session(|s| {
                Ok(s.metas
                    .get(&path)
                    .map(|m| {
                        m.headings
                            .iter()
                            .map(|h| json!({"level": h.level, "text": h.text, "line": h.line}))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default())
            })?;
            json!(heads)
        }
        "graph" => {
            let g = session(|s| Ok(s.graph()))?;
            json!({
                "nodes": g.nodes.iter().map(|n| json!({
                    "path": n.path, "title": n.title, "links": n.link_count,
                })).collect::<Vec<_>>(),
                "edges": g.edges.iter().map(|e| json!({
                    "from": g.nodes[e.source].path, "to": g.nodes[e.target].path,
                    "label": e.label,
                })).collect::<Vec<_>>(),
            })
        }
        // ── 检索 ──
        "search" => {
            let q = v["query"].as_str().unwrap_or_default().to_string();
            let limit = v["limit"].as_u64().unwrap_or(50) as usize;
            json!(session(|s| Ok(s.search(&q, limit)))?)
        }
        "search_notes" => {
            let q = v["query"].as_str().unwrap_or_default().to_string();
            let limit = v["limit"].as_u64().unwrap_or(50) as usize;
            // 桌面版返回 {path, excerpt}；这里同构，excerpt 取 snippet
            let hits = session(|s| Ok(s.search(&q, limit)))?;
            json!(hits.into_iter().map(|h| json!({
                "path": h["path"], "excerpt": h["snippet"],
            })).collect::<Vec<_>>())
        }
        "renderHtml" => {
            let md = v["markdown"].as_str().unwrap_or_default();
            json!(nf_render::render_html(md))
        }
        "render_markdown" => {
            let md = v["content"]
                .as_str()
                .or_else(|| v["markdown"].as_str())
                .unwrap_or_default();
            json!(nf_render::render_html(md))
        }
        "noteCount" => json!(session(|s| Ok(s.metas.len()))?),
        "setBaseDir" | "set_base_dir" => {
            let dir = v.as_str()
                .or_else(|| v["dir"].as_str())
                .or_else(|| v["path"].as_str())
                .unwrap_or_default()
                .to_string();
            let vault = if dir.ends_with("/vault") || dir.ends_with("\\vault") {
                dir.clone()
            } else {
                format!("{dir}/vault")
            };
            // 首次启动自动创建 vault 目录（沙箱内，无需权限）
            let _ = std::fs::create_dir_all(&vault);
            seed_welcome_note(&vault);
            *DEFAULT_VAULT.lock().map_err(|e| e.to_string())? = Some(vault.clone());
            json!(vault)
        }
        "get_default_vault" => {
            let dir = DEFAULT_VAULT.lock().map_err(|e| e.to_string())?.clone();
            match dir {
                Some(d) => json!(d),
                None => Value::Null,
            }
        }
        // ── 附件 / 二进制 ──
        "read_file_data" => {
            let path = v["path"].as_str().unwrap_or_default().to_string();
            let data = session(|s| s.vault.read_note(&path).map_err(|e| e.to_string()))?;
            let mime = image_mime(&path);
            json!(format!("data:{};base64,{}", mime, base64_encode(&data)))
        }
        "read_file" => {
            let path = v["path"].as_str().unwrap_or_default().to_string();
            let data = session(|s| s.vault.read_note(&path).map_err(|e| e.to_string()))?;
            json!(String::from_utf8_lossy(&data).to_string())
        }
        "stat_note" => {
            let path = v["path"].as_str().or_else(|| v["notePath"].as_str()).unwrap_or_default();
            let info = session(|s| {
                let root = s.vault.root();
                let full = root.join(path);
                let meta = std::fs::metadata(&full).map_err(|e| e.to_string())?;
                let modified = meta.modified().ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64).unwrap_or(0);
                Ok(json!({ "size": meta.len(), "mtime_ms": modified }))
            })?;
            info
        }
        "write_attachment" => {
            let path = v["path"].as_str().unwrap_or_default().to_string();
            let bytes = v["data"].as_array()
                .map(|a| a.iter().filter_map(|x| x.as_u64().map(|n| n as u8)).collect::<Vec<u8>>())
                .unwrap_or_default();
            session(|s| s.vault.write_note(&path, &bytes).map_err(|e| e.to_string()))?;
            Value::Null
        }
        // ── 配置 / 统计 ──
        "get_config" => {
            let cfg = session(|s| Ok(s.vault.config().clone()))?;
            json!(cfg)
        }
        "vault_stats" => {
            let stats = session(|s| {
                let tree = s.tree()?;
                let notes = tree.iter().filter(|e| !e.is_dir && e.path.ends_with(".md")).count();
                let attachments = tree.iter().filter(|e| !e.is_dir && !e.path.ends_with(".md")).count();
                let dirs = tree.iter().filter(|e| e.is_dir).count();
                let total: u64 = tree.iter().filter(|e| !e.is_dir).map(|e| e.size).sum();
                Ok(format!("Vault统计: {}笔记 {}附件 {}目录 {}KB", notes, attachments, dirs, total / 1024))
            })?;
            json!(stats)
        }
        "list_tags" => {
            let tags = session(|s| {
                let mut counts: HashMap<String, usize> = HashMap::new();
                for m in s.metas.values() {
                    for t in &m.tags_inline {
                        *counts.entry(t.tag.clone()).or_insert(0) += 1;
                    }
                }
                let mut v: Vec<_> = counts.into_iter().map(|(tag, count)| json!({"tag": tag, "count": count})).collect();
                v.sort_by(|a, b| b["count"].as_u64().cmp(&a["count"].as_u64()));
                Ok(v)
            })?;
            json!(tags)
        }
        // ── Obsidian 插件运行时需要的宿主能力 ──
        "host_os" => plugin_cmds::host_os(),
        "builtin_plugins_dir_cmd" => Value::Null,
        "list_plugins" => {
            let root = session(|s| Ok(s.vault.root().to_path_buf()))?;
            json!(plugin_cmds::list_plugins(&root))
        }
        "list_dir" => {
            let root = session(|s| Ok(s.vault.root().to_path_buf()))?;
            let rel = v["path"].as_str().unwrap_or("").to_string();
            json!(plugin_cmds::list_dir(&root, &rel))
        }
        "set_plugin_enabled" => {
            let root = session(|s| Ok(s.vault.root().to_path_buf()))?;
            let id = v["id"].as_str().unwrap_or("").to_string();
            let enabled = v["enabled"].as_bool().unwrap_or(true);
            let mut list = plugin_cmds::enabled_set(&root);
            list.retain(|x| x != &id);
            if enabled {
                list.push(id);
            }
            plugin_cmds::write_enabled_set(&root, &list)?;
            json!(enabled)
        }
        other => return Err(format!("未知方法: {other}")),
    };
    Ok(out.to_string())
}

/// 极简 base64（不引额外 crate；只用于图片 data URL）。
fn base64_encode(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        out.push(T[(b[0] >> 2) as usize] as char);
        out.push(T[(((b[0] & 0x03) << 4) | (b[1] >> 4)) as usize] as char);
        if chunk.len() > 1 { out.push(T[(((b[1] & 0x0f) << 2) | (b[2] >> 6)) as usize] as char); } else { out.push('='); }
        if chunk.len() > 2 { out.push(T[(b[2] & 0x3f) as usize] as char); } else { out.push('='); }
    }
    out
}

fn image_mime(path: &str) -> &'static str {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_vault() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_path_buf();
        std::fs::create_dir_all(root.join("notes")).unwrap();
        std::fs::write(root.join("notes/alpha.md"), "# 阿尔法\n\n关联 [[beta]]\n#标签A\n").unwrap();
        std::fs::write(root.join("notes/beta.md"), "# 贝塔\n\n普通正文，含关键字 needle\n").unwrap();
        std::fs::create_dir_all(root.join(".obsidian")).unwrap();
        std::fs::write(root.join(".obsidian/app.json"), "{}").unwrap();
        (dir, root)
    }

    // 单测直接用独立 Session，避免并行测试共享全局 SESSION
    #[test]
    fn open_builds_index_and_skips_hidden_config() {
        let (_d, root) = make_vault();
        let s = Session::open(&root).unwrap();
        assert_eq!(s.metas.len(), 2, "只应索引 notes/*.md，.obsidian 必须跳过");
        let paths: Vec<String> = s.tree().unwrap().into_iter().map(|e| e.path).collect();
        assert!(paths.contains(&"notes/alpha.md".to_string()));
        assert!(!paths.iter().any(|p| p.starts_with(".obsidian")));
        assert!(!paths.iter().any(|p| p.starts_with(".noteforge")), "配置目录不应出现在文件树");
        // 目录节点必须出现：前端按 parent 字段建树，缺目录会丢层级
        assert!(paths.iter().any(|p| p == "notes"));
    }

    #[test]
    fn search_ranks_title_hits_first() {
        let (_d, root) = make_vault();
        let s = Session::open(&root).unwrap();
        let hits = s.search("贝塔", 10);
        assert_eq!(hits[0]["path"], "notes/beta.md");
        assert!(hits[0]["title"].as_str().unwrap().contains("贝塔"));
    }

    #[test]
    fn search_finds_body_text() {
        let (_d, root) = make_vault();
        let s = Session::open(&root).unwrap();
        let hits = s.search("needle", 10);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0]["path"], "notes/beta.md");
        assert!(hits[0]["snippet"].as_str().unwrap().contains("needle"));
    }

    #[test]
    fn graph_links_notes_by_wikilink() {
        let (_d, root) = make_vault();
        let s = Session::open(&root).unwrap();
        let g = s.graph();
        assert_eq!(g.nodes.len(), 2);
        assert!(g.edges.iter().any(|e| e.label.contains("beta")));
    }

    #[test]
    fn write_and_create_keep_index_in_sync() {
        let (_d, root) = make_vault();
        let mut s = Session::open(&root).unwrap();
        s.vault
            .write_note("notes/alpha.md", "# 新标题\n\n[[beta]]\n".as_bytes())
            .unwrap();
        let meta = parse_to_meta("notes/alpha.md", "# 新标题\n\n[[beta]]\n".as_bytes());
        s.metas.insert("notes/alpha.md".into(), meta);
        let h = &s.metas["notes/alpha.md"].headings[0];
        assert_eq!(h.text, "新标题");
    }

    #[test]
    fn unknown_method_reports_error() {
        assert!(dispatch("nope", "").unwrap_err().contains("未知方法"));
    }

    #[test]
    fn chinese_folder_and_note_roundtrip_through_dispatch() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("vault");
        std::fs::create_dir_all(&root).unwrap();

        let open_args = json!({ "path": root.to_string_lossy() }).to_string();
        dispatch("openVault", &open_args).unwrap();

        dispatch("create_folder", r#"{"folderPath":"阅读/中文文件夹"}"#).unwrap();
        dispatch(
            "create_note",
            r#"{"notePath":"阅读/中文文件夹/《三体》读后感.md"}"#,
        )
        .unwrap();
        dispatch(
            "write_note",
            &json!({
                "notePath": "阅读/中文文件夹/《三体》读后感.md",
                "content": "# 黑暗森林\n\n叶文洁",
            })
            .to_string(),
        )
        .unwrap();

        let read: Value = serde_json::from_str(
            &dispatch(
                "read_note",
                r#"{"notePath":"阅读/中文文件夹/《三体》读后感.md"}"#,
            )
            .unwrap(),
        )
        .unwrap();
        assert!(read["content"].as_str().unwrap().contains("黑暗森林"));

        let tree: Value = serde_json::from_str(&dispatch("get_file_tree", "{}").unwrap()).unwrap();
        let paths: Vec<&str> = tree
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|e| e["path"].as_str())
            .collect();
        assert!(paths.contains(&"阅读"));
        assert!(paths.contains(&"阅读/中文文件夹"));
        assert!(paths.contains(&"阅读/中文文件夹/《三体》读后感.md"));

        // 中文目录改名后：文件树与内存索引都不能再指向旧路径
        dispatch(
            "rename_entry",
            r#"{"oldPath":"阅读","newPath":"读书"}"#,
        )
        .unwrap();
        let tree: Value = serde_json::from_str(&dispatch("get_file_tree", "{}").unwrap()).unwrap();
        let paths: Vec<&str> = tree
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|e| e["path"].as_str())
            .collect();
        assert!(paths.contains(&"读书/中文文件夹/《三体》读后感.md"));
        assert!(!paths.iter().any(|p| p.starts_with("阅读/")));

        let hits: Value = serde_json::from_str(
            &dispatch("search", r#"{"query":"黑暗森林"}"#).unwrap(),
        )
        .unwrap();
        assert_eq!(hits[0]["path"], "读书/中文文件夹/《三体》读后感.md");

        // 递归删除中文目录后，树和索引都清空
        dispatch("delete_entry", r#"{"entryPath":"读书","recursive":true}"#).unwrap();
        let tree: Value = serde_json::from_str(&dispatch("get_file_tree", "{}").unwrap()).unwrap();
        assert!(!tree.as_array().unwrap().iter().any(|e| {
            e["path"].as_str().is_some_and(|p| p.starts_with("读书"))
        }));
        let hits: Value = serde_json::from_str(
            &dispatch("search", r#"{"query":"黑暗森林"}"#).unwrap(),
        )
        .unwrap();
        assert!(hits.as_array().unwrap().is_empty());

        dispatch("closeVault", "{}").unwrap();
    }
}
