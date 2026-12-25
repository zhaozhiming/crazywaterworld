// Offline checks for same-round farm planting, leftover arena tickets, league fights and workshop stamina.
import assert from 'node:assert/strict';
import { loadProtocol } from '../src/proto.mjs';
import { loadConfig } from '../src/config.mjs';
import { defaultSettings } from '../src/automation-settings.mjs';
import { planWorld, runWorldRound, surveyWorld } from '../src/world.mjs';
import { runArenaTickets } from '../src/arena.mjs';
import { runLeagueFights } from '../src/league-fight.mjs';
import { runDualCombine } from '../src/dual-combine.mjs';

const protocol = loadProtocol();
const actual = loadConfig();
const results = [];
const check = async (name, run) => {
  try { await run(); results.push({ name, passed: true }); console.log('通过：' + name); }
  catch (error) { results.push({ name, passed: false, error: error.stack }); console.error('失败：' + name + '\n' + error.stack); }
};

await check('协议包含竞技场扫荡、积分赛挑战和工坊请求', () => {
  for (const name of [
    'ArenaSweepRequest', 'ArenaChallengeRequest', 'ArenaChallengeResponse',
    'LeagueInfoRequest', 'LeagueInfoResponse', 'LeagueRefreshRivalRequest', 'LeagueRefreshRivalResponse',
    'LeagueFightRequest', 'LeagueFightResponse',
    'DualCombineInfoRequest', 'DualCombineInfoResponse', 'DualCombineProduceRequest', 'DualCombineProduceResponse',
    'DualCombineMoveRequest', 'DualCombineMoveResponse', 'DualCombineSubmitOrderRequest',
  ]) assert.ok(protocol[name], name);
  assert.equal(protocol.ArenaSweepResponse, undefined);
  assert.equal(protocol.DualCombineSubmitOrderResponse, undefined);
});

await check('收割成功后同一轮补种空地', async () => {
  const now = Math.floor(Date.now() / 1000);
  const config = { materialName: id => id, tables: {
    GameParamCfg: { data: [{ paramName: '产品存量初始上限', paramValue: 50 }, { paramName: '初始人口', paramValue: 1 }, { paramName: '初始人口上限', paramValue: 10 }] },
    BuildingCfg: { data: [{ buildingType: '农田', name: '农田' }] },
    FarmlandPlantCfg: { data: [{ id: '小麦', material: ['小麦种子', 1], time: 60, produceNum: 5 }] },
  } };
  const farmProtocol = Object.fromEntries(['OnWater', 'AllItem', 'AllResource', 'WeekInfo', 'WeekOrderInfo', 'MyResFields', 'MyFleets', 'FarmHarvest']
    .flatMap(type => [[type + 'Request', true], [type + 'Response', true]]));
  farmProtocol.FarmPlantRequest = true;
  const plot = { buildingId: '1农田', level: 1, farm: { productId: '小麦', ripeTime: now - 10 } };
  const client = {
    connected: true, player: { playerId: '91001', worldId: 1001001, level: 16 },
    writes: [],
    async request(name) {
      if (name === 'OnWaterRequest') return { workerOrder: [], building: [structuredClone(plot)] };
      if (name === 'AllItemRequest') return { items: [{ itemId: '小麦种子', num: 3 }, { itemId: '小麦', num: 0 }] };
      if (name === 'AllResourceRequest') return { list: [] };
      if (name === 'WeekInfoRequest') return { activityTime: [] };
      if (name === 'WeekOrderInfoRequest') return { order: [] };
      if (name === 'MyResFieldsRequest') return { fields: [] };
      if (name === 'MyFleetsRequest') return { fleets: [] };
      if (name === 'FarmHarvestRequest') {
        this.writes.push(name);
        plot.farm = { productId: '', ripeTime: 0 };
        return { reward: [{ reward: { id: '小麦', num: 5 } }] };
      }
      throw new Error('意外请求 ' + name);
    },
    async sendWatch(name, body) {
      assert.equal(name, 'FarmPlantRequest');
      this.writes.push(name);
      plot.farm = { productId: body.args[0].productId, ripeTime: now + 60 };
    },
  };
  const settings = defaultSettings();
  settings.loop.world = true; settings.farm.enabled = true; settings.farm.harvest = true; settings.farm.autoPlant = true;
  const survey = await surveyWorld(client, farmProtocol, { config, player: client.player, includeWeekOrder: false });
  const plan = planWorld(survey, { config, settings, enabled: kind => kind === 'farm' });
  assert.ok(plan.actions.some(step => step.request === 'FarmHarvestRequest'));
  assert.ok(!plan.actions.some(step => step.request === 'FarmPlantRequest'), '收割前计划不能给仍占用的地块播种');
  const result = await runWorldRound(client, farmProtocol, plan, { config, player: client.player, allowMutate: true, settings, enabled: kind => kind === 'farm' });
  assert.deepEqual(client.writes, ['FarmHarvestRequest', 'FarmPlantRequest']);
  assert.equal(plot.farm.productId, '小麦');
  assert.ok(result.results.some(row => row.ok && row.step?.request === 'FarmPlantRequest'));
});

