/**
 * 静态外壳：只用真实 CSS 类名拼出手机端顶部栏 / 抽屉 / 底部面板的骨架，
 * 不依赖 CodeMirror 与 IPC —— 用来在浏览器里核对布局与配色（不参与打包）。
 */
import { useState } from "react";
import { Icon } from "../src/components/Icon";
import {
  Folder, Plus, MoreHorizontal, ChevronDown, X, Search, Command, Save,
  PanelLeft, Blocks, Settings, Puzzle, Info, SaveAll,
} from "lucide-react";

const FILES = ["欢迎使用 NoteForge.md", "周报 2026-12.md", "日记", "会议记录.md", "读书笔记.md"];

export default function Shell() {
  const q = new URLSearchParams(location.search);
  if (q.get("dark") === "1") document.documentElement.setAttribute("data-nf-theme", "dark");
  const tier = q.get("tier") || "compact";
  const [drawer, setDrawer] = useState(q.get("drawer") === "1");
  const [sheet, setSheet] = useState(q.get("sheet") === "1");
  const [tab, setTab] = useState("files");
  const [mode, setMode] = useState("live");
  const listVisible = tier === "compact" ? drawer : true;

  return (
    <div className="nf-app">
      <div className={tier === "compact" ? "nf-toolbar" : "nf-toolbar nf-wide"}>
        <button className="nf-ib" onClick={() => setDrawer(true)}><Icon as={Folder} size={21} /></button>
        <button className="nf-title"><span>欢迎使用 NoteForge</span><Icon as={ChevronDown} size={14} /></button>
        {tier !== "compact" && <div className="nf-spacer" />}
        <div className="nf-pill">
          <select value={mode} onChange={e => setMode(e.target.value)}>
            <option value="live">即输即显</option>
            <option value="source">源码</option>
            <option value="preview">预览</option>
            {tier !== "compact" && <option value="split">分栏</option>}
          </select>
          <Icon as={ChevronDown} size={13} />
        </div>
        <button className="nf-ib"><Icon as={Plus} size={21} /></button>
        <button className="nf-ib" onClick={() => setSheet(true)}><Icon as={MoreHorizontal} size={21} /></button>
      </div>

      <div style={{ display: "flex", flex: 1, overflow: "hidden" }}>
        {tier === "expanded" && (
          <div className="nf-rail">
            <button className="nf-rail-btn" title="文件"><Icon as={Folder} size={18} /></button>
            <button className="nf-rail-btn" title="快速切换"><Icon as={Search} size={18} /></button>
            <button className="nf-rail-btn" title="命令面板"><Icon as={Command} size={18} /></button>
            <div className="nf-spacer" />
            <button className="nf-rail-btn" title="设置"><Icon as={Settings} size={18} /></button>
          </div>
        )}
        {tier === "compact" && drawer && <div className="nf-sidebar-scrim" onClick={() => setDrawer(false)} />}
        {listVisible && (
          <div className="nf-sidebar" style={{ width: tier === "compact" ? 260 : 300 }}>
            {tier === "compact" && (
              <div className="nf-drawer-head">
                <span>我的笔记</span>
                <button className="nf-ib" onClick={() => setDrawer(false)}><Icon as={X} size={20} /></button>
              </div>
            )}
            <div className="nf-sidebar-tabs">
              {[["files", "文件", Folder], ["outline", "大纲", PanelLeft], ["tags", "标签", Puzzle]].map(([k, label, ic]) => (
                <button key={k as string} className="nf-sidebar-tab" data-active={tab === k} onClick={() => setTab(k as string)}>
                  <Icon as={ic as any} size={14} /> {label as string}
                </button>
              ))}
            </div>
            <div className="nf-ft nf-ft-focus">
              <div style={{ display: "flex", gap: 8, padding: "8px 10px", borderBottom: "1px solid var(--nf-border)" }}>
                <button className="nf-ft-act">＋ 文件夹</button>
              </div>
              <div style={{ flex: 1, overflowY: "auto", padding: "4px 0" }}>
                {FILES.map((f, i) => (
                  <div key={f} className="frow" data-active={i === 0}
                    style={{ display: "flex", alignItems: "center", gap: 10, height: 48, padding: "0 14px", fontSize: 15,
                      background: i === 0 ? "var(--nf-selected)" : undefined }}>
                    <Icon as={Folder} size={19} />
                    <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f}</span>
                    <span style={{ fontSize: 12, color: "var(--nf-muted)" }}>20:09</span>
                  </div>
                ))}
              </div>
            </div>
            {tier === "compact" && <button className="nf-fab"><Icon as={Plus} size={26} /></button>}
          </div>
        )}

        <div style={{ flex: 1, overflow: "auto", padding: "18px 20px" }}>
          <div className="markdown-body">
            <h1>欢迎使用 NoteForge</h1>
            <p>这是你的第一本笔记库，所有内容都保存在应用本地沙箱里，离线、秒开、纯 Markdown。</p>
            <h2>试试即输即显</h2>
            <p>下面这张表不需要点「编辑」，直接点进单元格就能打字：</p>
            <table>
              <tr><th>星期</th><th>计划</th><th>状态</th></tr>
              <tr><td>周一</td><td>整理上周会议记录</td><td>✅</td></tr>
              <tr><td>周二</td><td>写产品方案 v2</td><td>🚧</td></tr>
            </table>
          </div>
        </div>
      </div>

      {sheet && (
        <>
          <div className="nf-sheet-scrim" onClick={() => setSheet(false)} />
          <div className="nf-sheet">
            <div className="nf-sheet-grab" />
            <button className="nf-sheet-row"><span className="nf-sheet-ico"><Icon as={Search} size={20} /></span><span className="nf-sheet-label">快速切换</span><span className="nf-sheet-hint">搜索笔记</span></button>
            <button className="nf-sheet-row"><span className="nf-sheet-ico"><Icon as={Command} size={20} /></span><span className="nf-sheet-label">命令面板</span></button>
            <div className="nf-sheet-title">菜单</div>
            <button className="nf-sheet-row"><span className="nf-sheet-ico"><Icon as={Folder} size={20} /></span><span className="nf-sheet-label">文件</span><span className="nf-sheet-caret" data-open="true">›</span></button>
            <div className="nf-sheet-sub">
              <button className="nf-sheet-subitem"><span>新建笔记</span><span className="nf-sheet-hint">Ctrl+N</span></button>
              <button className="nf-sheet-subitem"><span>保存</span><span className="nf-sheet-hint">Ctrl+S</span></button>
              <div className="nf-sheet-sub-div" />
              <button className="nf-sheet-subitem" disabled><span>导出为 PDF</span></button>
            </div>
            <button className="nf-sheet-row"><span className="nf-sheet-ico"><Icon as={SaveAll} size={20} /></span><span className="nf-sheet-label">保存</span></button>
            <div className="nf-sheet-title">插件与设置</div>
            <button className="nf-sheet-row"><span className="nf-sheet-ico"><Icon as={Blocks} size={20} /></span><span className="nf-sheet-label">插件管理 / 市场…</span></button>
            <button className="nf-sheet-row"><span className="nf-sheet-ico"><Icon as={Settings} size={20} /></span><span className="nf-sheet-label">设置</span></button>
          </div>
        </>
      )}
    </div>
  );
}
