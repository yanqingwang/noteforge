import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

/** 面板宽度拖拽手柄：pointer capture 增量拖动，松手时持久化 */
export function DragHandle({ side, onResize, onEnd }: {
  side: "left" | "right";
  onResize: (dx: number) => void;
  onEnd: () => void;
}) {
  const dragging = useRef(false);
  const last = useRef(0);
  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragging.current = true;
    last.current = e.clientX;
    e.currentTarget.setPointerCapture(e.pointerId);
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    e.currentTarget.classList.add("dragging");
  };
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    onResize(e.clientX - last.current);
    last.current = e.clientX;
  };
  const up = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    dragging.current = false;
    e.currentTarget.classList.remove("dragging");
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
    onEnd();
  };
  return (
    <div className={`nf-drag nf-drag-${side}`} onPointerDown={down} onPointerMove={move}
      onPointerUp={up} onPointerCancel={up}
      style={{ width: 5, flexShrink: 0, cursor: "col-resize", background: "transparent",
        marginLeft: side === "right" ? -5 : 0, marginRight: side === "left" ? -5 : 0, zIndex: 5 }} />
  );
}

/** 底部 dock 高度拖拽手柄：垂直增量拖动（向上为正） */
export function VDragHandle({ onResize, onEnd }: {
  onResize: (dy: number) => void;
  onEnd: () => void;
}) {
  const dragging = useRef(false);
  const last = useRef(0);
  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragging.current = true;
    last.current = e.clientY;
    e.currentTarget.setPointerCapture(e.pointerId);
    document.body.style.userSelect = "none";
    document.body.style.cursor = "row-resize";
    e.currentTarget.classList.add("dragging");
  };
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    onResize(e.clientY - last.current);
    last.current = e.clientY;
  };
  const up = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    dragging.current = false;
    e.currentTarget.classList.remove("dragging");
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
    onEnd();
  };
  return (
    <div className="nf-drag" onPointerDown={down} onPointerMove={move}
      onPointerUp={up} onPointerCancel={up}
      style={{ height: 5, width: "100%", flexShrink: 0, cursor: "row-resize", background: "transparent",
        zIndex: 5 }} />
  );
}
export function ImageViewer({ filePath }: { filePath: string }) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    invoke<string>("read_file_data", { path: filePath })
      .then(setDataUrl)
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
  }, [filePath]);
  if (err) return <p style={{ padding: 16, color: "var(--nf-danger)" }}>加载失败: {err}</p>;
  if (!dataUrl) return <p style={{ padding: 16, color: "var(--nf-muted)" }}>加载中...</p>;
  return (
    <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", background: "var(--nf-panel)", overflow: "auto" }}>
      <img src={dataUrl} alt={filePath}
        style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }} />
    </div>
  );
}
