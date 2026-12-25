import { toNumber } from './client.mjs';

const rows = (config, name) => config?.tables?.[name]?.data ?? [];
const UNLOCKED = 2;
const HALF_LOCKED = 1;
const LOCKED = 0;

function staminaOf(resources) {
  const row = resources?.list?.find(item => item.res === 8);
  const amount = row ? toNumber(row.amount) : NaN;
  return Number.isSafeInteger(amount) ? amount : null;
}

function pieceCfg(config, pieceId) {
  return rows(config, 'DualCombinePieceCfg').find(row => row.pieceId === pieceId) ?? null;
}

function produceCost(config, pieceId) {
  const row = rows(config, 'DualCombineProduceCfg').find(item => item.produceid === pieceId);
  if (!row) return 0;
  return Number.isSafeInteger(row.cost) ? row.cost : null;
}

function unlockedCount(cells, pieceId) {
  return cells.filter(cell => cell?.piece?.pieceCfgId === pieceId && cell.state === UNLOCKED).length;
}

function orderReady(order, cells) {
  return Array.isArray(order?.reqs) && order.reqs.length > 0
    && order.reqs.every(req => typeof req.pieceCfgId === 'string' && unlockedCount(cells, req.pieceCfgId) >= (req.count || 0));
}

function mergePair(cells, config) {
  const groups = new Map();
  for (const cell of cells) {
    if (!cell?.piece || cell.state === LOCKED) continue;
    const cfg = pieceCfg(config, cell.piece.pieceCfgId);
    if (!cfg?.nextId) continue;
    const list = groups.get(cell.piece.pieceCfgId) ?? [];
    list.push(cell);
    groups.set(cell.piece.pieceCfgId, list);
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const unlocked = list.filter(cell => cell.state === UNLOCKED).sort((a, b) => a.cellId - b.cellId);
    if (!unlocked.length) continue;
    const half = list.filter(cell => cell.state === HALF_LOCKED).sort((a, b) => a.cellId - b.cellId);
    if (half.length) return { fromCellId: unlocked[0].cellId, toCellId: half[0].cellId };
    if (unlocked.length >= 2) return { fromCellId: unlocked[0].cellId, toCellId: unlocked[1].cellId };
  }
  return null;
}

function producerReady(cell, config, stamina, now) {
  if (!cell?.piece || cell.state !== UNLOCKED) return false;
  const cfg = pieceCfg(config, cell.piece.pieceCfgId);
  if (cfg?.type !== '生产器') return false;
  const cd = toNumber(cell.piece.produceCdTs);
  if (Number.isFinite(cd) && cd > now) return false;
  const cost = produceCost(config, cell.piece.pieceCfgId);
  return cost != null && stamina >= cost;
}

export async function runDualCombine(client, protocol, config, player, { enabled = () => true, report } = {}) {
  if (!enabled() || !client.connected) return;
  const openLevel = rows(config, 'ModuleOpenCfg').find(row => row.moduleId === '二合玩法')?.playerLevel;
  if (!Number.isSafeInteger(openLevel) || !(player?.level >= openLevel)) {
    report?.({ skipped: true, reason: '工坊尚未开放', label: '工坊' });
    return;
  }
  if (!protocol.DualCombineInfoRequest || !protocol.DualCombineInfoResponse) {
    report?.({ skipped: true, reason: '当前协议缺少工坊状态', label: '工坊' });
    return;
  }
  let acted = 0;
  for (let n = 0; n < 24 && enabled() && client.connected; n += 1) {
    const [info, resources] = await Promise.all([
      client.request('DualCombineInfoRequest', {}, 'DualCombineInfoResponse', 8000),
      client.request('AllResourceRequest', {}, 'AllResourceResponse', 8000),
    ]);
    if (!Array.isArray(info?.cells)) { report?.({ skipped: true, reason: '工坊棋盘未确认', label: '工坊' }); return; }
    const stamina = staminaOf(resources);
    if (stamina == null) { report?.({ skipped: true, reason: '工坊体力未确认', label: '工坊' }); return; }
    const now = Math.floor((Date.now() + (client.serverClockOffsetMs || 0)) / 1000);
    const order = (info.orders ?? []).find(row => orderReady(row, info.cells));
    if (order && protocol.DualCombineSubmitOrderRequest) {
      try {
        await client.sendWatch('DualCombineSubmitOrderRequest', { slot: order.slot }, { window: 600 });
        const after = await client.request('DualCombineInfoRequest', {}, 'DualCombineInfoResponse', 8000);
        const confirmed = Array.isArray(after.orders) && !after.orders.some(row => row.slot === order.slot && row.orderId === order.orderId);
        report?.({ ok: confirmed, sent: true, status: confirmed ? 'confirmed' : 'unknown', label: '工坊提交订单', reason: confirmed ? '' : '提交已发送，订单尚未确认' });
        if (!confirmed) return;
        acted += 1;
        continue;
      } catch (error) {
        report?.({ ok: false, label: '工坊提交订单', error: error.message });
        return;
      }
    }
    const pair = mergePair(info.cells, config);
    if (pair && protocol.DualCombineMoveRequest && protocol.DualCombineMoveResponse) {
      try {
        const reply = await client.request('DualCombineMoveRequest', pair, 'DualCombineMoveResponse', 8000);
        const confirmed = Array.isArray(reply?.cells) && reply.cells.length > 0;
        report?.({ ok: confirmed, sent: true, status: confirmed ? 'confirmed' : 'unknown', label: '工坊合成棋子', reason: confirmed ? '' : '合成已发送，棋盘尚未确认' });
        if (!confirmed) return;
        acted += 1;
        continue;
      } catch (error) {
        report?.({ ok: false, label: '工坊合成棋子', error: error.message });
        return;
      }
    }
    const empty = info.cells.some(cell => cell && !cell.piece && cell.state === UNLOCKED);
    const producer = info.cells.find(cell => producerReady(cell, config, stamina, now));
    if (empty && producer && protocol.DualCombineProduceRequest && protocol.DualCombineProduceResponse) {
      try {
        const reply = await client.request('DualCombineProduceRequest', { cellId: producer.cellId }, 'DualCombineProduceResponse', 8000);
        const confirmed = Boolean(reply?.newPiece?.pieceCfgId || reply?.produceCell);
        report?.({ ok: confirmed, sent: true, status: confirmed ? 'confirmed' : 'unknown', label: '工坊生产棋子', reason: confirmed ? '' : '生产已发送，棋盘尚未确认' });
        if (!confirmed) return;
        acted += 1;
        continue;
      } catch (error) {
        report?.({ ok: false, label: '工坊生产棋子', error: error.message });
        return;
      }
    }
    if (!acted) report?.({ skipped: true, reason: stamina < 1 ? '工坊体力不足' : '当前没有可提交、合成或生产的棋子', label: '工坊' });
    return;
  }
}
