// Windows 上不要附带控制台黑框（release 构建）；debug 保留控制台方便看日志。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bases_cmd;
mod host_cmd;
mod plugin_cmd;
mod sync_cmd;

use nf_core::vault::VaultConfig;
use nf_vault::{FileEntry, Vault, VaultConfigExt};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::Manager;

/// 内置插件目录（随应用打包，Tauri resource 里的 `builtin-plugins/`）。
/// dev 与 release 都能解析到；解析失败返回 None（此时只加载用户插件）。
fn builtin_plugins_dir(app: &tauri::AppHandle) -> Option<String> {
    app.path()
        .resource_dir()
        .ok()
        .map(|p| p.join("builtin-plugins").to_string_lossy().to_string())
}

/// 从内置插件目录读一个相对路径（形如 `vault-agent/main.js`）。
fn read_builtin_plugin_file(app: &tauri::AppHandle, rel: &str) -> Option<String> {
    let dir = builtin_plugins_dir(app)?;
    let path = std::path::Path::new(&dir).join(rel);
    // 防目录穿越：规范化后必须仍在内置目录内
    let canon_dir = std::fs::canonicalize(&dir).ok()?;
    let canon = std::fs::canonicalize(&path).ok()?;
    if !canon.starts_with(&canon_dir) {
        return None;
    }
    std::fs::read_to_string(&canon).ok()
}

#[tauri::command]
fn builtin_plugins_dir_cmd(app: tauri::AppHandle) -> Option<String> {
    builtin_plugins_dir(&app)
}

// ── Managed State ───────────────────────────────────────────────────
pub struct AppState {
    vault: Mutex<Option<Vault>>,
    tree_cache: Mutex<Vec<FileEntry>>,
    sync_config: Mutex<Option<sync_cmd::NextcloudConfig>>,
    /// 当前已授权给 asset:// 的 vault 根目录（配置里的全盘 `**` 已移除）。
    asset_root: Mutex<Option<String>>,
}

impl AppState {
    fn new() -> Self {
        AppState {
            vault: Mutex::new(None),
            tree_cache: Mutex::new(Vec::new()),
            sync_config: Mutex::new(None),
            asset_root: Mutex::new(None),
        }
    }

    fn ensure_open(&self, path: &str, app: &tauri::AppHandle) -> Result<(), String> {
        {
            let mut v = self.vault.lock().map_err(|e| e.to_string())?;
            if v.as_ref().is_none_or(|v| v.root().to_string_lossy() != path) {
                *v = Some(Vault::open(std::path::Path::new(path)).map_err(|e| e.to_string())?);
                let mut tc = self.tree_cache.lock().map_err(|e| e.to_string())?;
                tc.clear();
            }
        }

        // asset:// 只授权「本会话打开过的 vault 目录」，替代 tauri.conf.json 里的全盘 `**`。
        // Scope 内部是 Arc，allow_directory 运行时即时生效；切回旧 vault 时会再次授权，
        // 不用 forbid_directory（forbid 永久优先，会让切回后的图片加载失败）。
        let mut allowed = self.asset_root.lock().map_err(|e| e.to_string())?;
        if allowed.as_deref() != Some(path) {
            app.asset_protocol_scope()
                .allow_directory(std::path::Path::new(path), true)
                .map_err(|e| format!("asset scope 授权失败: {e}"))?;
            *allowed = Some(path.to_string());
        }
        Ok(())
    }

    fn with_vault<F, R>(&self, f: F) -> Result<R, String>
    where
        F: FnOnce(&Vault) -> Result<R, String>,
    {
        let v = self.vault.lock().map_err(|e| e.to_string())?;
        v.as_ref().ok_or_else(|| "No vault open".to_string()).and_then(f)
    }

}

// ── Command structs ─────────────────────────────────────────────────

#[derive(Serialize, Deserialize)]
struct NoteInfo {
    path: String,
    content: String,
    html: String,
    frontmatter: String,
    links: Vec<LinkInfo>,
    tags: Vec<String>,
    word_count: usize,
}

