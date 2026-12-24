import fs from 'node:fs';
import path from 'node:path';
import { decrypt, inspectArchive } from '../tools/wxapkg.mjs';

export const PROTO_BUNDLE = path.resolve(import.meta.dirname, '../work/extracted/_src_chunks_/src/chunks/game.js');
const APPID = 'wx2ea52a972ea18e5e';
const DOUYIN_APPID = 'tt76340089e939a1bf02';

function entries(root, isDirectory) {
  try {
    return fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() === isDirectory).map(d => d.name);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
    throw error;
  }
}

const directories = root => entries(root, true);

function wechatPackages() {
  const users = path.join(process.env.APPDATA, 'Tencent/xwechat/radium/users');
  const candidates = [];
  for (const user of directories(users)) {
    const root = path.join(users, user, 'applet/packages', APPID);
    for (const version of directories(root).filter(name => /^\d+$/.test(name))) {
      const file = path.join(root, version, '_src_chunks_.wxapkg');
      if (fs.existsSync(file)) candidates.push({ version: Number(version), file });
    }
  }
  return candidates.sort((a, b) => b.version - a.version).map(entry => entry.file);
}

function compareVersions(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

// 抖音只在 package-cache-v2.json 里记录当前版本的下载状态；src/chunks 未就绪时文件可能不完整。
function downloadingVersion(root) {
  try {
    const cache = JSON.parse(fs.readFileSync(path.join(root, 'package-cache-v2.json'), 'utf8'));
    const state = cache?.packages?.['src/chunks/']?.state;
    return state && state !== 'ready' ? cache.version : null;
  } catch {
    return null;
  }
}

// 抖音小游戏包以解包形式缓存，协议在 src/chunks/bundle.<hash>.js。
function douyinPackages() {
  const root = path.join(process.env.APPDATA, 'douyin/microGameCache/resource/packages', DOUYIN_APPID);
  const skipped = downloadingVersion(root);
  const candidates = [];
  for (const version of directories(root).filter(name => /^\d+(\.\d+)*$/.test(name) && name !== skipped)) {
    const chunks = path.join(root, version, 'src/chunks');
    for (const name of entries(chunks, false).filter(item => /^bundle\.[\w-]+\.js$/.test(item))) {
      candidates.push({ version, file: path.join(chunks, name) });
    }
  }
  return candidates.sort((a, b) => compareVersions(b.version, a.version)).map(entry => entry.file);
}

// 两个客户端的版本号不可比较；都装了时先用最近下载过新版本的那一边。
function cachedPackages() {
  if (!process.env.APPDATA) return [];
  const groups = [wechatPackages(), douyinPackages()].filter(group => group.length);
  const newest = group => fs.statSync(group[0]).mtimeMs;
  return groups.sort((a, b) => newest(b) - newest(a)).flat();
}

// 抖音用 __tt_define__ 包装模块，签名与微信的 define 相同。
function withDouyinDefine(source) {
  return source.includes('__tt_define__(') ? 'var __tt_define__ = define;\n' + source : source;
}

function readBundle(file) {
  const input = fs.readFileSync(file);
  if (!/\.wxapkg$/i.test(file)) return withDouyinDefine(input.toString('utf8'));
  const { data } = decrypt(APPID, input);
  const entry = inspectArchive(data).files.find(item => item.relativePath === 'src/chunks/game.js');
  if (!entry) throw new Error(file + ' 中缺少 src/chunks/game.js，请使用 _src_chunks_.wxapkg');
  return data.toString('utf8', entry.off, entry.off + entry.size);
}

export function readProtocolSource(bundlePath) {
  const explicit = bundlePath || process.env.CW_PROTO_BUNDLE;
  if (explicit) return readBundle(explicit);
  let cacheError;
  try {
    for (const file of cachedPackages()) {
      try { return readBundle(file); }
      catch (error) { cacheError ??= error; }
    }
  } catch (error) { cacheError = error; }
  if (fs.existsSync(PROTO_BUNDLE)) return readBundle(PROTO_BUNDLE);
  if (cacheError) throw cacheError;
  throw new Error('缺少协议文件。请在电脑版微信或电脑版抖音打开《疯狂水世界》并进入游戏，或设置 CW_PROTO_BUNDLE 指向自己的 _src_chunks_.wxapkg、解包后的 src/chunks/game.js 或抖音缓存里的 src/chunks/bundle.*.js。');
}
