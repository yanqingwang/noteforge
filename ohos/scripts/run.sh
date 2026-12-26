#!/usr/bin/env bash
# 把最新 HAP 安装到已连接的设备/模拟器并拉起。
# 用法： ./scripts/run.sh            （自动取最新的 signed hap）
#        ./scripts/run.sh path.hap
set -euo pipefail
DEVECO=${DEVECO_STUDIO:-/Applications/DevEco-Studio.app}
SDK=${DEVECO_SDK_HOME:-$DEVECO/Contents/sdk}
HDC=$SDK/default/openharmony/toolchains/hdc
ROOT=$(cd "$(dirname "$0")/.." && pwd)
BUNDLE=com.heartroad.noteforge

HAP=${1:-$(ls -t "$ROOT"/entry/build/default/outputs/default/*signed*.hap 2>/dev/null | head -1)}
if [ -z "$HAP" ] || [ ! -f "$HAP" ]; then
  echo "!! 找不到 HAP，先跑 ./scripts/build.sh" >&2
  exit 1
fi
echo "==> 安装 $HAP"
"$HDC" install -r "$HAP"
echo "==> 启动 $BUNDLE"
"$HDC" shell aa start -a EntryAbility -b "$BUNDLE"