#[derive(Serialize, Deserialize)]
struct LinkInfo {
    target: String,
    display: Option<String>,
    subpath: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct SearchResult {
    path: String,
    excerpt: String,
}

#[derive(Serialize, Deserialize)]
struct GraphData {
    nodes: Vec<GraphNode>,
    edges: Vec<GraphEdge>,
}

#[derive(Serialize, Deserialize)]
struct GraphNode {
    id: usize,
    title: String,
    link_count: usize,
}

#[derive(Serialize, Deserialize)]
struct GraphEdge {
    source: usize,
    target: usize,
}

// ── Tauri Commands ──────────────────────────────────────────────────

/// 打开 vault。**必须 async + spawn_blocking**：同步命令跑在主线程上，
/// 首次访问 ~/Documents 会弹 macOS 授权框，授权未点前主线程被 IPC 调用卡住，
/// 整个窗口停在首帧之前（白屏）。放到线程池后窗口照常渲染。
#[tauri::command]
async fn open_vault(path: String, app: tauri::AppHandle) -> Result<Vec<FileEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.ensure_open(&path, &app)?;
        let vault = state.vault.lock().map_err(|e| e.to_string())?;
        let v = vault.as_ref().unwrap();
        let tree = v.file_tree().map_err(|e| e.to_string())?;
        // Cache it
        let mut tc = state.tree_cache.lock().map_err(|e| e.to_string())?;
        *tc = tree.clone();
        Ok(tree)
    })
    .await
    .map_err(|e| format!("任务执行失败: {e}"))?
}

#[tauri::command]
async fn read_note(note_path: String, app: tauri::AppHandle) -> Result<NoteInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.with_vault(|vault| {
            let content = vault.read_note(&note_path).map_err(|e| e.to_string())?;
            let text = String::from_utf8_lossy(&content).to_string();
            let meta = nf_markdown::parse_to_meta(&note_path, &content);
            let html = nf_render::render_html(&text);
            let frontmatter_json = serde_json::to_string(&meta.frontmatter.fields).unwrap_or_default();
            let word_count = text.split_whitespace().count();

            Ok(NoteInfo {
                path: note_path,
                content: text,
                html,
                frontmatter: frontmatter_json,
                links: meta.links_out.iter().map(|l| LinkInfo {
                    target: l.target.clone(),
                    display: l.display.clone(),
                    subpath: l.subpath.clone(),
                }).collect(),
                tags: meta.tags_inline.iter().map(|t| t.tag.clone()).collect(),
                word_count,
            })
        })
    }).await.map_err(|e| format!("任务执行失败: {e}"))?
}

#[tauri::command]
async fn write_note(note_path: String, content: String, app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.with_vault(|vault| {
            vault.write_note(&note_path, content.as_bytes()).map_err(|e| e.to_string())
        })?;
        // Invalidate tree cache (size/modified changed)
        let mut tc = state.tree_cache.lock().map_err(|e| e.to_string())?;
        tc.clear();
        Ok(())
    }).await.map_err(|e| format!("任务执行失败: {e}"))?
}

#[tauri::command]
fn create_note(note_path: &str, state: tauri::State<'_, AppState>) -> Result<(), String> {
    state.with_vault(|vault| {
        vault.create_note(note_path).map_err(|e| e.to_string())
    })?;
    let mut tc = state.tree_cache.lock().map_err(|e| e.to_string())?;
    tc.clear();
    Ok(())
}

#[tauri::command]
fn delete_note(note_path: &str, state: tauri::State<'_, AppState>) -> Result<(), String> {
    state.with_vault(|vault| {
        vault.delete_note(note_path).map_err(|e| e.to_string())
    })?;
    let mut tc = state.tree_cache.lock().map_err(|e| e.to_string())?;
    tc.clear();
    Ok(())
}

