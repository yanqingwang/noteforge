use nf_core::vault::VaultConfig;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Component, Path, PathBuf};

/// Vault file system operations with optional encryption support.
pub struct Vault {
    root: PathBuf,
    config: VaultConfig,
}

/// A single entry in the vault file tree.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileEntry {
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: u64,
}

impl Vault {
    /// Open an existing vault folder (looks for `.noteforge/config.json`).
    /// If no config exists, creates one with defaults.
    pub fn open(root: impl Into<PathBuf>) -> Result<Self, VaultError> {
        let root = root.into();
        if !root.is_dir() {
            return Err(VaultError::NotADirectory(root));
        }

        let config_path = root.join(".noteforge").join("config.json");
        let config = if config_path.exists() {
            let content = fs::read_to_string(&config_path)
                .map_err(|e| VaultError::ConfigRead(config_path.clone(), e))?;
            serde_json::from_str(&content)
                .map_err(|e| VaultError::ConfigParse(config_path.clone(), e))?
        } else {
            let cfg = VaultConfig::default();
            cfg.save(&root)?;
            cfg
        };

        Ok(Vault { root, config })
    }

    /// The vault root path.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The vault config.
    pub fn config(&self) -> &VaultConfig {
        &self.config
    }

    /// Resolve a vault-relative path, refusing anything that can escape the vault.
    ///
    /// `Path::join` replaces the whole base for an absolute path and silently walks
    /// out via `..`; the IPC commands (`read_file`, `read_file_data`, `write_attachment`)
    /// are reachable by third-party plugin JS in the WebView, so this is the single
    /// choke point that keeps all note/attachment IO inside `root`.
    ///
    /// 合法的 vault 内相对写法（如笔记在 `reports/sub/`、图片写 `../attachments/x.png`）
    /// 采用词法归一化后放行；只有归一化后落到 root 之外才拒绝。
    pub fn resolve_in_vault(&self, rel_path: &str) -> Result<PathBuf, VaultError> {
        let rel = Path::new(rel_path);
        if rel.is_absolute() {
            return Err(VaultError::InvalidPath(rel_path.into()));
        }
        let mut full = self.root.to_path_buf();
        for component in rel.components() {
            match component {
                Component::Normal(part) => full.push(part),
                Component::CurDir => {}
                Component::ParentDir => {
                    if !full.pop() || !full.starts_with(&self.root) {
                        return Err(VaultError::InvalidPath(rel_path.into()));
                    }
                }
                Component::RootDir | Component::Prefix(_) => {
                    return Err(VaultError::InvalidPath(rel_path.into()));
                }
            }
        }
        if !full.starts_with(&self.root) {
            return Err(VaultError::InvalidPath(rel_path.into()));
        }
        Ok(full)
    }

    // ── File tree ──────────────────────────────────────────────────────────

