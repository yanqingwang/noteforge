/**
 * obsidianRuntime 的集成测试（mock 掉 Tauri invoke）。
 *
 * 覆盖的是「真机上最容易出错的那条链」：读 manifest/main.js → CJS 求值 →
 * 插件构造 → onload → 命令/视图/设置页进入 UI 可见的列表。
 */

import { describe, it, expect, beforeEach, vi } from "vitest";

const PLUGIN_MAIN = `
var obsidian = require("obsidian");
class Demo extends obsidian.Plugin {
  onload() {
    this.addCommand({ id: "hello", name: "打招呼", callback: () => { globalThis.__nfPluginRan = true; } });
    this.registerView("demo-view", (leaf) => {
      const { ItemView } = obsidian;
      return new (class extends ItemView {
        constructor(l) { super(l); this.contentEl.textContent = "demo view body"; }
        getViewType() { return "demo-view"; }
        getDisplayText() { return "Demo 视图"; }
      })(leaf);
    });
    this.addSettingTab(new (class extends obsidian.PluginSettingTab {
      display() { this.containerEl.textContent = "demo settings"; }
    })(this.app, this));
    this.addRibbonIcon("star", "Demo 图标", () => {});
    this.registerEditorExtension({ name: "demo-ext" });
  }
}
module.exports = Demo;
`;

const VAULT = "/tmp/nf-test-vault";

const FILES: Record<string, string> = {
  ".obsidian/plugins/demo/manifest.json": JSON.stringify({
    id: "demo", name: "Demo 插件", version: "1.2.3", description: "测试用", author: "t",
  }),
  ".obsidian/plugins/demo/main.js": PLUGIN_MAIN,
  ".obsidian/plugins/demo/styles.css": ".demo-style{color:red}",
  ".obsidian/plugins/off/manifest.json": JSON.stringify({ id: "off", name: "未启用", version: "0.1" }),
  ".obsidian/plugins/off/main.js": "throw new Error('不应被加载');",
  ".obsidian/community-plugins.json": JSON.stringify(["demo"]),
  "A.md": "# A",
};

/**
 * 把 invoke mock 成读一张内存文件表。
 * vi.mock 会被提升到顶层，所以共享状态要用 vi.hoisted 暴露出来。
 */
const mocks = vi.hoisted(() => ({ files: {} as Record<string, string> }));
// 内置插件目录的内容（与 vault 文件表分开，模拟「随应用打包」）。默认空，
// 需要验证内置链路的用例自己往 mocksBuiltin.files 里塞文件。
const mocksBuiltin = vi.hoisted(() => ({ files: {} as Record<string, string>, dir: "" as string | null }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, unknown>) => {
    const files = mocks.files;
    switch (cmd) {
      case "list_plugins": {
        // 与 Rust 端一致：路径都是 vault 相对路径
        const prefix = ".obsidian/plugins/";
        const enabled = JSON.parse(files[".obsidian/community-plugins.json"] ?? "[]") as string[];
        const out: unknown[] = [];
        for (const [path, content] of Object.entries(files)) {
          if (!path.startsWith(prefix) || !path.endsWith("manifest.json")) continue;
          const id = path.slice(prefix.length).split("/")[0];
          const mf = JSON.parse(content) as Record<string, string>;
          out.push({
            id,
            name: mf.name,
            version: mf.version,
            description: mf.description ?? "",
            author: mf.author ?? "",
            enabled: enabled.includes(id),
            has_main: files[`${prefix}${id}/main.js`] !== undefined,
            bytes: files[`${prefix}${id}/main.js`]?.length ?? 0,
            builtin: false,
            source: "user",
          });
        }
        // 追加内置插件（默认启用；.builtin-enabled.json 里存的是禁用 id）
        const disabled = (() => {
          try {
            return JSON.parse(files[".obsidian/plugins/.builtin-enabled.json"] ?? "[]") as string[];
          } catch {
            return [];
          }
        })();
        const userIds = new Set(out.map((p) => (p as { id: string }).id));
        for (const [path, content] of Object.entries(mocksBuiltin.files)) {
          if (!path.endsWith("manifest.json")) continue;
          const id = path.split("/")[0];
          if (userIds.has(id)) continue;
          const mf = JSON.parse(content) as Record<string, string>;
          out.push({
            id,
            name: mf.name,
            version: mf.version,
            description: mf.description ?? "",
            author: mf.author ?? "",
            enabled: !disabled.includes(id),
            has_main: mocksBuiltin.files[`${id}/main.js`] !== undefined,
            bytes: mocksBuiltin.files[`${id}/main.js`]?.length ?? 0,
            builtin: true,
            source: "builtin",
          });
        }
        return out;
      }
      case "read_file": {
        const p = String(args.path);
        if (p in files) return files[p];
        // 用户目录没有 → 回落内置插件目录（与 Rust read_file 行为一致）
        const m = /^\.obsidian\/plugins\/(.+)$/.exec(p);
        if (m && m[1] in mocksBuiltin.files) return mocksBuiltin.files[m[1]];
        throw new Error(`文件不存在: ${p}`);
      }
      case "builtin_plugins_dir_cmd":
        return mocksBuiltin.dir;
      case "get_file_tree": {
        // 与 Rust 端 FileEntry 一致：vault 相对路径 + is_dir/size/modified
        return Object.entries(files)
          .filter(([p]) => !p.startsWith(".obsidian/"))
          .map(([p, c]) => ({ path: p, is_dir: false, size: c.length, modified: 1 }));
      }
      case "list_dir": {
        // Vault 索引走 host.fs.list（与 Rust 端 list_dir 同形）
        const dir = String(args.path ?? "").replace(/\/+$/, "");
        const seen = new Map<string, { path: string; is_dir: boolean; size: number; modified: number }>();
        for (const [p, c] of Object.entries(files)) {
          if (p.startsWith(".obsidian/")) continue;
          if (dir && !p.startsWith(dir + "/")) continue;
          const rest = dir ? p.slice(dir.length + 1) : p;
          const head = rest.split("/")[0];
          const path = dir ? `${dir}/${head}` : head;
          const isDir = rest.includes("/");
          const prev = seen.get(path);
          seen.set(path, {
            path,
            is_dir: isDir || !!prev?.is_dir,
            size: isDir ? 0 : c.length,
            modified: 1,
          });
        }
        return [...seen.values()];
      }
      default:
        throw new Error(`未 mock 的命令: ${cmd}`);
    }
  },
}));