await check('日常完成后继续消耗剩余竞技场挑战券，没有更高排名时扫荡', async () => {
  const player = { playerId: 900, level: 17, worldId: 2004001001 };
  const state = {
    tickets: 2, times: 3, writes: [],
    arena: {
      myself: { rankNo: 120, id: 900, power: 100 },
      top3: [1, 2, 3].map(rank => ({ rankNo: rank, id: rank, power: 1 })), dailyChallengeTimes: 3,
      challenges: [{ rankNo: 80, id: 112, power: 50 }, { rankNo: 90, id: 114, power: 80 }, { rankNo: 130, id: 113, power: 1 }],
    },
  };
  const client = {
    connected: true, serverClockOffsetMs: 0,
    async request(name, body) {
      if (name === 'DailyTaskInfoRequest') return { dailyTask: [{ id: 1005, progress: 3, targetProgress: 3 }] };
      if (name === 'ArenaInfoRequest') return structuredClone(state.arena);
      if (name === 'AllResourceRequest') return { list: [{ res: 5, amount: state.tickets }] };
      if (name === 'ArenaChallengeRequest') {
        state.writes.push([name, body.rank]);
        state.tickets -= 1; state.times += 1; state.arena.dailyChallengeTimes = state.times;
        state.arena.challenges = state.arena.challenges.filter(row => row.rankNo >= 120);
        return { reportId: 901, isChange: false };
      }
      throw new Error('意外请求 ' + name);
    },
    async sendWatch(name) {
      assert.equal(name, 'ArenaSweepRequest');
      state.writes.push([name]);
      state.tickets -= 1; state.times += 1; state.arena.dailyChallengeTimes = state.times;
    },
  };
  const reports = [];
  await runArenaTickets(client, protocol, player, { report: entry => reports.push(entry) });
  assert.deepEqual(state.writes, [['ArenaChallengeRequest', 80], ['ArenaSweepRequest']]);
  assert.equal(state.tickets, 0);
  assert.equal(reports.filter(row => row.ok).length, 2);
});

await check('日常未完成时不额外消耗竞技场挑战券', async () => {
  const writes = [];
  const client = {
    connected: true,
    async request(name) {
      if (name === 'DailyTaskInfoRequest') return { dailyTask: [{ id: 1005, progress: 1, targetProgress: 3 }] };
      writes.push(name);
      throw new Error('日常未完成时不应继续挑战');
    },
  };
  await runArenaTickets(client, protocol, { playerId: 900 }, {});
  assert.deepEqual(writes, []);
});

await check('积分赛只使用现有挑战券，不刷新对手也不购买次数', async () => {
  const config = { tables: { ModuleOpenCfg: { data: [{ moduleId: '跨服积分赛', playerLevel: 25 }] } } };
  const state = { tickets: 2, writes: [] };
  const client = {
    connected: true,
    async request(name, body) {
      if (name === 'LeagueInfoRequest') return { ownFormations: [{ index: 0 }] };
      if (name === 'AllResourceRequest') return { list: [{ res: 6, amount: state.tickets }] };
      if (name === 'LeagueRefreshRivalRequest') {
        assert.equal(body.isRefresh, false);
        return { rivals: [
          { playerId: 22, nickname: '高战', power: 900 },
          { playerId: 11, nickname: '低战', power: 100 },
        ], refreshTimes: 0 };
      }
      if (name === 'LeagueFightRequest') {
        state.writes.push(body.playerId);
        state.tickets -= 1;
        return { lPlayer: { playerId: 1 }, rPlayer: { playerId: 11 }, records: [], win: 1 };
      }
      throw new Error('意外请求 ' + name);
    },
  };
  const reports = [];
  await runLeagueFights(client, protocol, config, { level: 29 }, { report: entry => reports.push(entry) });
  assert.equal(state.writes.length, 2);
  assert.equal(state.tickets, 0);
  assert.equal(reports.filter(row => row.ok).length, 2);
});

await check('积分赛挑战券不足时不购买也不开战', async () => {
  const config = { tables: { ModuleOpenCfg: { data: [{ moduleId: '跨服积分赛', playerLevel: 25 }] } } };
  const writes = [];
  const client = {
    connected: true,
    async request(name) {
      if (name === 'LeagueInfoRequest') return { ownFormations: [{ index: 0 }] };
      if (name === 'AllResourceRequest') return { list: [{ res: 6, amount: 0 }] };
      writes.push(name);
      throw new Error('没有挑战券时不应继续请求');
    },
  };
  const reports = [];
  await runLeagueFights(client, protocol, config, { level: 29 }, { report: entry => reports.push(entry) });
  assert.deepEqual(writes, []);
  assert.match(reports[0].reason, /用完/);
});