    /// Build the complete file tree (recursive), excluding hidden + configured dirs.
    pub fn file_tree(&self) -> Result<Vec<FileEntry>, VaultError> {
        let mut entries = Vec::new();
        let exclude = &self.config.exclude_dirs;
        let show_hidden = self.config.show_hidden;
        for entry in walkdir::WalkDir::new(&self.root)
            .into_iter()
            .filter_entry(|e| {
                if !show_hidden && is_hidden(e) { return false; }
                if !e.file_type().is_dir() { return true; }
                let rel = e.path().strip_prefix(&self.root)
                    .unwrap_or(e.path())
                    .to_string_lossy()
                    .replace('\\', "/");
                if rel == ".noteforge" || rel.starts_with(".noteforge/") { return false; }
                !exclude.iter().any(|d| rel == *d || rel.starts_with(&format!("{}/", d)))
            })
        {
            let entry = entry.map_err(VaultError::WalkDir)?;
            let rel = entry
                .path()
                .strip_prefix(&self.root)
                .unwrap_or(entry.path())
                .to_string_lossy()
                .replace('\\', "/");
            if rel.is_empty() || rel.starts_with(".noteforge/") {
                continue;
            }
            let meta = entry.metadata().map_err(VaultError::WalkDir)?;
            entries.push(FileEntry {
                path: rel,
                is_dir: entry.file_type().is_dir(),
                size: if entry.file_type().is_file() { meta.len() } else { 0 },
                modified: meta.modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs())
                    .unwrap_or(0),
            });
        }
        Ok(entries)
    }

    // ── Note I/O ───────────────────────────────────────────────────────────

    /// Read a note's content by relative path (plaintext — local vault is not encrypted).
    pub fn read_note(&self, rel_path: &str) -> Result<Vec<u8>, VaultError> {
        let full = self.resolve_in_vault(rel_path)?;
        if !full.exists() {
            return Err(VaultError::NotFound(rel_path.into()));
        }
        fs::read(&full).map_err(|e| VaultError::Read(rel_path.into(), e))
    }

    /// Write a note using atomic save (plaintext — local vault is not encrypted).
    pub fn write_note(&self, rel_path: &str, content: &[u8]) -> Result<(), VaultError> {
        let full = self.resolve_in_vault(rel_path)?;
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| VaultError::Write(rel_path.into(), e))?;
        }
        let tmp = full.with_extension("tmp");
        fs::write(&tmp, content)
            .map_err(|e| VaultError::Write(rel_path.into(), e))?;
        fs::rename(&tmp, &full)
            .map_err(|e| VaultError::Write(rel_path.into(), e))?;
        Ok(())
    }

    /// Create a new empty note (only if it doesn't exist).
    pub fn create_note(&self, rel_path: &str) -> Result<(), VaultError> {
        let full = self.resolve_in_vault(rel_path)?;
        if full.exists() {
            return Err(VaultError::AlreadyExists(rel_path.into()));
        }
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| VaultError::Write(rel_path.into(), e))?;
        }
        fs::write(&full, b"")
            .map_err(|e| VaultError::Write(rel_path.into(), e))?;
        Ok(())
    }

    /// Rename/move a note.
    pub fn rename_note(&self, old_rel: &str, new_rel: &str) -> Result<(), VaultError> {
        let old = self.resolve_in_vault(old_rel)?;
        let new = self.resolve_in_vault(new_rel)?;
        if !old.exists() {
            return Err(VaultError::NotFound(old_rel.into()));
        }
        if new.exists() {
            return Err(VaultError::AlreadyExists(new_rel.into()));
        }
        if let Some(parent) = new.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| VaultError::Write(new_rel.into(), e))?;
        }
        fs::rename(&old, &new).map_err(|e| VaultError::Write(old_rel.into(), e))?;
        Ok(())
    }

    /// Create a directory (and parents) inside the vault. Idempotent.
    pub fn make_dir(&self, rel_path: &str) -> Result<(), VaultError> {
        let full = self.resolve_in_vault(rel_path)?;
        fs::create_dir_all(&full).map_err(|e| VaultError::Write(rel_path.into(), e))?;
        Ok(())
    }

    /// Delete a file or directory. Directories require `recursive = true`
    /// (refuses to silently wipe a non-empty folder).
    pub fn delete_entry(&self, rel_path: &str, recursive: bool) -> Result<(), VaultError> {
        let full = self.resolve_in_vault(rel_path)?;
        let meta = fs::symlink_metadata(&full)
            .map_err(|_| VaultError::NotFound(rel_path.into()))?;
        if meta.is_dir() {
            if !recursive {
                return Err(VaultError::Delete(
                    rel_path.into(),
                    std::io::Error::new(std::io::ErrorKind::Other, "目录非空：需要递归删除"),
                ));
            }
            fs::remove_dir_all(&full).map_err(|e| VaultError::Delete(rel_path.into(), e))
        } else {
            fs::remove_file(&full).map_err(|e| VaultError::Delete(rel_path.into(), e))
        }
    }

    /// Delete a note.
    pub fn delete_note(&self, rel_path: &str) -> Result<(), VaultError> {
        let full = self.resolve_in_vault(rel_path)?;
        if !full.exists() {
            return Err(VaultError::NotFound(rel_path.into()));
        }
        fs::remove_file(&full).map_err(|e| VaultError::Delete(rel_path.into(), e))?;
        Ok(())
    }
}

fn is_hidden(entry: &walkdir::DirEntry) -> bool {
    entry
        .file_name()
        .to_str()
        .map(|s| s.starts_with('.'))
        .unwrap_or(false)
}

// ── Config persistence ──────────────────────────────────────────────────────

/// Extension trait for VaultConfig persistence.
pub trait VaultConfigExt {
    fn save(&self, vault_root: &Path) -> Result<(), VaultError>;
    fn load(vault_root: &Path) -> Result<VaultConfig, VaultError>;
}

impl VaultConfigExt for VaultConfig {
    fn save(&self, vault_root: &Path) -> Result<(), VaultError> {
        let dir = vault_root.join(".noteforge");
        fs::create_dir_all(&dir)
            .map_err(|e| VaultError::ConfigWrite(dir.clone(), e))?;
        let json = serde_json::to_string_pretty(self)
            .map_err(VaultError::ConfigSerialize)?;
        let config_path = dir.join("config.json");
        let tmp = config_path.with_extension("tmp");
        fs::write(&tmp, &json)
            .map_err(|e| VaultError::ConfigWrite(config_path.clone(), e))?;
        fs::rename(&tmp, &config_path)
            .map_err(|e| VaultError::ConfigWrite(config_path, e))?;
        Ok(())
    }