describe("obsidianRuntime 集成", () => {
  beforeEach(() => {
    vi.resetModules();
    mocks.files = { ...FILES };
    mocksBuiltin.files = {};
    mocksBuiltin.dir = null;
  });

  it("加载启用插件并暴露命令/视图/设置页", async () => {
    const { obsidianRuntime } = await import("./obsidianRuntime");
    await obsidianRuntime.init({
      vaultPath: () => VAULT,
      activeFile: () => `${VAULT}/A.md`,
      openFile: async () => undefined,
      ensureViewContainer: async () => null,
    });

    const list = obsidianRuntime.list();
    expect(list.map((p) => p.id).sort()).toEqual(["demo", "off"]);

    const demo = list.find((p) => p.id === "demo")!;
    expect(demo.error).toBeNull();
    expect(demo.loaded).toBe(true);
    expect(demo.version).toBe("1.2.3");
    expect(demo.commands).toEqual(["打招呼"]);
    expect(demo.views).toContain("demo-view");
    expect(demo.hasSettings).toBe(true);

    // 未启用的插件不能被加载（main.js 里有 throw，被加载就会暴露）
    expect(list.find((p) => p.id === "off")!.loaded).toBe(false);

    // 命令要出现在宿主可枚举的列表里
    const cmds = obsidianRuntime.commands();
    expect(cmds.map((c) => c.id)).toContain("demo:hello");
    // 插件命令带「[插件]」前缀；宿主核心命令（editor:save-file 等）不带
    expect(cmds.find((c) => c.id === "demo:hello")!.name).toContain("[插件]");
    expect(cmds.find((c) => c.id === "editor:save-file")!.name).not.toContain("[插件]");

    // 设置页能渲染出内容
    const tabs = obsidianRuntime.settingTabsOf("demo");
    expect(tabs).toHaveLength(1);
    expect(tabs[0].el.textContent).toContain("demo settings");

    obsidianRuntime.dispose();
  });

  it("执行插件命令会真的调用插件的 callback", async () => {
    const { obsidianRuntime } = await import("./obsidianRuntime");
    await obsidianRuntime.init({
      vaultPath: () => VAULT,
      activeFile: () => null,
      openFile: async () => undefined,
      ensureViewContainer: async () => null,
    });
    const cmd = obsidianRuntime.commands().find((c) => c.id === "demo:hello")!;
    (globalThis as Record<string, unknown>).__nfPluginRan = false;
    cmd.run();
    expect((globalThis as Record<string, unknown>).__nfPluginRan).toBe(true);
    obsidianRuntime.dispose();
  });

  it("插件的 styles.css 会被注入，且 unload 后移除", async () => {
    const { obsidianRuntime } = await import("./obsidianRuntime");
    await obsidianRuntime.init({
      vaultPath: () => VAULT,
      activeFile: () => null,
      openFile: async () => undefined,
      ensureViewContainer: async () => null,
    });
    const style = document.querySelector<HTMLStyleElement>('style[data-noteforge-plugin="demo"]');
    expect(style?.textContent).toContain(".demo-style");
    obsidianRuntime.dispose();
    await new Promise((r) => setTimeout(r, 0));
    expect(document.querySelector('style[data-noteforge-plugin="demo"]')).toBeNull();
  });

  it("内置插件（只存在于随应用打包的目录）会被合并进列表并从内置目录加载", async () => {
    // 模拟：vault-agent 不在用户插件目录，只在 builtin-plugins 里
    mocksBuiltin.dir = "/app/resources/builtin-plugins";
    mocksBuiltin.files = {
      "vault-agent/manifest.json": JSON.stringify({
        id: "vault-agent", name: "AI Vault Agent CN", version: "0.3.9", description: "内置 AI 助手", author: "rosswang",
      }),
      "vault-agent/main.js": `
        var obsidian = require("obsidian");
        class VA extends obsidian.Plugin {
          onload() { this.addCommand({ id: "open-agent", name: "打开智能体", callback: () => {} }); }
        }
        module.exports = VA;
      `,
      "vault-agent/styles.css": ".va-root{display:flex}",
    };
    const { obsidianRuntime } = await import("./obsidianRuntime");
    await obsidianRuntime.init({
      vaultPath: () => VAULT,
      activeFile: () => null,
      openFile: async () => undefined,
      ensureViewContainer: async () => null,
    });
    const va = obsidianRuntime.list().find((p) => p.id === "vault-agent")!;
    expect(va).toBeTruthy();
    expect(va.builtin).toBe(true);
    expect(va.source).toBe("builtin");
    expect(va.loaded).toBe(true);
    expect(va.error).toBeNull();
    expect(va.commands).toContain("打开智能体");
    // 内置插件的 styles.css 同样注入
    expect(document.querySelector('style[data-noteforge-plugin="vault-agent"]')?.textContent).toContain(".va-root");
    obsidianRuntime.dispose();
  });

  it("askAi 打开内置 AI Vault 面板并把上下文预填进输入框（不自动发送）", async () => {
    mocksBuiltin.dir = "/app/resources/builtin-plugins";
    mocksBuiltin.files = {
      "vault-agent/manifest.json": JSON.stringify({
        id: "vault-agent", name: "AI Vault Agent CN", version: "0.3.9", description: "内置 AI 助手", author: "rosswang",
      }),
      "vault-agent/main.js": `
        var obsidian = require("obsidian");
        class VA extends obsidian.Plugin {
          onload() {
            this.addCommand({ id: "open-agent", name: "打开智能体", callback: () => {
              const ta = document.createElement("textarea");
              ta.className = "va-input";
              document.body.appendChild(ta);
            } });
          }
        }
        module.exports = VA;
      `,
    };
    const { obsidianRuntime } = await import("./obsidianRuntime");
    await obsidianRuntime.init({
      vaultPath: () => VAULT,
      activeFile: () => null,
      openFile: async () => undefined,
      ensureViewContainer: async () => null,
    });
    await obsidianRuntime.askAi("请分析 [[A.md]]：\n> 摘要\n");
    const ta = document.querySelector<HTMLTextAreaElement>("textarea.va-input");
    expect(ta?.value).toBe("请分析 [[A.md]]：\n> 摘要\n");
    expect(document.activeElement).toBe(ta);
    expect(ta?.selectionStart).toBe(ta?.value.length);
    ta?.remove();
    obsidianRuntime.dispose();
  });

  it("加载失败的插件要报告错误而不是整体崩掉", async () => {
    vi.resetModules();
    mocks.files = {
      ...FILES,
      ".obsidian/plugins/broken/manifest.json": JSON.stringify({ id: "broken", name: "坏插件", version: "0" }),
      ".obsidian/plugins/broken/main.js": "module.exports = class { constructor(){ throw new Error('boom'); } };",
      ".obsidian/community-plugins.json": JSON.stringify(["demo", "broken"]),
    };
    const { obsidianRuntime } = await import("./obsidianRuntime");
    await obsidianRuntime.init({
      vaultPath: () => VAULT,
      activeFile: () => null,
      openFile: async () => undefined,
      ensureViewContainer: async () => null,
    });
    const broken = obsidianRuntime.list().find((p) => p.id === "broken")!;
    expect(broken.loaded).toBe(false);
    expect(broken.error).toContain("boom");
    // 其它插件照常工作
    expect(obsidianRuntime.list().find((p) => p.id === "demo")!.loaded).toBe(true);
    obsidianRuntime.dispose();
  });

  it("openView 把插件视图挂进宿主给的容器", async () => {
    const { obsidianRuntime } = await import("./obsidianRuntime");
    const host = document.createElement("div");
    document.body.appendChild(host);
    await obsidianRuntime.init({
      vaultPath: () => VAULT,
      activeFile: () => null,
      openFile: async () => undefined,
      ensureViewContainer: async () => host,
    });
    await obsidianRuntime.openView("demo-view");
    expect(host.childNodes.length).toBeGreaterThan(0);
    expect(host.textContent ?? "").toContain("demo view body");
    obsidianRuntime.dispose();
    host.remove();
  });

  it("addRibbonIcon 挂到左侧图标条，并在插件重载/卸载后清理", async () => {
    const { obsidianRuntime } = await import("./obsidianRuntime");
    const ribbon = document.createElement("div");
    document.body.appendChild(ribbon);
    const initOpts = {
      vaultPath: () => VAULT,
      activeFile: () => null,
      openFile: async () => undefined,
      ensureViewContainer: async () => null,
      ribbonContainer: () => ribbon,
    };
    await obsidianRuntime.init(initOpts);
    expect(ribbon.querySelectorAll(".nf-plugin-ribbon-icon").length).toBe(1);

    mocks.files = { ...FILES, ".obsidian/community-plugins.json": JSON.stringify([]) };
    await obsidianRuntime.reload();
    expect(ribbon.querySelectorAll(".nf-plugin-ribbon-icon").length).toBe(0);

    obsidianRuntime.dispose();
    ribbon.remove();
  });

  it("ribbon 图标渲染为真实 SVG（插件只写 id 时不再退化成首字母方块）", async () => {
    const { obsidianRuntime } = await import("./obsidianRuntime");
    const ribbon = document.createElement("div");
    document.body.appendChild(ribbon);
    await obsidianRuntime.init({
      vaultPath: () => VAULT,
      activeFile: () => null,
      openFile: async () => undefined,
      ensureViewContainer: async () => null,
      ribbonContainer: () => ribbon,
    });
    const icon = ribbon.querySelector(".nf-plugin-ribbon-icon");
    // 回归：内置图标表为空时，addRibbonIcon("star") 会退化成首字母方块，
    // 叠加样式后表现为图标栏里一串「小字」，卸载插件后更明显。
    expect(icon).not.toBeNull();
    expect(icon!.querySelector("svg path")).not.toBeNull();
    expect(icon!.querySelector(".nf-icon-fallback")).toBeNull();
    obsidianRuntime.dispose();
    ribbon.remove();
  });

  it("openView(area=main) 渲染进主区容器，且不与停靠区容器互相覆盖", async () => {
    const { obsidianRuntime } = await import("./obsidianRuntime");
    const dockHost = document.createElement("div");
    const mainHost = document.createElement("div");
    document.body.append(dockHost, mainHost);
    await obsidianRuntime.init({
      vaultPath: () => VAULT,
      activeFile: () => null,
      openFile: async () => undefined,
      ensureViewContainer: async () => dockHost,
      mainContainer: () => mainHost,
    });

    // 文件树点开 .mdx → 主区
    await obsidianRuntime.openView("demo-view", undefined, "main");
    expect(mainHost.textContent ?? "").toContain("demo view body");
    expect(dockHost.childNodes.length).toBe(0);

    // 命令面板打开同一视图类型 → 仍走停靠区，主区容器不被顶掉
    await obsidianRuntime.openView("demo-view");
    expect(dockHost.textContent ?? "").toContain("demo view body");
    expect(mainHost.textContent ?? "").toContain("demo view body");

    obsidianRuntime.dispose();
    dockHost.remove();
    mainHost.remove();
  });

  it("插件 onload 里 addChild 的子组件会真正加载（Excalidraw 的 ribbon 图标依赖它）", async () => {
    mocks.files = {
      ...FILES,
      ".obsidian/plugins/demo/main.js": `
var obsidian = require("obsidian");
class Demo extends obsidian.Plugin {
  onload() {
    const plugin = this;
    class Child extends obsidian.Component {
      onload() { plugin.addRibbonIcon("star", "子组件图标", () => {}); }
    }
    this.child = this.addChild(new Child());
  }
}
module.exports = Demo;
`,
    };
    const { obsidianRuntime } = await import("./obsidianRuntime");
    const ribbon = document.createElement("div");
    document.body.appendChild(ribbon);
    await obsidianRuntime.init({
      vaultPath: () => VAULT,
      activeFile: () => null,
      openFile: async () => undefined,
      ensureViewContainer: async () => null,
      ribbonContainer: () => ribbon,
    });
    expect(ribbon.querySelectorAll(".nf-plugin-ribbon-icon").length).toBe(1);
    obsidianRuntime.dispose();
    ribbon.remove();
  });

  it("插件自己走 getRightLeaf().setViewState() 时视图出现在停靠区，且不会多挂一层空壳", async () => {
    mocks.files = {
      ...FILES,
      ".obsidian/plugins/demo/main.js": `
var obsidian = require("obsidian");
class V extends obsidian.ItemView {
  constructor(l) { super(l); this.contentEl.textContent = "leaf view body"; }
  getViewType() { return "demo-view"; }
  getDisplayText() { return "Leaf 视图"; }
}
class Demo extends obsidian.Plugin {
  onload() {
    this.registerView("demo-view", (leaf) => new V(leaf));
    this.addCommand({ id: "open", name: "打开", callback: async () => {
      const leaf = this.app.workspace.getRightLeaf(false) ?? this.app.workspace.getLeaf(true);
      await leaf.setViewState({ type: "demo-view", active: true });
      await this.app.workspace.revealLeaf(leaf);
    } });
  }
}
module.exports = Demo;
`,
    };
    const { obsidianRuntime } = await import("./obsidianRuntime");
    const dockHost = document.createElement("div");
    const title = document.createElement("div");
    title.className = "nf-dock-title";
    dockHost.appendChild(title);
    document.body.appendChild(dockHost);
    await obsidianRuntime.init({
      vaultPath: () => VAULT,
      activeFile: () => null,
      openFile: async () => undefined,
      ensureViewContainer: async () => null,
      rightDockContainer: () => dockHost,
      setRightDockVisible: () => {},
    });
    const cmd = obsidianRuntime.getApi()!.app.commands.commands["demo:open"];
    await cmd.callback?.();
    expect(dockHost.querySelectorAll(".view-content").length).toBe(1);
    expect(dockHost.textContent).toContain("leaf view body");
    expect(title.textContent).toBe("Leaf 视图");
    obsidianRuntime.dispose();
    dockHost.remove();
  });

  it("metadataCache.getCachedFiles 返回路径字符串（Excalidraw 直接 path.match）", async () => {
    const { obsidianRuntime } = await import("./obsidianRuntime");
    await obsidianRuntime.init({
      vaultPath: () => VAULT,
      activeFile: () => null,
      openFile: async () => undefined,
      ensureViewContainer: async () => null,
    });
    const files = obsidianRuntime.getApi()!.app.metadataCache.getCachedFiles();
    expect(files.length).toBeGreaterThan(0);
    expect(files.every((f) => typeof f === "string")).toBe(true);
    obsidianRuntime.dispose();
  });

  it("app.hotkeyManager.addDefaultHotkeys 可用（Excalidraw 注册命令的第一步）", async () => {
    const { obsidianRuntime } = await import("./obsidianRuntime");
    await obsidianRuntime.init({
      vaultPath: () => VAULT,
      activeFile: () => null,
      openFile: async () => undefined,
      ensureViewContainer: async () => null,
    });
    const app = obsidianRuntime.getApi()!.app as unknown as {
      hotkeyManager: { addDefaultHotkeys(id: string, hk: unknown[]): void };
      commands: { commands: Record<string, { hotkeys?: unknown[] }> };
    };
    expect(typeof app.hotkeyManager.addDefaultHotkeys).toBe("function");
    app.commands.commands["demo:hello"] = { hotkeys: [] };
    app.hotkeyManager.addDefaultHotkeys("demo:hello", [{ modifiers: ["Ctrl"], key: "s" }]);
    expect(app.commands.commands["demo:hello"].hotkeys).toEqual([{ modifiers: ["Ctrl"], key: "s" }]);
    obsidianRuntime.dispose();
  });
});
