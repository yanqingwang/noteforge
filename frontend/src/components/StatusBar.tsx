import { memo, type ReactNode } from "react";
import type { CursorInfo } from "../editor/bridge";

interface StatusBarProps {
  text: string;
  right?: ReactNode;
  /** 光标 / 选区信息（编辑器提供） */
  cursor?: CursorInfo | null;
  /** 编辑模式标识（如「源码」「分栏」） */
  mode?: string;
  /** 文档字数 */
  wordCount?: number;
}

const StatusBar = memo(function StatusBar({ text, right, cursor, mode, wordCount }: StatusBarProps) {
  return (
    <div className="nf-status" style={{ padding: "4px 12px", background: "var(--nf-chrome)", borderTop: "1px solid var(--nf-border)", fontSize: 12, color: "var(--nf-muted)", display: "flex", alignItems: "center", gap: 8 }}>
      <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{text}</span>
      {cursor && (
        <span style={{ flexShrink: 0, display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ color: "var(--nf-faint)" }}>Ln {cursor.line}, Col {cursor.col}</span>
          {cursor.selected > 0 && (
            <span style={{ color: "var(--nf-accent)" }}>选区 {cursor.selected} 字</span>
          )}
        </span>
      )}
      {mode && (
        <span style={{ flexShrink: 0, color: "var(--nf-muted)" }}>{mode}</span>
      )}
      {typeof wordCount === "number" && (
        <span style={{ flexShrink: 0, color: "var(--nf-faint)" }}>{wordCount} 字</span>
      )}
      {right}
    </div>
  );
});

export default StatusBar;
