#!/usr/bin/env bash
# 生成本机调试签名材料（OpenHarmony 官方链）。
#
# 关键点（踩过的坑）：
#   - SDK 的 OpenHarmony.p12 里 "openharmony application release" 是自签名证书，
#     不能直接用于 sign-app（会报 "Profile cert must a cert chain" / PKCS verify failed）。
#   - 必须用 SDK 里的 "openharmony application ca" 给新 leaf 签发证书，并组成
#     三级链（leaf → app CA → root CA）。
#   - profile 的 development-certificate 必须是单级 leaf（不是链）。
#   - hvigor 要求 build-profile.json5 里写 32 位 hex 加密密码，对应 material/ 目录。
set -euo pipefail

SDK=${DEVECO_SDK_HOME:-/Applications/DevEco-Studio.app/Contents/sdk}
DEVECO=${DEVECO_STUDIO:-/Applications/DevEco-Studio.app}
JAVA=$DEVECO/Contents/jbr/Contents/Home/bin/java
KEYTOOL=$DEVECO/Contents/jbr/Contents/Home/bin/keytool
TOOL=$SDK/default/openharmony/toolchains/lib/hap-sign-tool.jar
SDK_P12=$SDK/default/openharmony/toolchains/lib/OpenHarmony.p12
TPL=$SDK/default/openharmony/toolchains/lib/UnsgnedDebugProfileTemplate.json
HDC=$SDK/default/openharmony/toolchains/hdc

cd "$(dirname "$0")/.."
OUT=signing
PASS=123456
mkdir -p "$OUT"

UDID=${1:-}
if [ -z "$UDID" ]; then
  UDID=$("$HDC" shell "bm get --udid" | grep -Eo '[0-9A-F]{64}' | head -1 || true)
fi
[ -n "$UDID" ] || { echo "!! 没有设备 UDID"; exit 1; }
echo "设备 UDID: $UDID"

# 1) 从 SDK P12 复制一份工作 keystore，再在里面加 noteforge-app 密钥对
cp "$SDK_P12" "$OUT/noteforge.p12"
"$JAVA" -jar "$TOOL" generate-keypair -keyAlias noteforge-app -keyPwd "$PASS" \
  -keyAlg ECC -keySize NIST-P-256 -keystoreFile "$OUT/noteforge.p12" -keystorePwd "$PASS" \
  2>&1 | grep -E "success|error" | tail -1

# 2) 导出根 CA / app CA 证书
"$KEYTOOL" -exportcert -keystore "$SDK_P12" -storepass "$PASS" -storetype PKCS12 \
  -alias "openharmony application root ca" -rfc -file /tmp/nf-root.cer 2>/dev/null
"$KEYTOOL" -exportcert -keystore "$SDK_P12" -storepass "$PASS" -storetype PKCS12 \
  -alias "openharmony application ca" -rfc -file /tmp/nf-ca.cer 2>/dev/null

# 3) 用 app CA 给 noteforge-app 签发三级证书链
"$JAVA" -jar "$TOOL" generate-app-cert -keyAlias noteforge-app -keyPwd "$PASS" \
  -issuer "C=CN,O=OpenHarmony,OU=OpenHarmony Team,CN=OpenHarmony Application CA" \
  -issuerKeyAlias "openharmony application ca" -issuerKeyPwd "$PASS" \
  -subject "C=CN,O=HeartRoad,OU=Dev,CN=NoteForge Debug" -validity 3650 \
  -signAlg SHA256withECDSA -keystoreFile "$OUT/noteforge.p12" -keystorePwd "$PASS" \
  -outForm certChain -rootCaCertFile /tmp/nf-root.cer -subCaCertFile /tmp/nf-ca.cer \
  -outFile "$OUT/noteforge.cer" 2>&1 | grep -E "success|error" | tail -1

# 3b) 把签发出的证书链写回 p12 的 noteforge-app 条目（替换自签名占位证书，私钥不动）。
#     generate-keypair 只建自签名占位证书；不覆盖的话 keystore 里签名用的证书
#     与下面 profile 绑定的 leaf 不一致，真机会报 "fail to verify pkcs7 file"。
"$KEYTOOL" -importcert -noprompt -alias noteforge-app \
  -keystore "$OUT/noteforge.p12" -storepass "$PASS" -storetype PKCS12 \
  -file "$OUT/noteforge.cer" 2>&1 | tail -1

# 4) 提取 leaf（链的第一个证书）用于 profile 的 development-certificate
python3 - "$OUT/noteforge.cer" "$OUT/noteforge-leaf.cer" <<'PY'
import sys
pem = open(sys.argv[1]).read()
first = pem.split("-----END CERTIFICATE-----")[0] + "-----END CERTIFICATE-----\n"
open(sys.argv[2], "w").write(first)
PY

# 5) 生成设备绑定的 debug profile
NOW=$(date +%s)
python3 - "$TPL" "$OUT/profile.json" "$UDID" "$OUT/noteforge-leaf.cer" "$NOW" <<'PY'
import json, sys
tpl, out, udid, leaf_file, now = sys.argv[1:6]
p = json.load(open(tpl))
p["validity"] = {"not-before": int(now) - 86400, "not-after": int(now) + 3650 * 86400}
p["bundle-info"]["bundle-name"] = "com.heartroad.noteforge"
p["bundle-info"]["developer-id"] = "noteforge-dev"
leaf = open(leaf_file).read()
p["bundle-info"]["development-certificate"] = "\n".join(l.rstrip() for l in leaf.split("\n"))
p["debug-info"]["device-ids"] = [udid]
json.dump(p, open(out, "w"), indent=2)
PY

# 6) 签名 profile
"$JAVA" -jar "$TOOL" sign-profile -mode localSign \
  -keyAlias "openharmony application profile debug" -keyPwd "$PASS" \
  -profileCertFile "$SDK/default/openharmony/toolchains/lib/OpenHarmonyProfileDebug.pem" -inFile "$OUT/profile.json" \
  -signAlg SHA256withECDSA -keystoreFile "$OUT/noteforge.p12" -keystorePwd "$PASS" \
  -outFile "$OUT/noteforge.p7b" 2>&1 | grep -E "success|error" | tail -1

# 7) 生成 hvigor 加密密码材料（fd/ac/ce 扁平文件，非嵌套目录）
"$DEVECO/Contents/tools/node/bin/node" "$(dirname "$0")/gen-pwd-material.mjs" "$OUT" "$PASS"

rm -f "$OUT/profile.json" /tmp/nf-root.cer /tmp/nf-ca.cer
echo "OK: signing/ 已就绪"
ls -la "$OUT"
