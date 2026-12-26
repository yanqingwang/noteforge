import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { Icon } from "./Icon";
import { Search, FileText } from "lucide-react";

interface SearchPanelProps {
  vaultPath: string;
  onOpenNote: (path: string) => void;
}

export default function SearchPanel({ vaultPath, onOpenNote }: SearchPanelProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{ path: string; excerpt: string }[]>([]);

  const doSearch = async () => {
    if (!query.trim() || !vaultPath) return;
    try {
      const res: { path: string; excerpt: string }[] = await invoke("search_notes", { vaultPath, query });
      setResults(res);
    } catch (e) { console.error(e); }
  };

  return (
    <div style={{ height: "100%", background: "var(--nf-bg)", display: "flex", flexDirection: "column" }}>
      <div style={{ padding: "5px 8px", display: "flex", gap: 6, alignItems: "center",
        borderBottom: "1px solid var(--nf-border)", flexShrink: 0 }}>
        <span style={{ color: "var(--nf-muted)", display: "inline-flex" }}><Icon as={Search} size={13} /></span>
        <input value={query} onChange={e => setQuery(e.target.value)}
               onKeyDown={e => e.key === "Enter" && doSearch()}
               placeholder="搜索内容…（Enter）"
               style={{ flex: 1, padding: "3px 7px", fontSize: 12,
                 background: "var(--nf-bg)", color: "var(--nf-text)",
                 border: "1px solid var(--nf-border)", borderRadius: "var(--nf-radius)", outline: "none" }} />
        <button className="nf-btn" onClick={doSearch}>搜索</button>
      </div>
      <div style={{ flex: 1, overflowY: "auto", minHeight: 0 }}>
        {results.map(r => (
          <div key={r.path} className="nf-popover-item" onClick={() => onOpenNote(r.path)}
               style={{ borderRadius: 0, borderBottom: "1px solid var(--nf-border)",
                 flexDirection: "column", alignItems: "stretch", gap: 2, padding: "6px 12px" }}>
            {/* 文件名始终左对齐、独占一行：摘要放右侧会把标题挤成右对齐，长中文路径还会被截断 */}
            <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
              <span style={{ display: "inline-flex", color: "var(--nf-muted)", flexShrink: 0 }}><Icon as={FileText} size={13} /></span>
              <span style={{ flex: 1, minWidth: 0, textAlign: "left",
                overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.path}</span>
            </div>
            {r.excerpt && (
              <span className="nf-faint" style={{ fontSize: 11, textAlign: "left", marginLeft: 19,
                overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.excerpt}</span>
            )}
          </div>
        ))}
        {results.length === 0 && <div style={{ padding: "10px 12px", fontSize: 12, color: "var(--nf-faint)" }}>输入关键词后按 Enter 搜索</div>}
      </div>
    </div>
  );
}
