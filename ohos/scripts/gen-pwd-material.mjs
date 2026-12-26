#!/usr/bin/env node
// 生成 hvigor 加密密码材料。算法等价于 hvigor decipher-util.js：
//   fd/<sub>/<file>  ×3  —— 每个子目录里一个 16B 组件
//   ac/<sub>/<file>       —— 16B 盐
//   ce/<sub>/<file>       —— AES-GCM(根密钥, 工作密钥)
//   根密钥 = PBKDF2(sha256, 10000) of xor(fd 组件 + 硬编码 component)
//   pwd.hex = AES-GCM(工作密钥, 明文密码) 转 hex
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const [outDir, plain] = process.argv.slice(2);
if (!outDir || !plain) { console.error("用法: node gen-pwd-material.mjs <outDir> <plainPassword>"); process.exit(1); }

const COMPONENT = Buffer.from([49,243,9,115,214,175,91,184,211,190,177,88,101,131,192,119]);

function xorAll(bufs) {
  const acc = Buffer.alloc(16);
  for (const b of bufs) for (let i = 0; i < 16; i++) acc[i] ^= b[i];
  return acc;
}

function gcm(key, pt) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-128-gcm", key, iv);
  const enc = Buffer.concat([c.update(pt), c.final()]);
  const tag = c.getAuthTag();
  const len = Buffer.alloc(4);
  len.writeUInt32BE(enc.length + 16, 0);
  return Buffer.concat([len, iv, enc, tag]);
}

const mat = path.join(outDir, "material");
// 重签（如换设备 UDID）会重新生成材料：先清空整个目录。
// hvigor 解析 fd 时要求恰好 3 个组件子目录；累积旧的会让签名报
// "signing materials .../fd is illegal"。
fs.rmSync(mat, { recursive: true, force: true });
for (const d of ["fd", "ac", "ce"]) fs.mkdirSync(path.join(mat, d), { recursive: true });

function writeNested(dir, bytes) {
  const sub = path.join(dir, crypto.randomBytes(16).toString("hex"));
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, crypto.randomBytes(16).toString("hex")), bytes);
}

const fdParts = [0,1,2].map(() => crypto.randomBytes(16));
fdParts.forEach(p => writeNested(path.join(mat, "fd"), p));

const salt = crypto.randomBytes(16);
fs.writeFileSync(path.join(mat, "ac", crypto.randomBytes(16).toString("hex")), salt);

const mixed = xorAll([...fdParts, COMPONENT]);
const rootKey = crypto.pbkdf2Sync(mixed.toString(), salt, 10000, 16, "sha256");

const workKey = crypto.randomBytes(16);
fs.writeFileSync(path.join(mat, "ce", crypto.randomBytes(16).toString("hex")), gcm(rootKey, workKey));

const pwdHex = gcm(workKey, Buffer.from(plain, "utf8")).toString("hex");
fs.writeFileSync(path.join(outDir, "pwd.hex"), pwdHex);
console.log(`material/ 已生成；密文密码: ${pwdHex}`);
