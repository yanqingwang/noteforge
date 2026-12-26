#!/usr/bin/env bash
# 安装本地打包的 NoteForge（会提示输入 sudo 密码）。
# 用法：./install.sh [包文件路径]
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
shopt -s nullglob
candidates=("$here"/noteforge-[0-9]*.pkg.tar.zst)
if (( ${#candidates[@]} == 0 )); then
  echo "未找到安装包；先在 $here 执行 makepkg --nodeps -f --nocheck" >&2
  exit 1
fi
pkg="${1:-${candidates[-1]}}"
if [[ ! -f "$pkg" ]]; then
  echo "安装包不存在：$pkg" >&2
  exit 1
fi

sudo pacman -U --noconfirm "$pkg"

# 防止 /usr/bin/noteforge 残留 pacman 已删除的旧孤儿文件（见 wk/memory/noteforge-lessons.md #8）
expected="$(tar --zstd -xOf "$pkg" usr/bin/noteforge | sha256sum | cut -d' ' -f1)"
actual="$(sha256sum /usr/bin/noteforge | cut -d' ' -f1)"
if [[ "$expected" != "$actual" ]]; then
  echo "检测到 /usr/bin/noteforge 与包内二进制不一致（旧孤儿文件），替换中…" >&2
  tar --zstd -xOf "$pkg" usr/bin/noteforge | sudo tee /usr/bin/noteforge >/dev/null
  sudo chmod 755 /usr/bin/noteforge
fi

echo "已安装：$(pacman -Qi noteforge | grep '^Version')"
