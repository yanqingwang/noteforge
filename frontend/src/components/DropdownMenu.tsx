import { useState, useRef, useEffect } from "react";

export interface MenuItem {
  label?: string;
  shortcut?: string;
  action?: () => void;
  divider?: boolean;
  disabled?: boolean;
}

interface DropdownMenuProps {
  label: React.ReactNode;
  items: MenuItem[];
}

export default function DropdownMenu({ label, items }: DropdownMenuProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", handler);
    return () => window.removeEventListener("mousedown", handler);
  }, [open]);

  return (
    <div ref={ref} style={{ position: "relative", display: "inline-block" }}>
      <span style={{ padding: "4px 8px", cursor: "pointer", borderRadius: 4, color: "var(--nf-text)", fontSize: 13, display: "inline-flex", alignItems: "center" }}
        onClick={() => setOpen(!open)}
        onMouseEnter={e => (e.currentTarget.style.background = "var(--nf-hover)")}
        onMouseLeave={e => (e.currentTarget.style.background = "")}>
        {label}
      </span>
      {open && (
        <div className="nf-popover" style={{
          position: "absolute", top: "100%", left: 0, minWidth: 200,
          padding: 4, zIndex: 1000,
        }}>
          {items.map((item, i) =>
            item.divider ? (
              <div key={i} className="nf-popover-divider" />
            ) : (
              <div key={i} onClick={() => { if (!item.disabled && item.action) { item.action(); setOpen(false); } }}
                className="nf-popover-item"
                data-disabled={item.disabled ? "true" : "false"}
                style={{ padding: "6px 12px", fontSize: 13 }}
                onMouseEnter={e => { if (!item.disabled) e.currentTarget.style.background = "var(--nf-hover)"; }}
                onMouseLeave={e => { e.currentTarget.style.background = ""; }}>
                <span>{item.label}</span>
                {item.shortcut && <span className="nf-shortcut">{item.shortcut}</span>}
              </div>
            )
          )}
        </div>
      )}
    </div>
  );
}
