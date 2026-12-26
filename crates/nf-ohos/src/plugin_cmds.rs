//! Obsidian 插件管理（鸿蒙版最小子集）。
//!
//! 目录约定与桌面版一致：`<vault>/.obsidian/plugins/<id>/{main.js,manifest.json,...}`，
//! 启用列表在 `<vault>/.obsidian/community-plugins.json` —— 同一个 vault 在
//! Obsidian 和 NoteForge 里共享插件与设置。
//!
//! 鸿蒙版没有「随应用打包的内置插件目录」（Tauri resource 的替代物），因此
//! 只扫用户目录；`builtin_plugins_dir_cmd` 返回 null，前端会跳过内置合并。

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize, Clone)]
pub struct InstalledPlugin {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub author: String,
    pub enabled: bool,
    pub has_main: bool,
    pub bytes: u64,
    pub builtin: bool,
    pub source: String,
}

fn plugins_dir(root: &Path) -> PathBuf {
    root.join(".obsidian").join("plugins")
}

pub fn enabled_set(root: &Path) -> Vec<String> {
    std::fs::read_to_string(root.join(".obsidian").join("community-plugins.json"))
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default()
}

pub fn write_enabled_set(root: &Path, list: &[String]) -> Result<(), String> {
    let dir = root.join(".obsidian");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(list).map_err(|e| e.to_string())?;
    std::fs::write(dir.join("community-plugins.json"), json).map_err(|e| e.to_string())
}

pub fn list_plugins(root: &Path) -> Vec<InstalledPlugin> {
    let dir = plugins_dir(root);
    let enabled = enabled_set(root);
    let mut out = Vec::new();
    let entries: Vec<_> = std::fs::read_dir(&dir).map(|e| e.flatten().collect()).unwrap_or_default();
    for entry in entries {
        if !entry.path().is_dir() {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(entry.path().join("manifest.json")) else { continue };
        let manifest: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
        let id = entry.file_name().to_string_lossy().to_string();
        let main = entry.path().join("main.js");
        out.push(InstalledPlugin {
            name: manifest.get("name").and_then(|v| v.as_str()).unwrap_or(&id).to_string(),
            version: manifest.get("version").and_then(|v| v.as_str()).unwrap_or("?").to_string(),
            description: manifest.get("description").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            author: manifest.get("author").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            enabled: enabled.iter().any(|e| e == &id),
            has_main: main.exists(),
            bytes: std::fs::metadata(&main).map(|m| m.len()).unwrap_or(0),
            builtin: false,
            source: "user".to_string(),
            id,
        });
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

/// 列目录（一次性返回直接子项；路径相对 vault 根）。
pub fn list_dir(root: &Path, rel: &str) -> Vec<serde_json::Value> {
    let dir = if rel.is_empty() { root.to_path_buf() } else { root.join(rel) };
    let Ok(entries) = std::fs::read_dir(&dir) else { return Vec::new() };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        let path = entry
            .path()
            .strip_prefix(root)
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|_| entry.path().to_string_lossy().to_string());
        out.push(serde_json::json!({
            "path": path,
            "is_dir": meta.is_dir(),
            "size": meta.len(),
            "modified": meta.modified().ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64).unwrap_or(0),
        }));
    }
    out
}

/// 平台信息（插件沙箱的 `os.platform()` 走这里）。鸿蒙对插件统一报 linux。
pub fn host_os() -> serde_json::Value {
    serde_json::json!({
        "os": "linux",
        "arch": "arm64",
        "homedir": "",
    })
}
