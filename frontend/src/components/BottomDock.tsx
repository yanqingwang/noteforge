import SearchPanel from "./SearchPanel";
import OutlinePanel from "./OutlinePanel";
import TagPanel from "./TagPanel";
import type { TagInfo } from "./TagPanel";
import { VDragHandle } from "./AppHelpers";

export type BottomDockTabId = 'search' | 'outline' | 'tags';

interface BottomDockProps {
  tab: BottomDockTabId;
  onTabChange: (t: BottomDockTabId) => void;
  onClose: () => void;
  height: number;
  onResize: (dy: number) => void;
  onResizeEnd: () => void;
  vaultPath: string;
  activeFile: string | null;
  outlineItems: { level: number; text: string; line: number; pos: number }[];
  tags: unknown[]; // TagInfo[]
  dark: boolean;
  onOpenNote: (p: string) => void;
  onRefreshTags: () => void;
}

const TABS: { id: BottomDockTabId; label: string }[] = [
  { id: 'search', label: '搜索' },
  { id: 'outline', label: '大纲' },
  { id: 'tags', label: '标签' },
];

/** 底部 dock：搜索 / 大纲 / 标签 三个面板，顶部可拖拽调整高度 */
export default function BottomDock(props: BottomDockProps) {
  const {
    tab, onTabChange, onClose, height, onResize, onResizeEnd,
    vaultPath, activeFile, outlineItems, tags, dark, onOpenNote, onRefreshTags,
  } = props;

  return (
    <div style={{
      display: "flex", flexDirection: "column", flexShrink: 0,
      height, minHeight: 0,
      background: "var(--nf-bg)",
      borderTop: "1px solid var(--nf-border)",
    }}>
      <VDragHandle onResize={onResize} onEnd={onResizeEnd} />
      <div className="nf-dock-tabs">
        {TABS.map(t => (
          <button key={t.id} className="nf-dock-tab" data-active={tab === t.id ? "true" : "false"}
            onClick={() => onTabChange(t.id)}>{t.label}</button>
        ))}
        <div className="nf-spacer" />
        <button className="nf-pane-close" onClick={onClose} title="关闭">×</button>
      </div>
      <div className="nf-dock-body">
        {tab === 'search' && <SearchPanel vaultPath={vaultPath} onOpenNote={onOpenNote} />}
        {tab === 'outline' && <OutlinePanel items={outlineItems} dark={dark} />}
        {tab === 'tags' && (
          <TagPanel tags={tags as TagInfo[]} dark={dark} activeFile={activeFile || ""}
            onSelect={onOpenNote} onRefresh={onRefreshTags} />
        )}
      </div>
    </div>
  );
}
