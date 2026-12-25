import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 客户端的配置表不在游戏包里，而是运行时从 CDN 拉取的独立 bundle `config_cn`，
// 整包被 Cocos 打成单个 JSON。微信和抖音小游戏都会把它缓存在本地，这里直接读缓存；
// `npm run sync-config` 把缓存复制到 work/cdn，缓存被清掉后仍可使用。
export const APPID = 'wx2ea52a972ea18e5e';
const DOUYIN_APPID = 'tt76340089e939a1bf02';
export const CONFIG_PACK_PATH = path.resolve(import.meta.dirname, '../work/cdn/config_cn_pack.json');

// 资源是服务端数字枚举，数字到字符串 id 的映射只存在于客户端的生成代码里。
export const RESOURCE = { 1: 'EXP', 3: 'GOLD', 4: 'RUBY', 5: 'ARENA_POINT', 6: 'LEAGUE_POINT', 7: 'SNOWBALL_STAMINA', 8: 'DUAL_COMBINE_STAMINA' };

function cacheDirs() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const dirs = [path.join(appData, 'douyin', 'microGameCache', DOUYIN_APPID, 'user', 'gamecaches', 'config_cn')];
  const users = path.join(appData, 'Tencent', 'xwechat', 'radium', 'users');
  if (fs.existsSync(users)) {
    for (const user of fs.readdirSync(users)) {
      dirs.push(path.join(users, user, 'applet', 'local', APPID, 'usr', 'gamecaches', 'config_cn'));
    }
  }
  return dirs;
}

function cachedPackCandidates() {
  const found = [];
  for (const dir of cacheDirs()) {
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (file.endsWith('.json')) found.push(path.join(dir, file));
    }
  }
  return found;
}

// 缓存目录里同时躺着 bundle 描述文件和打包好的资源包；游戏更新后旧包可能还在，取最新写入的资源包。
export function findCachedConfigPack() {
  const candidates = cachedPackCandidates()
    .map(file => ({ file, stat: fs.statSync(file) }))
    .filter(({ stat }) => stat.size > 1_000_000);
  if (!candidates.length) return null;
  return candidates.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)[0].file;
}

export function findConfigPack() {
  if (process.env.CW_CONFIG_PACK && fs.existsSync(process.env.CW_CONFIG_PACK)) return process.env.CW_CONFIG_PACK;
  const cached = findCachedConfigPack();
  if (cached) return cached;
  return fs.existsSync(CONFIG_PACK_PATH) ? CONFIG_PACK_PATH : null;
}

// 打包格式是嵌套数组，每张表都是 [索引, "表名", {data: [...]}]。递归把带名字的对象捞出来。
export function extractTables(pack) {
  const tables = {};
  const walk = (node) => {
    if (!Array.isArray(node)) return;
    if (
      node.length >= 3 &&
      typeof node[0] === 'number' &&
      typeof node[1] === 'string' &&
      node[2] !== null &&
      typeof node[2] === 'object' &&
      !Array.isArray(node[2])
    ) {
      tables[node[1]] = node[2];
    }
    for (const child of node) walk(child);
  };
  walk(pack);
  return tables;
}

export function loadTables(file = findConfigPack()) {
  if (!file) throw new Error('找不到配置表缓存，先在电脑版微信或电脑版抖音打开一次游戏，或设置 CW_CONFIG_PACK');
  return extractTables(JSON.parse(fs.readFileSync(file, 'utf8')));
}

const rows = (tables, name) => (Array.isArray(tables[name]?.data) ? tables[name].data : []);

export function displayMaterial(config, id) {
  return config?.materialName?.(id) || '未知材料';
}

export function loadConfig({ file } = {}) {
  const tables = loadTables(file);
  const resourceCfg = new Map(rows(tables, 'ResourceCfg').map((row) => [row.id, row]));
  const itemCfg = new Map(rows(tables, 'ItemCfg').map(row => [row.id, row]));

  const access = new Map(rows(tables, 'ItemAccessCfg').map(row => [row.id, row.name]));
  const sources = new Map(rows(tables, 'ItemJumpCfg').map(row => [row.id,
    [...new Set((row.accessList ?? []).map(key => access.get(key)).filter(Boolean))]]));
  return {
    materialSources(id) { return sources.get(RESOURCE[id] ?? id) ?? []; },
    tables,
    names: Object.keys(tables).sort(),
    materialName(id) {
      const key = RESOURCE[id] ?? id;
      return resourceCfg.get(key)?.show_name || itemCfg.get(key)?.show_name
        || (key === 'SNOWBALL_STAMINA' ? '雪球体力' : key === 'DUAL_COMBINE_STAMINA' ? '工坊体力' : '未知材料');
    },
    // 数字枚举先转字符串 id，再从 ResourceCfg 取展示名。
    resourceName(res) {
      const id = typeof res === 'number' ? RESOURCE[res] ?? String(res) : res;
      return resourceCfg.get(id)?.show_name ?? (id === 'SNOWBALL_STAMINA' ? '雪球体力' : id === 'DUAL_COMBINE_STAMINA' ? '工坊体力' : `资源 #${res}`);
    },
    resourceId(res) {
      return typeof res === 'number' ? RESOURCE[res] ?? String(res) : res;
    },
    // 挂机等级上限由主线进度决定：取 stage <= mainlineStage-1 的最高等级。
    afkMaxLevel(mainlineStage) {
      let best = 0;
      for (const row of rows(tables, 'OfflineCfg')) {
        if (row.stage <= mainlineStage - 1 && row.level > best) best = row.level;
      }
      return best;
    },
    // 下一个有奖励的挂机等级；reward 为空的等级不产出，客户端会跳过。
    nextAfkRewardLevel(rewardedLevel) {
      for (const row of rows(tables, 'OfflineLvRewardCfg')) {
        if (row.level > rewardedLevel && row.reward.length > 0) return row.level;
      }
      return null;
    },
  };
}

let cached = null;
export function getConfig() {
  if (!cached) cached = loadConfig();
  return cached;
}
