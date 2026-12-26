#!/usr/bin/env bash
# 一条命令从源码构建可安装的 NoteForge HAP：
#   1) Rust 核心交叉编译成 libnf_ohos.so（aarch64-linux-ohos）
#   2) 前端（React + CodeMirror，即输即显 / 表格 / 预览）打包进 entry 的 rawfile
#   3) hvigor 编译 ArkTS 并用 signing/ 下的调试证书签名
#
# 用法： ./scripts/build.sh [--release] [--skip-rust] [--skip-web]
# 产物： entry/build/default/outputs/default/entry-default-signed.hap
set -euo pipefail

DEVECO=${DEVECO_STUDIO:-/Applications/DevEco-Studio.app}
SDK=${DEVECO_SDK_HOME:-$DEVECO/Contents/sdk}
export DEVECO_SDK_HOME=$SDK
NDK=$SDK/default/openharmony/native
TC=$NDK/llvm
NODE_BIN=$DEVECO/Contents/tools/node/bin
export NODE_HOME=$DEVECO/Contents/tools/node
export PATH="$NODE_BIN:$DEVECO/Contents/tools/ohpm/bin:$PATH"
# 打包（PackageHap）调 hap-sign-tool.jar，需要 JDK：用 DevEco 自带的 JBR
export JAVA_HOME=$DEVECO/Contents/jbr/Contents/Home
export PATH="$JAVA_HOME/bin:$PATH"

ROOT=$(cd "$(dirname "$0")/.." && pwd)
REPO=$(cd "$ROOT/.." && pwd)
MODE=debug
SKIP_RUST=0
SKIP_WEB=0
for a in "$@"; do
  case "$a" in
    --release) MODE=release ;;
    --skip-rust) SKIP_RUST=1 ;;
    --skip-web) SKIP_WEB=1 ;;
  esac
done

if [ "$SKIP_RUST" = 0 ]; then
  echo "==> [1/3] Rust 核心 → libnf_ohos.so"
  export CARGO_TARGET_AARCH64_UNKNOWN_LINUX_OHOS_LINKER=$TC/bin/aarch64-unknown-linux-ohos-clang
  export CARGO_TARGET_AARCH64_UNKNOWN_LINUX_OHOS_AR=$TC/bin/llvm-ar
  export CC_aarch64_unknown_linux_ohos=$TC/bin/aarch64-unknown-linux-ohos-clang
  export AR_aarch64_unknown_linux_ohos=$TC/bin/llvm-ar
  ( cd "$REPO" && cargo build -p nf-ohos --features napi --target aarch64-unknown-linux-ohos --release )
  mkdir -p "$ROOT/entry/src/main/cpp/libs/arm64-v8a"
  cp "$REPO/target/aarch64-unknown-linux-ohos/release/libnf_ohos.so" \
     "$ROOT/entry/src/main/cpp/libs/arm64-v8a/libnf_ohos.so"
  ls -la "$ROOT/entry/src/main/cpp/libs/arm64-v8a/libnf_ohos.so"
fi

if [ "$SKIP_WEB" = 0 ]; then
  echo "==> [2/3] 前端 → rawfile/web（单文件内联，适配 ArkWeb）"
  ( cd "$REPO/frontend" && npx vite build -c vite.harmony.config.ts )
  rm -rf "$ROOT/entry/src/main/resources/rawfile/web"
  mkdir -p "$ROOT/entry/src/main/resources/rawfile"
  cp -R "$REPO/frontend/dist" "$ROOT/entry/src/main/resources/rawfile/web"
  # Tauri IPC shim 必须内联在应用 bundle 之前执行（React 一执行就要
  # window.__TAURI_INTERNALS__）。resource:// 不能加载外部脚本，只能内联。
  python3 - "$ROOT/entry/src/main/resources/rawfile/web/index.html" "$ROOT/shim/tauri-shim.js" <<'PY'
import sys
p, shim = sys.argv[1], sys.argv[2]
html = open(p).read()
body = open(shim).read()
# 防御：内联脚本里出现闭合 script 标签会提前截断，转义成 <\/script>
body = body.replace("</script", "<\\/script")
html = html.replace(' crossorigin', '')
tag = "<script>\n" + body + "\n</script>\n"
marker = '<script type="module">'
if "NoteForge HarmonyOS" not in html:
    if marker in html:
        html = html.replace(marker, tag + marker, 1)
    else:
        html = html.replace("</head>", tag + "</head>", 1)
    open(p, "w").write(html)
print("shim inlined, size = %d bytes" % len(html))
PY
fi

echo "==> [3/3] hvigor assembleHap ($MODE)"
cd "$ROOT"
HVIGOR_ARGS=(--mode module -p product=default -p buildMode=$MODE --no-daemon assembleHap)
"$DEVECO/Contents/tools/hvigor/bin/hvigorw" "${HVIGOR_ARGS[@]}"

HAP=$(ls "$ROOT"/entry/build/default/outputs/default/*.hap 2>/dev/null | head -1 || true)
if [ -z "$HAP" ]; then
  echo "!! 没有产出 HAP，请检查上面的 hvigor 日志" >&2
  exit 1
fi
echo "OK: $HAP ($(du -h "$HAP" | cut -f1))"