/// 拒绝路径穿越：rel 路径不允许出现 `..` 分量（绝对路径交给 nf-vault 的 join 语义自然落在 vault 外，也要拦）。
fn ensure_safe_rel(rel: &str) -> Result<(), String> {
    if rel.is_empty() {
        return Err("路径为空".into());
    }
    let p = std::path::Path::new(rel);
    if p.is_absolute() || p.components().any(|c| c == std::path::Component::ParentDir) {
        return Err(format!("非法路径: {rel}"));
    }
    Ok(())
}

/// 重命名/移动文件或文件夹（fs::rename 对目录同样有效，仅限 vault 内）。
#[tauri::command]
fn rename_entry(old_path: String, new_path: String, state: tauri::State<'_, AppState>) -> Result<(), String> {
    ensure_safe_rel(&old_path)?;
    ensure_safe_rel(&new_path)?;
    state.with_vault(|vault| vault.rename_note(&old_path, &new_path).map_err(|e| e.to_string()))?;
    let mut tc = state.tree_cache.lock().map_err(|e| e.to_string())?;
    tc.clear();
    Ok(())
}

/// 在 vault 内新建文件夹（含父目录）。
#[tauri::command]
fn create_folder(folder_path: String, state: tauri::State<'_, AppState>) -> Result<(), String> {
    ensure_safe_rel(&folder_path)?;
    state.with_vault(|vault| {
        std::fs::create_dir_all(vault.root().join(&folder_path)).map_err(|e| e.to_string())
    })?;
    let mut tc = state.tree_cache.lock().map_err(|e| e.to_string())?;
    tc.clear();
    Ok(())
}

/// 删除文件或文件夹。recursive 仅对目录有意义：必须显式传 true 才会整目录删除。
#[tauri::command]
fn delete_entry(entry_path: String, recursive: bool, state: tauri::State<'_, AppState>) -> Result<(), String> {
    ensure_safe_rel(&entry_path)?;
    state.with_vault(|vault| {
        let full = vault.root().join(&entry_path);
        let meta = std::fs::symlink_metadata(&full).map_err(|e| e.to_string())?;
        if meta.is_dir() {
            if !recursive {
                return Err("目录非空：需要递归删除".into());
            }
            std::fs::remove_dir_all(&full).map_err(|e| e.to_string())
        } else {
            std::fs::remove_file(&full).map_err(|e| e.to_string())
        }
    })?;
    let mut tc = state.tree_cache.lock().map_err(|e| e.to_string())?;
    tc.clear();
    Ok(())
}

#[tauri::command]
async fn get_file_tree(app: tauri::AppHandle) -> Result<Vec<FileEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let tc = state.tree_cache.lock().map_err(|e| e.to_string())?;
        if !tc.is_empty() {
            return Ok(tc.clone());
        }
        drop(tc);
        // Cold cache: rebuild
        state.with_vault(|vault| {
            let tree = vault.file_tree().map_err(|e| e.to_string())?;
            let mut tc = state.tree_cache.lock().map_err(|e| e.to_string())?;
            *tc = tree.clone();
            Ok(tree)
        })
    }).await.map_err(|e| format!("任务执行失败: {e}"))?
}

#[tauri::command]
fn search_notes(query: &str, state: tauri::State<'_, AppState>) -> Result<Vec<SearchResult>, String> {
    let tree = get_file_tree_inner(&state)?;
    let q = query.to_lowercase();
    let mut results = Vec::new();
    state.with_vault(|vault| {
        for entry in &tree {
            if !entry.path.ends_with(".md") { continue; }
            if let Ok(content) = vault.read_note(&entry.path) {
                let text = String::from_utf8_lossy(&content);
                if text.to_lowercase().contains(&q) {
                    let excerpt = text.lines()
                        .find(|l| l.to_lowercase().contains(&q))
                        .unwrap_or("")
                        .to_string();
                    results.push(SearchResult { path: entry.path.clone(), excerpt });
                    if results.len() >= 50 { break; }
                }
            }
        }
        Ok(results)
    })
}

