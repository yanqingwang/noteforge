import { useEffect, useState } from "react";
import type { MenuItem } from "./DropdownMenu";

export interface SheetItem {
  label: string;
  icon?: React.ReactNode;
  hint?: string;
  action: () => void;
  /** 有子菜单时，点一下在面板内展开（不关闭面板） */
  submenu?: MenuItem[];
}

/** 「⋯ 更多」底部动作面板：分组列出移动端收起的入口（菜单 / 快速切换 / 命令 / 插件 / 设置…）。 */
export default function MobileSheet({ open, onClose, groups }: {
  open: boolean;
  onClose: () => void;
  groups: { title?: string; items: SheetItem[] }[];
}) {
  const [openSub, setOpenSub] = useState<string | null>(null);
  useEffect(() => { if (!open) setOpenSub(null); }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <>
      <div className="nf-sheet-scrim" onClick={onClose} />
      <div className="nf-sheet" role="dialog" aria-modal="true">
        <div className="nf-sheet-grab" />
        {groups.map((g, gi) => (
          <div key={gi}>
            {g.title && <div className="nf-sheet-title">{g.title}</div>}
            {g.items.map((it, i) => {
              const key = `${gi}-${i}`;
              const expanded = openSub === key;
              return (
                <div key={key}>
                  <button className="nf-sheet-row"
                    onClick={() => {
                      if (it.submenu) { setOpenSub(expanded ? null : key); return; }
                      onClose(); requestAnimationFrame(() => it.action());
                    }}>
                    {it.icon && <span className="nf-sheet-ico">{it.icon}</span>}
                    <span className="nf-sheet-label">{it.label}</span>
                    {it.hint && <span className="nf-sheet-hint">{it.hint}</span>}
                    {it.submenu && <span className="nf-sheet-caret" data-open={expanded}>›</span>}
                  </button>
                  {expanded && it.submenu && (
                    <div className="nf-sheet-sub">
                      {it.submenu.map((m, mi) =>
                        m.divider ? <div key={mi} className="nf-sheet-sub-div" /> : (
                          <button key={mi} className="nf-sheet-subitem" disabled={m.disabled}
                            onClick={() => { if (m.disabled || !m.action) return; onClose(); requestAnimationFrame(() => m.action!()); }}>
                            <span>{m.label}</span>
                            {m.shortcut && <span className="nf-sheet-hint">{m.shortcut}</span>}
                          </button>
                        ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </>
  );
}
