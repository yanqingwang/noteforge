#!/usr/bin/env bash
# 打上架用的 .app（AppGallery 只接受 .app，不接受 HAP）。
#
# 前提：
#   1) ./scripts/release-sign-setup.sh csr 生成的密钥 + 后台签发的证书已导入
#      （./scripts/release-sign-setup.sh import <证书.cer>）
#   2) 后台 Profile（发布 + 包名 com.heartroad.noteforge）已下载为
#      signing/release/noteforge_release.p7b
#
# 产物：build/outputs/default/noteforge-release.app
set -euo pipefail

DEVECO=${DEVECO_STUDIO:-/Applications/DevEco-Studio.app}
NODE=$DEVECO/Contents/tools/node/bin
HVIGOR=$DEVECO/Contents/tools/hvigor/bin/hvigorw

cd "$(dirname "$0")/.."
REL=signing/release

[ -f "$REL/noteforge_release.p12" ] || { echo "!! 缺 $REL/noteforge_release.p12，先跑 release-sign-setup.sh csr"; exit 1; }
[ -f "$REL/noteforge_release.cer" ] || { echo "!! 缺 $REL/noteforge_release.cer，先跑 release-sign-setup.sh import"; exit 1; }
[ -f "$REL/noteforge_release.p7b" ] || { echo "!! 缺 $REL/noteforge_release.p7b（后台 Profile 下载）"; exit 1; }
[ -f "$REL/pwd.hex" ] || { echo "!! 缺 $REL/pwd.hex（release-sign-setup.sh import 会生成）"; exit 1; }

PWDHEX=$(tr -d '\n' < "$REL/pwd.hex")

# 切 signingConfigs 到发布材料（build-profile.json5 保持入库的调试配置不变）
cp build-profile.json5 /tmp/nf-build-profile.json5.bak
restore() { cp /tmp/nf-build-profile.json5.bak build-profile.json5; }
trap restore EXIT

python3 - "$PWDHEX" <<'PY'
import json, re, sys
pwdhex = sys.argv[1]
p = "build-profile.json5"
src = open(p).read()
cfg = {
    "name": "default",
    "type": "HarmonyOS",
    "material": {
        "certpath": "./signing/release/noteforge_release.cer",
        "storePassword": pwdhex,
        "keyAlias": "noteforge-release",
        "keyPassword": pwdhex,
        "profile": "./signing/release/noteforge_release.p7b",
        "signAlg": "SHA256withECDSA",
        "storeFile": "./signing/release/noteforge_release.p12",
    },
}
# build-profile.json5 是 JSON5 但当前内容为纯 JSON，整体解析后替换
data = json.loads(src)
data["app"]["signingConfigs"] = [cfg]
open(p, "w").write(json.dumps(data, indent=2) + "\n")
PY

export DEVECO_SDK_HOME=${DEVECO_SDK_HOME:-$DEVECO/Contents/sdk}
export PATH="$NODE:$PATH"

# 环境与 build.sh 保持一致：hvigor 要 node、ohpm、JBR 才跑得起来
export NODE_HOME=$DEVECO/Contents/tools/node
export PATH="$PATH:$DEVECO/Contents/tools/ohpm/bin"
export JAVA_HOME=$DEVECO/Contents/jbr/Contents/Home
export PATH="$JAVA_HOME/bin:$PATH"

"$HVIGOR" --mode project -p product=default -p buildMode=release --no-daemon assembleApp

# assembleApp 的产物在项目级 build/ 下（不是模块级 entry/build/）
APP=$(ls -t build/outputs/default/*-signed.app 2>/dev/null | head -1)
[ -n "$APP" ] || { echo "!! 没有产出 .app，检查上面的 hvigor 日志"; exit 1; }

mkdir -p build/outputs/default
FINAL=build/outputs/default/noteforge-release.app
cp "$APP" "$FINAL"
echo
echo "OK: $(pwd)/$FINAL  ($(du -h "$FINAL" | cut -f1))"
echo "下一步：后台「软件包管理 → 上传」选该 .app"