fn get_file_tree_inner(state: &AppState) -> Result<Vec<FileEntry>, String> {
    let tc = state.tree_cache.lock().map_err(|e| e.to_string())?;
    if !tc.is_empty() {
        return Ok(tc.clone());
    }
    drop(tc);
    state.with_vault(|vault| {
        let tree = vault.file_tree().map_err(|e| e.to_string())?;
        let mut tc = state.tree_cache.lock().map_err(|e| e.to_string())?;
        *tc = tree.clone();
        Ok(tree)
    })
}

#[tauri::command]
fn get_graph(state: tauri::State<'_, AppState>) -> Result<GraphData, String> {
    let tree = get_file_tree_inner(&state)?;
    let mut metas = Vec::new();
    state.with_vault(|vault| {
        for entry in &tree {
            if !entry.path.ends_with(".md") { continue; }
            if let Ok(content) = vault.read_note(&entry.path) {
                metas.push(nf_markdown::parse_to_meta(&entry.path, &content));
            }
        }
        Ok::<_, String>(())
    })?;

    let graph = nf_graph::NoteGraph::build(&metas);
    Ok(GraphData {
        nodes: graph.nodes.iter().map(|n| GraphNode {
            id: n.id,
            title: n.title.clone(),
            link_count: n.link_count,
        }).collect(),
        edges: graph.edges.iter().map(|e| GraphEdge {
            source: e.source,
            target: e.target,
        }).collect(),
    })
}

#[derive(Serialize, Deserialize)]
struct TagInfo {
    /// 标签名（不含 `#`，保留嵌套写法如 `a/b`）
    tag: String,
    /// 出现的笔记数
    count: usize,
    /// 包含该标签的笔记路径（排序去重）
    files: Vec<String>,
}

/// 全库标签索引：合并行内 `#tag` 与 frontmatter `tags:`，供标签面板与编辑器补全用。
/// 大 vault（数千笔记）全量扫描较重，走 spawn_blocking 不阻塞 IPC 线程。
#[tauri::command]
async fn list_tags(app: tauri::AppHandle) -> Result<Vec<TagInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let tree = {
            let tc = state.tree_cache.lock().map_err(|e| e.to_string())?;
            if !tc.is_empty() {
                tc.clone()
            } else {
                drop(tc);
                state.with_vault(|vault| {
                    let t = vault.file_tree().map_err(|e| e.to_string())?;
                    let mut tc = state.tree_cache.lock().map_err(|e| e.to_string())?;
                    *tc = t.clone();
                    Ok::<_, String>(t)
                })?
            }
        };
        let mut map: std::collections::BTreeMap<String, Vec<String>> = std::collections::BTreeMap::new();
        state.with_vault(|vault| {
            for entry in &tree {
                if entry.is_dir || !entry.path.ends_with(".md") { continue; }
                if let Ok(content) = vault.read_note(&entry.path) {
                    let meta = nf_markdown::parse_to_meta(&entry.path, &content);
                    let mut seen = std::collections::BTreeSet::new();
                    for t in meta.frontmatter.tags() {
                        seen.insert(t);
                    }
                    for t in &meta.tags_inline {
                        seen.insert(t.tag.clone());
                    }
                    for tag in seen {
                        map.entry(tag).or_default().push(entry.path.clone());
                    }
                }
            }
            Ok::<_, String>(())
        })?;
        let mut tags: Vec<TagInfo> = map
            .into_iter()
            .map(|(tag, mut files)| {
                files.sort();
                files.dedup();
                TagInfo { count: files.len(), files, tag }
            })
            .collect();
        // 按引用次数降序，次数相同按名称（标签面板更常用的排前面）
        tags.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.tag.cmp(&b.tag)));
        Ok(tags)
    }).await.map_err(|e| format!("任务执行失败: {e}"))?
}

#[tauri::command]
fn render_note(note_path: &str, state: tauri::State<'_, AppState>) -> Result<String, String> {
    state.with_vault(|vault| {
        vault.read_note(note_path).map_err(|e| e.to_string())
            .map(|content| nf_render::render_html(&String::from_utf8_lossy(&content)))
    })
}

