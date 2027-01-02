// photo.mjs — 万能提醒：证件照片解密与明文导出（本机文件，不进云盘同步）
// 照片在 data/photos/<reminderId>/<photoId>.bin 里是 AES-256-GCM 密文（WNR1 格式头），
// 密钥固定在 %LOCALAPPDATA%\万能提醒\master.key。
// 本模块负责：把密文解密成明文，并可导出为本地文件（供「对话界面不渲染图片内容项」的宿主以文件形式交付）。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decryptBuffer } from './crypto.mjs';

// 本机应用目录（与 store.mjs 的 defaultKeyFile 同一套解析，保证密钥与导出目录同区）
export function appDataDir(env = process.env) {
  const localAppData = String((env && env.LOCALAPPDATA) || '').trim();
  const base =
    localAppData ||
    (process.platform === 'win32' ? path.join(os.homedir(), 'AppData', 'Local') : path.join(os.homedir(), '.wanneng-tixing'));
  return path.join(base, '万能提醒');
}

// 明文导出目录
export function exportsDir(env = process.env) {
  return path.join(appDataDir(env), 'exports');
}

// 文件名安全化：去掉路径分隔符与 Windows 非法字符
export function safeFileName(name) {
  const cleaned = String(name == null ? '' : name)
    .replace(/[\\/:*?"<>|\r\n\t]/g, '_')
    .replace(/^\.+/, '_')
    .trim();
  return cleaned || 'photo';
}

// 明文扩展名（jpeg → jpg）
export function extOfMime(mime) {
  const raw = String(mime || 'image/jpeg').split('/')[1] || 'jpg';
  return raw.toLowerCase() === 'jpeg' ? 'jpg' : raw;
}

/**
 * 解密照片并导出为本机明文文件。
 * @param {Buffer} key       32 字节本机密钥
 * @param {Buffer} blob      密文（WNR1 格式）
 * @param {string} reminderName 提醒名（用于文件名）
 * @param {string} label     照片标签（正面/背面/其他）
 * @param {string} mime      MIME 类型
 * @param {string} photoId   照片 id（用于同名时的短 hash）
 * @param {string} [dir]     导出目录（默认 %LOCALAPPDATA%\万能提醒\exports）
 * @returns {{filePath:string, fileName:string, bytes:number}}
 */
export function exportPhotoToFile({ key, blob, reminderName, label, mime, photoId, dir } = {}) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('本机密钥无效，无法解密照片');
  if (!Buffer.isBuffer(blob) || !blob.length) throw new Error('照片数据为空，无法导出');
  let plain;
  try {
    plain = decryptBuffer(key, blob);
  } catch (err) {
    throw new Error(`照片解密失败：${err?.message || err}`);
  }
  const targetDir = dir || exportsDir();
  try {
    if (!existsSync(targetDir)) mkdirSync(targetDir, { recursive: true });
  } catch (err) {
    throw new Error(`无法创建导出目录 ${targetDir}：${err?.message || err}`);
  }
  const base = `${safeFileName(reminderName)}_${safeFileName(label || '照片')}`;
  const ext = extOfMime(mime);
  let filePath = path.join(targetDir, `${base}.${ext}`);
  if (existsSync(filePath)) {
    // 同名加短 hash 防覆盖：同一张照片重复导出命中同一文件（幂等），不同照片不会互相覆盖
    const hash = createHash('sha1').update(`${photoId || ''}|${plain.length}`).digest('hex').slice(0, 8);
    filePath = path.join(targetDir, `${base}_${hash}.${ext}`);
  }
  try {
    writeFileSync(filePath, plain);
  } catch (err) {
    throw new Error(`写入导出文件失败：${err?.message || err}`);
  }
  return { filePath, fileName: path.basename(filePath), bytes: plain.length };
}
