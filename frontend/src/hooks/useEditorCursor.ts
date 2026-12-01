import { useEffect, useRef, useState } from "react";
import { editorBridge } from "../editor/bridge";
import type { CursorInfo } from "../editor/bridge";

/**
 * 订阅编辑器的光标 / 选区状态。
 * - activeFile 为 null 时返回 null
 * - 切换文件时清空旧信息（等新文件首次 emit 后再填充）
 */
export function useEditorCursor(activeFile: string | null): CursorInfo | null {
  const [info, setInfo] = useState<CursorInfo | null>(null);
  const fileRef = useRef(activeFile);

  useEffect(() => {
    // 子组件的挂载 effect 先于父组件，首帧 emit 会被错过；用缓存补上
    setInfo(editorBridge.lastCursor);
    const listener = (next: CursorInfo) => setInfo(next);
    editorBridge.cursorListeners.push(listener);
    return () => {
      editorBridge.cursorListeners = editorBridge.cursorListeners.filter(f => f !== listener);
    };
  }, []);

  // 文件切换：清空旧状态
  useEffect(() => {
    if (fileRef.current !== activeFile) {
      fileRef.current = activeFile;
      setInfo(null);
    }
  }, [activeFile]);

  if (!activeFile) return null;
  return info;
}

export default useEditorCursor;