#[tauri::command]
fn vault_stats(state: tauri::State<'_, AppState>) -> Result<String, String> {
    let tree = get_file_tree_inner(&state)?;
    let notes = tree.iter().filter(|e| !e.is_dir && e.path.ends_with(".md")).count();
    let attachments = tree.iter().filter(|e| !e.is_dir && !e.path.ends_with(".md")).count();
    let dirs = tree.iter().filter(|e| e.is_dir).count();
    let total_size: u64 = tree.iter().filter(|e| !e.is_dir).map(|e| e.size).sum();
    Ok(format!("Vault统计: {}笔记 {}附件 {}目录 {}KB", notes, attachments, dirs, total_size / 1024))
}

#[derive(serde::Serialize)]
pub struct FileStamp {
    pub mtime_ms: u64,
    pub size: u64,
}

#[tauri::command]
async fn read_file(path: String, app: tauri::AppHandle) -> Result<String, String> {
    let vault_result = tauri::async_runtime::spawn_blocking({
        let app = app.clone();
        let path = path.clone();
        move || {
        let state = app.state::<AppState>();
        state.with_vault(|vault| {
            vault.read_note(&path).map_err(|e| e.to_string())
                .map(|content| String::from_utf8_lossy(&content).to_string())
        })
    }}).await.map_err(|e| format!("任务执行失败: {e}"))?;
    // 用户目录里没有这个文件（内置插件的情形）→ 回落随应用打包的 builtin-plugins/<id>/...
    if vault_result.is_ok() {
        return vault_result;
    }
    if let Some(rel) = path.strip_prefix(".obsidian/plugins/") {
        if !rel.contains("..") {
            if let Some(content) = read_builtin_plugin_file(&app, rel) {
                return Ok(content);
            }
        }
    }
    vault_result
}

/// 返回文件的修改时间与大小（前端用于检测本地磁盘的外部变更）
#[tauri::command]
async fn stat_note(note_path: String, app: tauri::AppHandle) -> Result<FileStamp, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let vault = state.vault.lock().map_err(|e| e.to_string())?;
        let vault = vault.as_ref().ok_or_else(|| "No vault open".to_string())?;
        let abs = vault.resolve_in_vault(&note_path).map_err(|e| e.to_string())?;
        let meta = std::fs::metadata(&abs).map_err(|e| e.to_string())?;
        let mtime_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        Ok(FileStamp { mtime_ms, size: meta.len() })
    }).await.map_err(|e| format!("任务执行失败: {e}"))?
}

/// Read a file and return it as a data URL (base64-encoded).
#[tauri::command]
async fn read_file_data(path: String, app: tauri::AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.with_vault(|vault| {
            let data = vault.read_note(&path).map_err(|e| e.to_string())?;
            let mime = image_mime(&path);
            Ok(format!("data:{};base64,{}", mime, base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &data)))
        })
    }).await.map_err(|e| format!("任务执行失败: {e}"))?
}

/// 按扩展名给出 data URL 的 MIME。HEIC/HEIF 是 iPhone 默认格式，WKWebView 能解码；
/// 给成 `application/octet-stream` 时 `<img>` 会直接失败。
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
        "heic" => "image/heic",
        "heif" => "image/heif",
        "tif" | "tiff" => "image/tiff",
        _ => "application/octet-stream",
    }
}

/// Write arbitrary binary data (e.g. pasted images) inside the vault.
#[tauri::command]
async fn write_attachment(path: String, data: Vec<u8>, app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.with_vault(|vault| vault.write_note(&path, &data).map_err(|e| e.to_string()))
    }).await.map_err(|e| format!("任务执行失败: {e}"))?
}

#[tauri::command]
fn get_config(state: tauri::State<'_, AppState>) -> Result<VaultConfig, String> {
    state.with_vault(|vault| Ok(vault.config().clone()))
}