await check('工坊提交已备齐订单、合成并消耗体力生产，不买体力', async () => {
  const piece = actual.tables.DualCombinePieceCfg.data.find(row => row.nextId && row.type === '普通');
  const producer = actual.tables.DualCombineProduceCfg.data.find(row => row.cost > 0);
  assert.ok(piece && producer);
  const config = { tables: {
    ModuleOpenCfg: actual.tables.ModuleOpenCfg,
    DualCombinePieceCfg: actual.tables.DualCombinePieceCfg,
    DualCombineProduceCfg: actual.tables.DualCombineProduceCfg,
  } };
  const state = {
    stamina: 3, writes: [],
    cells: [
      { cellId: 1, state: 2, piece: { pieceCfgId: piece.pieceId } },
      { cellId: 2, state: 2, piece: { pieceCfgId: piece.pieceId } },
      { cellId: 3, state: 2, piece: { pieceCfgId: producer.produceid } },
      { cellId: 4, state: 2 },
    ],
    orders: [{ slot: 1, orderId: 9, reqs: [{ pieceCfgId: piece.nextId, count: 1 }] }],
  };
  const client = {
    connected: true, serverClockOffsetMs: 0,
    async request(name, body) {
      if (name === 'DualCombineInfoRequest') return { cells: structuredClone(state.cells), orders: structuredClone(state.orders) };
      if (name === 'AllResourceRequest') return { list: [{ res: 8, amount: state.stamina }] };
      if (name === 'DualCombineMoveRequest') {
        state.writes.push(['move', body.fromCellId, body.toCellId]);
        const from = state.cells.find(cell => cell.cellId === body.fromCellId);
        const to = state.cells.find(cell => cell.cellId === body.toCellId);
        from.piece = undefined;
        to.piece = { pieceCfgId: piece.nextId };
        return { cells: structuredClone(state.cells) };
      }
      if (name === 'DualCombineProduceRequest') {
        state.writes.push(['produce', body.cellId]);
        state.stamina -= producer.cost;
        const empty = state.cells.find(cell => !cell.piece && cell.state === 2);
        empty.piece = { pieceCfgId: piece.pieceId };
        return { cellId: body.cellId, newPiece: structuredClone(empty), produceCell: structuredClone(state.cells.find(cell => cell.cellId === body.cellId)) };
      }
      throw new Error('意外请求 ' + name);
    },
    async sendWatch(name, body) {
      assert.equal(name, 'DualCombineSubmitOrderRequest');
      state.writes.push(['submit', body.slot]);
      state.orders = [];
      const used = state.cells.find(cell => cell.piece?.pieceCfgId === piece.nextId);
      used.piece = undefined;
    },
  };
  const reports = [];
  await runDualCombine(client, protocol, config, { level: 29 }, { report: entry => reports.push(entry) });
  assert.deepEqual(state.writes.slice(0, 3).map(row => row[0]), ['move', 'submit', 'produce']);
  assert.ok(state.stamina < 3);
  assert.ok(reports.some(row => row.ok && row.label === '工坊生产棋子'));
  assert.ok(!state.writes.some(row => String(row[0]).includes('Buy') || String(row[0]).includes('Sell')));
});

await check('工坊体力不足时不购买也不生产', async () => {
  const producer = actual.tables.DualCombineProduceCfg.data.find(row => row.cost > 0);
  const config = { tables: {
    ModuleOpenCfg: actual.tables.ModuleOpenCfg,
    DualCombinePieceCfg: actual.tables.DualCombinePieceCfg,
    DualCombineProduceCfg: actual.tables.DualCombineProduceCfg,
  } };
  const writes = [];
  const client = {
    connected: true, serverClockOffsetMs: 0,
    async request(name) {
      if (name === 'DualCombineInfoRequest') return {
        cells: [
          { cellId: 1, state: 2, piece: { pieceCfgId: producer.produceid } },
          { cellId: 2, state: 2 },
        ],
        orders: [],
      };
      if (name === 'AllResourceRequest') return { list: [{ res: 8, amount: 0 }] };
      writes.push(name);
      throw new Error('体力不足时不应生产');
    },
    async sendWatch(name) { writes.push(name); },
  };
  const reports = [];
  await runDualCombine(client, protocol, config, { level: 29 }, { report: entry => reports.push(entry) });
  assert.deepEqual(writes, []);
  assert.match(reports[0].reason, /体力不足|没有可提交/);
});

console.log(`${results.filter(row => row.passed).length}/${results.length} 通过`);
if (results.some(row => !row.passed)) process.exitCode = 1;
