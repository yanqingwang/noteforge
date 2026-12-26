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
  /** 插件加载失败数量：常驻徽标，点开插件管理；不被下一条状态覆盖 */
  pluginErrors?: number;
  onPluginErrorsClick?: () => void;
}

const StatusBar = memo(function StatusBar({ text, right, cursor, mode, wordCount, pluginErrors = 0, onPluginErrorsClick }: StatusBarProps) {
  return (
    <div className="nf-status" style={{ padding: "4px 12px", background: "var(--nf-chrome)", borderTop: "1px solid var(--nf-border)", fontSize: 12, color: "var(--nf-muted)", display: "flex", alignItems: "center", gap: 8 }}>
      <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{text}</span>
      {pluginErrors > 0 && (
        <button className="nf-status-error" onClick={onPluginErrorsClick}
          title="有插件加载失败，点击查看插件管理里的具体错误">
          ⚠ {pluginErrors} 个插件加载失败
        </button>
      )}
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