#[tauri::command]
fn update_config(config: VaultConfig, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let vault_path = {
        let v = state.vault.lock().map_err(|e| e.to_string())?;
        v.as_ref().map(|v| v.root().to_path_buf())
            .ok_or_else(|| "No vault open".to_string())?
    };
    config.save(&vault_path).map_err(|e| e.to_string())?;
    // Re-open vault with new config to pick up exclude_dirs etc.
    let mut v = state.vault.lock().map_err(|e| e.to_string())?;
    *v = Some(Vault::open(&vault_path).map_err(|e| e.to_string())?);
    let mut tc = state.tree_cache.lock().map_err(|e| e.to_string())?;
    tc.clear();
    Ok(())
}

// ── Vault generation / rendering ─────────────────────────────────────

#[tauri::command]
fn render_markdown(content: &str) -> String {
    nf_render::render_html(content)
}

#[tauri::command]
fn list_profiles() -> Vec<String> {
    nf_vaultgen::profiles::list_builtin_profiles().into_iter().map(|s| s.to_string()).collect()
}

#[tauri::command]
fn generate_vault(profile: &str, seed: u64, out: &str) -> Result<String, String> {
    let summary = nf_vaultgen::generate(profile, seed, std::path::Path::new(out))
        .map_err(|e| e.to_string())?;
    Ok(format!("生成完成: {} 篇笔记, {} 个链接", summary.counts.notes, summary.counts.links_total))
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        // 显式把打包进二进制的图标设到所有窗口（Windows 标题栏/Alt-Tab 用的是窗口图标，
        // 与 exe 文件图标是两条路径；不显式设置时可能仍显示 Tauri 默认的图标）。
        .setup(|app| {
            if let Some(icon) = app.default_window_icon().cloned() {
                for (_label, win) in app.webview_windows() {
                    let _ = win.set_icon(icon.clone());
                }
            }
            Ok(())
        })
        .manage(AppState::new())
        .invoke_handler(tauri::generate_handler![
            open_vault,
            write_note,
            create_note,
            delete_note,
            rename_entry,
            create_folder,
            delete_entry,
            vault_stats,
            render_markdown,
            render_note,
            read_note,
            search_notes,
            get_graph,
            list_tags,
            list_profiles,
            generate_vault,
            get_file_tree,
            get_config,
            update_config,
            read_file,
            builtin_plugins_dir_cmd,
            stat_note,
            read_file_data,
            write_attachment,
            sync_cmd::sync_configure,
            sync_cmd::sync_get_config,
            sync_cmd::sync_set_passwords,
            sync_cmd::sync_test,
            sync_cmd::sync_start,
            sync_cmd::sync_first_sync_needed,
            sync_cmd::sync_get_report,
            sync_cmd::sync_fetch_attachment,
            plugin_cmd::list_plugins,
            plugin_cmd::list_dir,
            plugin_cmd::make_dir,
            plugin_cmd::set_plugin_enabled,
            plugin_cmd::uninstall_plugin,
            plugin_cmd::install_plugin,
            plugin_cmd::marketplace_index,
            plugin_cmd::marketplace_search,
            plugin_cmd::marketplace_stats,
            host_cmd::host_os,
            host_cmd::run_git,
            bases_cmd::index_metadata,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod image_mime_tests {
    use super::image_mime;

    #[test]
    fn heic_and_heif_map_to_image_mime() {
        // iPhone 默认格式：WKWebView 能解码，但必须是 image/* 才会被 <img> 接受
        assert_eq!(image_mime("attachments/IMG_20261117_102354.heic"), "image/heic");
        assert_eq!(image_mime("x.HEIF"), "image/heif");
        assert_eq!(image_mime("a.Avif"), "image/avif");
        assert_eq!(image_mime("a.tiff"), "image/tiff");
    }

    #[test]
    fn common_and_unknown_extensions() {
        assert_eq!(image_mime("a.png"), "image/png");
        assert_eq!(image_mime("a.JPG"), "image/jpeg");
        assert_eq!(image_mime("a.webp"), "image/webp");
        assert_eq!(image_mime("a.md"), "application/octet-stream");
        assert_eq!(image_mime("noext"), "application/octet-stream");
    }
}
