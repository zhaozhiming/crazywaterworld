// Synthetic Douyin/WeChat cache layouts only: no installed client or real game files.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readProtocolSource } from '../src/protocol-source.mjs';
import { CONFIG_PACK_PATH, findCachedConfigPack, findConfigPack, loadTables } from '../src/config.mjs';

const DOUYIN_APPID = 'tt76340089e939a1bf02';
const WECHAT_APPID = 'wx2ea52a972ea18e5e';

function write(file, data, mtime) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  if (mtime) fs.utimesSync(file, mtime, mtime);
  return file;
}

function douyinBundle(marker) {
  return `/** tt-checkSum: 0 **/\n__tt_define__("src/chunks/bundle.${marker}.js",(function(){return ${JSON.stringify(marker)};}));`;
}

// Unencrypted single-file wxapkg, same layout as selftest-wxapkg.mjs builds.
function wxapkg(name, text) {
  const nameBuf = Buffer.from(name);
  const data = Buffer.from(text);
  const indexLen = 4 + 12 + nameBuf.length;
  const result = Buffer.alloc(14 + indexLen + data.length);
  result[0] = 0xbe;
  result.writeUInt32BE(indexLen, 5);
  result.writeUInt32BE(data.length, 9);
  result[13] = 0xed;
  result.writeUInt32BE(1, 14);
  result.writeUInt32BE(nameBuf.length, 18);
  nameBuf.copy(result, 22);
  result.writeUInt32BE(14 + indexLen, 22 + nameBuf.length);
  result.writeUInt32BE(data.length, 26 + nameBuf.length);
  data.copy(result, 14 + indexLen);
  return result;
}

function definedModules(source) {
  const modules = new Map();
  new Function('define', source)((name, factory) => modules.set(name, factory));
  return modules;
}

function configPack(marker) {
  const body = JSON.stringify([[0, 'ResourceCfg', { data: [{ id: 'GOLD', show_name: marker }] }]]);
  return body + ' '.repeat(1_100_000);
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-game-cache-test-'));
const savedEnv = Object.fromEntries(['APPDATA', 'CW_PROTO_BUNDLE', 'CW_CONFIG_PACK'].map(key => [key, process.env[key]]));
try {
  process.env.APPDATA = temp;
  delete process.env.CW_PROTO_BUNDLE;
  delete process.env.CW_CONFIG_PACK;

  const packages = path.join(temp, 'douyin/microGameCache/resource/packages', DOUYIN_APPID);
  const older = new Date('2026-01-01T00:00:00Z');
  const newer = new Date('2026-02-01T00:00:00Z');
  write(path.join(packages, '1.9.0/src/chunks/bundle.old11.js'), douyinBundle('v1.9.0'), older);
  write(path.join(packages, '1.16.1/src/chunks/bundle.new22.js'), douyinBundle('v1.16.1'), older);
  write(path.join(packages, '1.16.1/src/chunks/game.js'), '__tt_define__("src/chunks/game.js",(function(){}));');
  write(path.join(packages, 'tmp/src/chunks/bundle.junk.js'), douyinBundle('junk'));

  const source = readProtocolSource();
  assert.ok(source.startsWith('var __tt_define__ = define;\n'), 'Douyin bundles get a define alias');
  const modules = definedModules(source);
  assert.deepEqual([...modules.keys()], ['src/chunks/bundle.v1.16.1.js'], 'numeric version order, not lexical; game.js stub ignored');
  assert.equal(modules.get('src/chunks/bundle.v1.16.1.js')(), 'v1.16.1');

  write(path.join(packages, 'package-cache-v2.json'), JSON.stringify({
    schemaVersion: 2, appid: DOUYIN_APPID, version: '1.16.1',
    packages: { '__APP__': { state: 'ready' }, 'src/chunks/': { state: 'downloading' } },
  }));
  assert.ok(readProtocolSource().includes('"v1.9.0"'), 'a version whose src/chunks is still downloading is skipped');
  write(path.join(packages, 'package-cache-v2.json'), JSON.stringify({
    version: '1.16.1', packages: { 'src/chunks/': { state: 'ready' } },
  }));
  assert.ok(readProtocolSource().includes('"v1.16.1"'));
  write(path.join(packages, 'package-cache-v2.json'), '{ not json');
  assert.ok(readProtocolSource().includes('"v1.16.1"'), 'unreadable download metadata does not block the cache');

  const wechat = path.join(temp, 'Tencent/xwechat/radium/users/fixture/applet/packages', WECHAT_APPID, '80/_src_chunks_.wxapkg');
  write(wechat, wxapkg('/src/chunks/game.js', 'wechat-80'), newer);
  assert.equal(readProtocolSource(), 'wechat-80', 'the more recently downloaded WeChat package is used first');
  fs.utimesSync(wechat, older, older);
  fs.utimesSync(path.join(packages, '1.16.1/src/chunks/bundle.new22.js'), newer, newer);
  assert.ok(readProtocolSource().includes('"v1.16.1"'), 'the more recently downloaded Douyin package is used first');

  const explicit = path.join(packages, '1.9.0/src/chunks/bundle.old11.js');
  process.env.CW_PROTO_BUNDLE = explicit;
  const explicitSource = readProtocolSource();
  assert.ok(explicitSource.startsWith('var __tt_define__ = define;\n') && explicitSource.includes('"v1.9.0"'), 'CW_PROTO_BUNDLE accepts a raw Douyin bundle');
  delete process.env.CW_PROTO_BUNDLE;

  assert.equal(findCachedConfigPack(), null);
  assert.equal(findConfigPack(), fs.existsSync(CONFIG_PACK_PATH) ? CONFIG_PACK_PATH : null, 'snapshot is the fallback without caches');

  const douyinConfig = path.join(temp, 'douyin/microGameCache', DOUYIN_APPID, 'user/gamecaches/config_cn');
  write(path.join(douyinConfig, '1.json'), JSON.stringify({ descriptor: true }), new Date('2026-03-01T00:00:00Z'));
  const stale = write(path.join(douyinConfig, '2.json'), configPack('stale') + ' '.repeat(200_000), older);
  const fresh = write(path.join(douyinConfig, '3.json'), configPack('fresh'), newer);
  assert.equal(findCachedConfigPack(), fresh, 'newest large pack wins even when an older one is bigger');
  assert.equal(findConfigPack(), fresh, 'client cache takes precedence over the work/cdn snapshot');
  assert.equal(loadTables().ResourceCfg.data[0].show_name, 'fresh');

  const wechatConfig = write(path.join(temp, 'Tencent/xwechat/radium/users/fixture/applet/local', WECHAT_APPID, 'usr/gamecaches/config_cn/9.json'),
    configPack('wechat'), new Date('2026-04-01T00:00:00Z'));
  assert.equal(findCachedConfigPack(), wechatConfig, 'newest pack across both clients');

  process.env.CW_CONFIG_PACK = stale;
  assert.equal(findConfigPack(), stale, 'CW_CONFIG_PACK still overrides caches');

  console.log('game cache selftest passed: Douyin protocol bundles and config packs are discovered alongside WeChat caches');
} finally {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const resolved = path.resolve(temp);
  assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
  assert(path.basename(resolved).startsWith('cw-game-cache-test-'));
  fs.rmSync(resolved, { recursive: true, force: true });
}
