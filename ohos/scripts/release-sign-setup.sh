#!/usr/bin/env bash
# 准备正式发布签名（AppGallery 上架用）。
#
# 调试签名 profile 里绑定了设备 UDID，无法用于上架；发布包必须用：
#   发布证书（后台用 CSR 申请）+ 发布 Profile（后台绑定包名 + 发布证书）。
#
# 用法：
#   ./scripts/release-sign-setup.sh csr        生成密钥对 + CSR，把 CSR 上传到后台申请发布证书
#   ./scripts/release-sign-setup.sh import <下载的 .cer>   把后台签发的证书装进 keystore
set -euo pipefail

SDK=${DEVECO_SDK_HOME:-/Applications/DevEco-Studio.app/Contents/sdk}
DEVECO=${DEVECO_STUDIO:-/Applications/DevEco-Studio.app}
JAVA=$DEVECO/Contents/jbr/Contents/Home/bin/java
KEYTOOL=$DEVECO/Contents/jbr/Contents/Home/bin/keytool
TOOL=$SDK/default/openharmony/toolchains/lib/hap-sign-tool.jar

cd "$(dirname "$0")/.."
OUT=signing/release
ALIAS=noteforge-release
PASS=${NF_RELEASE_PASS:-123456}
mkdir -p "$OUT"

case "${1:-}" in
  csr)
    # 1) 生成独立 keystore 与发布密钥对（与调试 keystore 隔离）
    rm -f "$OUT/noteforge_release.p12"
    "$JAVA" -jar "$TOOL" generate-keypair -keyAlias "$ALIAS" -keyPwd "$PASS" \
      -keyAlg ECC -keySize NIST-P-256 \
      -keystoreFile "$OUT/noteforge_release.p12" -keystorePwd "$PASS" \
      2>&1 | grep -E "success|error" | tail -1
    # 2) 导出 CSR：后台「新增证书 → 发布证书」需要上传它
    "$JAVA" -jar "$TOOL" generate-csr -keyAlias "$ALIAS" -keyPwd "$PASS" \
      -subject "C=CN,O=HeartRoad,OU=Dev,CN=noteforge_release" \
      -signAlg SHA256withECDSA \
      -keystoreFile "$OUT/noteforge_release.p12" -keystorePwd "$PASS" \
      -outFile "$OUT/noteforge_release.csr" \
      2>&1 | grep -E "success|error" | tail -1
    echo
    echo "CSR: $(pwd)/$OUT/noteforge_release.csr"
    echo "下一步：后台「证书 → 新增证书 → 发布证书」上传该 CSR，下载 .cer 后执行"
    echo "  ./scripts/release-sign-setup.sh import <下载的.cer>"
    ;;
  import)
    CER=${2:-}
    [ -f "$CER" ] || { echo "!! 用法: $0 import <证书.cer>"; exit 1; }
    # 后台签发的证书是 PEM 链（leaf + CA）；keystore 只需 leaf，hvigor 打包时用链
    cp "$CER" "$OUT/noteforge_release.cer"
    "$KEYTOOL" -importcert -noprompt -alias "$ALIAS" \
      -keystore "$OUT/noteforge_release.p12" -storepass "$PASS" -storetype PKCS12 \
      -file "$CER" 2>&1 | tail -2
    # hvigor 加密密码材料：与调试一致，目录按 storeFile 所在目录解析
    "$DEVECO/Contents/tools/node/bin/node" "$(dirname "$0")/gen-pwd-material.mjs" "$OUT" "$PASS"
    echo
    echo "OK：把后台下载的发布 Profile（.p7b）放到 $OUT/noteforge_release.p7b，"
    echo "    再把 build-profile.json5 的 signingConfigs 指向 signing/release/ 后执行"
    echo "    ./scripts/build-app.sh"
    ;;
  *)
    echo "用法: $0 csr | import <证书.cer>"; exit 1 ;;
esac
