/**
 * 原生 HTML 查看器（参照 html-effectiveness 插件的 HEHTMLView 单文件 HTML 方案）。
 *
 * - 预览：完整文档（含 head/style）渲染于 sandbox iframe；src/href 与 CSS url()
 *   中的相对路径改写为 data URL —— 图片/字体走 read_file_data，
 *   css/js/html 走 read_file + base64，避免依赖 asset 协议与路径基准问题。
 * - 编辑：textarea 源码编辑，Ctrl+S / 保存按钮写回 vault，切回预览即时生效。
 * - 缩放：工具栏 − / % / + / ↺（与 HE 插件查看器一致），加载后按内容宽度自适应。
 */
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "./Icon";
import { Pencil, Eye, Save, Search as SearchIcon } from "lucide-react";
import { dirOf, rewriteHtml } from "../utils/htmlAssets";

interface HtmlViewerProps {
  /** vault 内相对路径（以 .html/.htm 结尾） */
  filePath: string;
  /** 状态栏回调（保存/失败提示） */
  onStatus?: (msg: string) => void;
}

const HtmlViewer = memo(function HtmlViewer({ filePath, onStatus }: HtmlViewerProps) {
  const [mode, setMode] = useState<"preview" | "edit">("preview");
  const [raw, setRaw] = useState("");
  const [rendered, setRendered] = useState("");
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [errMsg, setErrMsg] = useState("");
  const [dirty, setDirty] = useState(false);
  const [zoom, setZoom] = useState(1);
  const userZoomed = useRef(false);
  const seq = useRef(0);
  // 最新回调的 ref 镜像：避免父组件每次渲染都触发重新加载
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;

  const build = useCallback(
    async (text: string) => {
      const my = ++seq.current;
      const out = await rewriteHtml(text, dirOf(filePath));
      if (my === seq.current) {
        setRendered(out);
        setPhase("ready");
      }
    },
    [filePath],
  );

  // 打开文件：读原文 → 生成预览
  useEffect(() => {
    let alive = true;
    setMode("preview");
    setDirty(false);
    setZoom(1);
    userZoomed.current = false;
    setPhase("loading");
    setErrMsg("");
    invoke<string>("read_file", { path: filePath })
      .then((t) => {
        if (!alive) return;
        setRaw(t);
        return build(t);
      })
      .catch((e) => {
        if (!alive) return;
        setErrMsg(String(e));
        setPhase("error");
        onStatusRef.current?.(`❌ 打开失败: ${filePath}`);
      });
    return () => {
      alive = false;
    };
  }, [filePath, build]);

  const save = useCallback(async () => {
    try {
      await invoke("write_note", { notePath: filePath, content: raw });
      setDirty(false);
      onStatus?.(`✅ 已保存: ${filePath}`);
      await build(raw);
    } catch (e) {
      onStatus?.(`❌ 保存失败: ${e}`);
    }
  }, [filePath, raw, build, onStatus]);

  const toggleMode = () => {
    if (mode === "preview") {
      setMode("edit");
    } else {
      setMode("preview");
      if (dirty) void build(raw); // 未保存的编辑也先按最新内容预览
    }
  };

  const applyZoom = (z: number) => {
    userZoomed.current = true;
    setZoom(Math.min(3, Math.max(0.3, z)));
  };

  // 预览加载后按内容宽度自适应（未手动缩放时）
  const onIframeLoad = (e: React.SyntheticEvent<HTMLIFrameElement>) => {
    if (userZoomed.current) return;
    try {
      const doc = e.currentTarget.contentDocument;
      const w = doc?.documentElement?.scrollWidth || 0;
      const vw = e.currentTarget.clientWidth || 1;
      if (w > vw + 4) setZoom(Math.max(0.3, vw / w));
    } catch {
      /* jsdom/沙箱下不可访问时忽略 */
    }
  };

  const btn: React.CSSProperties = {
    padding: "2px 8px", border: "1px solid var(--nf-border)", borderRadius: 3, cursor: "pointer",
    background: "var(--nf-bg)", fontSize: 12, color: "var(--nf-text)",
  };

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0, overflow: "hidden" }}>
      {/* 工具栏 */}
      <div style={{ display: "flex", alignItems: "center", padding: "4px 8px", gap: 4,
        background: "var(--nf-surface)", borderBottom: "1px solid var(--nf-border)", fontSize: 12 }}>
        <button onClick={toggleMode} style={{ ...btn, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 4 }}>
          {mode === "preview" ? <><Icon as={Pencil} size={12} /> 编辑</> : <><Icon as={Eye} size={12} /> 预览</>}
        </button>
        {mode === "edit" && (
          <button onClick={save} style={{ ...btn, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 4 }}>
            <Icon as={Save} size={12} /> 保存 (Ctrl+S)
          </button>
        )}
        {dirty && <span style={{ color: "var(--nf-warning)" }}>● 未保存</span>}
        <div style={{ flex: 1 }} />
        <span style={{ color: "var(--nf-muted)", display: "inline-flex" }}><Icon as={SearchIcon} size={13} /></span>
        <button onClick={() => applyZoom(zoom - 0.1)} style={btn}>−</button>
        <span style={{ minWidth: 40, textAlign: "center", color: "var(--nf-muted)" }}>{Math.round(zoom * 100)}%</span>
        <button onClick={() => applyZoom(zoom + 0.1)} style={btn}>+</button>
        <button onClick={() => { userZoomed.current = false; setZoom(1); }} style={btn}>↺</button>
      </div>

      {/* 主体 */}
      {mode === "edit" ? (
        <textarea
          value={raw}
          spellCheck={false}
          onChange={(e) => { setRaw(e.target.value); setDirty(true); }}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
              e.preventDefault();
              e.stopPropagation();
              void save();
            }
          }}
          style={{
            flex: 1, width: "100%", boxSizing: "border-box", border: "none", outline: "none",
            resize: "none", padding: 12, fontSize: 13, lineHeight: 1.6,
            fontFamily: "ui-monospace, Menlo, Consolas, monospace",
            background: "var(--nf-bg)", color: "var(--nf-text)",
          }}
        />
      ) : (
        <div style={{ flex: 1, overflow: "hidden", background: "var(--nf-bg)" }}>
          {phase === "loading" && (
            <p style={{ padding: 16, color: "var(--nf-muted)" }}>加载中...</p>
          )}
          {phase === "error" && (
            <p style={{ padding: 16, color: "red" }}>加载失败: {errMsg}</p>
          )}
          {phase === "ready" && (
            <iframe
              title={filePath}
              sandbox="allow-scripts allow-same-origin"
              srcDoc={rendered}
              onLoad={onIframeLoad}
              style={{
                width: `${100 / zoom}%`,
                height: `${100 / zoom}%`,
                transform: `scale(${zoom})`,
                transformOrigin: "top left",
                border: "none",
                display: "block",
              }}
            />
          )}
        </div>
      )}
    </div>
  );
});

export default HtmlViewer;