    fn load(vault_root: &Path) -> Result<VaultConfig, VaultError> {
        let config_path = vault_root.join(".noteforge").join("config.json");
        let content = fs::read_to_string(&config_path)
            .map_err(|e| VaultError::ConfigRead(config_path.clone(), e))?;
        serde_json::from_str(&content)
            .map_err(|e| VaultError::ConfigParse(config_path, e))
    }
}

// ── Errors ──────────────────────────────────────────────────────────────────

#[derive(Debug, thiserror::Error)]
pub enum VaultError {
    #[error("not a directory: {0}")]
    NotADirectory(PathBuf),

    #[error("file not found: {0}")]
    NotFound(String),

    #[error("file already exists: {0}")]
    AlreadyExists(String),

    #[error("path escapes vault: {0}")]
    InvalidPath(String),

    #[error("read error: {0}: {1}")]
    Read(String, std::io::Error),

    #[error("write error: {0}: {1}")]
    Write(String, std::io::Error),

    #[error("delete error: {0}: {1}")]
    Delete(String, std::io::Error),

    #[error("walkdir error: {0}")]
    WalkDir(#[from] walkdir::Error),

    #[error("config read error: {0}: {1}")]
    ConfigRead(PathBuf, std::io::Error),

    #[error("config parse error: {0}: {1}")]
    ConfigParse(PathBuf, serde_json::Error),

    #[error("config write error: {0}: {1}")]
    ConfigWrite(PathBuf, std::io::Error),

    #[error("config serialize error: {0}")]
    ConfigSerialize(serde_json::Error),

    #[error("encryption error: {0}")]
    Encryption(String),

    #[error("vault is not encrypted")]
    NotEncrypted,

    #[error("wrong password")]
    WrongPassword,
}

// ── Re-exports ──────────────────────────────────────────────────────────────

// ── Tests ───────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    fn create_smoke_vault() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let vault_path = dir.path().join("vault");
        nf_vaultgen::generate("smoke", 42, dir.path()).unwrap();
        (dir, vault_path)
    }

    #[test]
    fn test_open_vault() {
        let (_tmp, vault_path) = create_smoke_vault();
        let vault = Vault::open(&vault_path).unwrap();
        assert!(vault.root().exists());
    }

    #[test]
    fn test_file_tree_counts_notes() {
        let (_tmp, vault_path) = create_smoke_vault();
        let vault = Vault::open(&vault_path).unwrap();
        let tree = vault.file_tree().unwrap();
        let notes = tree.iter().filter(|e| e.path.ends_with(".md")).count();
        assert_eq!(notes, 50);
    }

    #[test]
    fn test_read_note() {
        let (_tmp, vault_path) = create_smoke_vault();
        let vault = Vault::open(&vault_path).unwrap();
        let tree = vault.file_tree().unwrap();
        let first_md = tree.iter().find(|e| e.path.ends_with(".md")).unwrap();
        let content = vault.read_note(&first_md.path).unwrap();
        assert!(!content.is_empty());
    }

    #[test]
    fn test_write_note_atomic() {
        let (_tmp, vault_path) = create_smoke_vault();
        let vault = Vault::open(&vault_path).unwrap();
        vault.write_note("test-atomic.md", b"hello world").unwrap();
        let content = vault.read_note("test-atomic.md").unwrap();
        assert_eq!(content, b"hello world");
    }

    #[test]
    fn test_create_and_delete_note() {
        let (_tmp, vault_path) = create_smoke_vault();
        let vault = Vault::open(&vault_path).unwrap();
        vault.create_note("new-note.md").unwrap();
        assert!(vault.root().join("new-note.md").exists());
        vault.rename_note("new-note.md", "moved-note.md").unwrap();
        assert!(!vault.root().join("new-note.md").exists());
        vault.delete_note("moved-note.md").unwrap();
        assert!(!vault.root().join("moved-note.md").exists());
    }

    #[test]
    fn test_config_persistence() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = VaultConfig::default();
        cfg.save(dir.path()).unwrap();
        let loaded = VaultConfig::load(dir.path()).unwrap();
        assert_eq!(cfg.name, loaded.name);
        assert_eq!(cfg.line_ending, loaded.line_ending);
    }


    #[test]
    fn test_reject_absolute_path_and_parent_traversal() {
        let (_tmp, vault_path) = create_smoke_vault();
        let vault = Vault::open(&vault_path).unwrap();
        let parent = vault_path.parent().unwrap();
        let outside = parent.join("outside-secret.md");
        std::fs::write(&outside, b"secret").unwrap();

        let absolute = outside.to_string_lossy().to_string();
        assert!(matches!(vault.read_note(&absolute), Err(VaultError::InvalidPath(_))));
        assert!(matches!(vault.write_note(&absolute, b"x"), Err(VaultError::InvalidPath(_))));
        assert!(matches!(vault.read_note("../outside-secret.md"), Err(VaultError::InvalidPath(_))));
        assert!(matches!(vault.create_note("../escaped.md"), Err(VaultError::InvalidPath(_))));
        assert!(matches!(vault.delete_note("../outside-secret.md"), Err(VaultError::InvalidPath(_))));
        assert!(matches!(vault.rename_note("../outside-secret.md", "x.md"), Err(VaultError::InvalidPath(_))));
        assert!(matches!(vault.rename_note("x.md", "../escaped.md"), Err(VaultError::InvalidPath(_))));
        // 逃逸路径绝不能被写到 vault 外
        assert!(!parent.join("escaped.md").exists());
        assert_eq!(std::fs::read(&outside).unwrap(), b"secret");
    }

    #[test]
    fn test_resolve_keeps_normal_relative_paths() {
        let (_tmp, vault_path) = create_smoke_vault();
        let vault = Vault::open(&vault_path).unwrap();
        assert_eq!(vault.resolve_in_vault("notes/a.md").unwrap(), vault_path.join("notes/a.md"));
        assert!(vault.resolve_in_vault("a.md").is_ok());
        assert_eq!(vault.resolve_in_vault("dir/./a.md").unwrap(), vault_path.join("dir/a.md"));
    }

    #[test]
    fn test_in_vault_parent_path_is_normalized_not_rejected() {
        let (_tmp, vault_path) = create_smoke_vault();
        let vault = Vault::open(&vault_path).unwrap();
        // 笔记在 reports/sub/、图片写 ../attachments/x.png：合法且归一化到 vault 内
        assert_eq!(
            vault.resolve_in_vault("reports/sub/../attachments/x.png").unwrap(),
            vault_path.join("reports/attachments/x.png")
        );
        assert_eq!(vault.resolve_in_vault("a/../b.md").unwrap(), vault_path.join("b.md"));
        // 但连续回退越过 root 仍必须拒绝
        assert!(matches!(vault.resolve_in_vault("../../outside.md"), Err(VaultError::InvalidPath(_))));
        assert!(matches!(vault.resolve_in_vault("../outside.md"), Err(VaultError::InvalidPath(_))));
    }

    #[test]
    fn test_chinese_note_and_folder_names() {
        let (_tmp, vault_path) = create_smoke_vault();
        let vault = Vault::open(&vault_path).unwrap();
        // 中文文件夹 + 中文笔记名（含空格、书名号）
        vault.make_dir("读书笔记").unwrap();
        assert!(vault.root().join("读书笔记").is_dir());
        vault.create_note("读书笔记/《三体》读后感.md").unwrap();
        assert!(vault.root().join("读书笔记/《三体》读后感.md").is_file());
        vault.write_note("读书笔记/《三体》读后感.md", "黑暗森林".as_bytes()).unwrap();
        assert_eq!(vault.read_note("读书笔记/《三体》读后感.md").unwrap(), "黑暗森林".as_bytes());
        // 中文名重命名
        vault.rename_note("读书笔记/《三体》读后感.md", "读书笔记/《球状闪电》读后感.md").unwrap();
        assert!(vault.root().join("读书笔记/《球状闪电》读后感.md").exists());
        // 树里能拿到中文路径（不丢字符）
        let tree = vault.file_tree().unwrap();
        assert!(tree.iter().any(|e| e.path == "读书笔记/《球状闪电》读后感.md"));
        assert!(tree.iter().any(|e| e.is_dir && e.path == "读书笔记"));
    }

    #[test]
    fn test_delete_entry_file_and_dir() {
        let (_tmp, vault_path) = create_smoke_vault();
        let vault = Vault::open(&vault_path).unwrap();
        vault.make_dir("临时目录").unwrap();
        vault.create_note("临时目录/a.md").unwrap();
        vault.create_note("临时目录/b.md").unwrap();
        // 非递归删非空目录必须被拒绝
        assert!(vault.delete_entry("临时目录", false).is_err());
        // 递归删除成功
        vault.delete_entry("临时目录", true).unwrap();
        assert!(!vault.root().join("临时目录").exists());
        // 删单个文件
        vault.create_note("单文件.md").unwrap();
        vault.delete_entry("单文件.md", false).unwrap();
        assert!(!vault.root().join("单文件.md").exists());
    }

    #[test]
    fn test_make_dir_rejects_escape() {
        let (_tmp, vault_path) = create_smoke_vault();
        let vault = Vault::open(&vault_path).unwrap();
        assert!(matches!(vault.make_dir("../escaped-dir"), Err(VaultError::InvalidPath(_))));
        assert!(matches!(vault.delete_entry("../x", true), Err(VaultError::InvalidPath(_))));
        assert!(!vault_path.parent().unwrap().join("escaped-dir").exists());
    }
}
