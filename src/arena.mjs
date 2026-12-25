import { toNumber } from './client.mjs';
import { uidText } from './hero-equipment.mjs';

const busy = new WeakSet();
const attempted = new WeakMap();
const skipped = reason => ({ skipped: true, reason });

function evaluateArena({ task, probe, dailyResetTime, client, now }) {
  if (!task || task.progress >= task.targetProgress) return { status: 'done', reason: '今日竞技场任务已完成' };
  const info = probe('ArenaInfoRequest');
  const tickets = probe('AllResourceRequest')?.list?.find(row => row.res === 5);
  if (!tickets || !Number.isSafeInteger(toNumber(tickets.amount)) || toNumber(tickets.amount) < 1) {
    return { status: 'waiting', reason: '挑战券不足或未能确认余额' };
  }
  const self = info?.myself;
  const selfId = uidText(self?.id);
  if (!selfId || !Number.isSafeInteger(self.rankNo) || self.rankNo < 1 || !Array.isArray(info.challenges)) {
    return { status: 'waiting', reason: '尚未取得竞技场排名或对手名单' };
  }
  // ArenaModel builds the visible list from top3, challenges and (when missing)
  // myself. ArenaChallengeItem enables entries 4+ outside the top ten; rows
  // ranked below the player are sweep targets with a different protocol.
  const ranks = new Map();
  const contested = new Set();
  for (const row of [...(info.top3 ?? []), ...info.challenges, self]) {
    if (ranks.has(row.rankNo) && uidText(ranks.get(row.rankNo).id) !== uidText(row.id)) contested.add(row.rankNo);
    ranks.set(row.rankNo, row);
  }
  const roster = [...ranks.values()];
  roster.sort((a, b) => a.rankNo - b.rankNo);
  const targets = roster.filter((row, i) => !contested.has(row.rankNo)
    && (self.rankNo <= 10 || (i >= 3 && row.rankNo > 3 && info.challenges.includes(row)))
    && Number.isSafeInteger(row.rankNo) && row.rankNo > 0 && row.rankNo < self.rankNo
    && uidText(row.id) && uidText(row.id) !== selfId && Number.isFinite(toNumber(row.power)));
  if (!targets.length) return { status: 'waiting', reason: '没有排名在自己之前的可挑战对手，排名靠后的对手属于扫荡' };
  const target = targets.sort((a, b) => toNumber(a.power) - toNumber(b.power) || b.rankNo - a.rankNo)[0];
  const reset = dailyResetTime || Math.floor((now + 28800) / 86400);
  const snapshot = JSON.stringify([reset, task.progress, info.dailyChallengeTimes, selfId, self.rankNo,
    roster.map(row => [row.rankNo, uidText(row.id)])]);
  const previous = client && attempted.get(client);
  if (previous?.reset === reset && previous.snapshots.has(snapshot)) {
    return { status: 'waiting', reason: '已尝试过本轮名单，等待对手名单或挑战次数更新' };
  }
  return { status: 'ready', actions: [{ request: 'ArenaChallengeRequest', response: 'ArenaChallengeResponse',
    body: { rank: target.rankNo, challengeId: uidText(target.id) }, arenaSnapshot: snapshot, arenaReset: reset,
    cost: '挑战券 ×1', note: '挑战第 ' + target.rankNo + ' 名对手（战力 ' + toNumber(target.power) + '）' }] };
}

async function runArena({ client, protocol, action, timeout, allowAction }) {
  if (busy.has(client)) return skipped('正在核对上一场竞技场挑战');
  busy.add(client);
  try {
    const request = name => client.request(name + 'Request', {}, name + 'Response', timeout);
    const daily = await request('DailyTaskInfo');
    const task = daily.dailyTask?.find(row => row.id === 1005);
    if (!task || task.progress >= task.targetProgress) return skipped('今日无需再挑战竞技场');
    const [info, resources] = await Promise.all([request('ArenaInfo'), request('AllResource')]);
    const fresh = evaluateArena({ task, client, dailyResetTime: daily.dailyResetTime,
      now: (Date.now() + (client.serverClockOffsetMs || 0)) / 1000,
      probe: name => name === 'ArenaInfoRequest' ? info : resources });
    const current = fresh.actions?.[0];
    if (!current) return skipped(fresh.reason);
    if (current.arenaSnapshot !== action.arenaSnapshot || current.body.challengeId !== action.body.challengeId
      || current.body.rank !== action.body.rank) return skipped('竞技场排名或对手名单已更新，请按最新名单再挑战');
    if (!allowAction(1005, action)) return skipped('竞技场挑战已关闭');
    if (!protocol.ArenaChallengeResponse) throw new Error('缺少竞技场挑战回包定义');
    let previous = attempted.get(client);
    if (!previous || previous.reset !== current.arenaReset) {
      previous = { reset: current.arenaReset, snapshots: new Set() };
      attempted.set(client, previous);
    }
    previous.snapshots.add(current.arenaSnapshot);
    const id = BigInt(current.body.challengeId);
    const challengeId = { low: Number(BigInt.asIntN(32, id)), high: Number(id >> 32n), unsigned: false };
    const body = await client.request('ArenaChallengeRequest', { rank: current.body.rank, challengeId }, 'ArenaChallengeResponse', timeout);
    if (body?.isChange) return skipped('对手排名已变更，本轮未挑战，等待新名单');
    if (uidText(body?.reportId)) return { body };
    const after = await request('ArenaInfo');
    if (!(after.dailyChallengeTimes > info.dailyChallengeTimes)) throw new Error('未确认竞技场战报或挑战次数变化');
    return { body };
  } finally {
    busy.delete(client);
  }
}

function arenaTickets(resources) {
  const tickets = resources?.list?.find(row => row.res === 5);
  const amount = tickets ? toNumber(tickets.amount) : NaN;
  return Number.isSafeInteger(amount) ? amount : null;
}

function pickArenaTarget(info, playerId) {
  const self = info?.myself;
  const selfId = uidText(self?.id) ?? uidText(playerId);
  if (!selfId || !Number.isSafeInteger(self.rankNo) || self.rankNo < 1 || !Array.isArray(info.challenges)) return null;
  const ranks = new Map();
  const contested = new Set();
  for (const row of [...(info.top3 ?? []), ...info.challenges, self]) {
    if (ranks.has(row.rankNo) && uidText(ranks.get(row.rankNo).id) !== uidText(row.id)) contested.add(row.rankNo);
    ranks.set(row.rankNo, row);
  }
  const roster = [...ranks.values()].sort((a, b) => a.rankNo - b.rankNo);
  const targets = roster.filter((row, i) => !contested.has(row.rankNo)
    && (self.rankNo <= 10 || (i >= 3 && row.rankNo > 3 && info.challenges.includes(row)))
    && Number.isSafeInteger(row.rankNo) && row.rankNo > 0 && row.rankNo < self.rankNo
    && uidText(row.id) && uidText(row.id) !== selfId && Number.isFinite(toNumber(row.power)));
  return targets.sort((a, b) => toNumber(a.power) - toNumber(b.power) || b.rankNo - a.rankNo)[0] ?? null;
}

function lowerArenaTarget(info, playerId) {
  const self = info?.myself;
  const selfId = uidText(self?.id) ?? uidText(playerId);
  if (!selfId || !Array.isArray(info?.challenges)) return null;
  return info.challenges.find(row => Number.isSafeInteger(row.rankNo) && row.rankNo > self.rankNo
    && uidText(row.id) && uidText(row.id) !== selfId) ?? null;
}

export async function runArenaTickets(client, protocol, player, { enabled = () => true, report } = {}) {
  if (!enabled() || !client.connected) return;
  const daily = await client.request('DailyTaskInfoRequest', {}, 'DailyTaskInfoResponse', 8000);
  const task = daily.dailyTask?.find(row => row.id === 1005);
  if (!task || task.progress < task.targetProgress) return;
  for (let n = 0; n < 10 && enabled() && client.connected; n += 1) {
    const [info, resources] = await Promise.all([
      client.request('ArenaInfoRequest', {}, 'ArenaInfoResponse', 8000),
      client.request('AllResourceRequest', {}, 'AllResourceResponse', 8000),
    ]);
    const tickets = arenaTickets(resources);
    if (tickets == null) { report?.({ skipped: true, reason: '挑战券余额未确认', label: '竞技场挑战' }); return; }
    if (tickets < 1) { report?.({ skipped: true, reason: '挑战券已用完', label: '竞技场挑战' }); return; }
    const target = pickArenaTarget(info, player?.playerId);
    if (target) {
      const id = BigInt(uidText(target.id));
      const challengeId = { low: Number(BigInt.asIntN(32, id)), high: Number(id >> 32n), unsigned: false };
      const beforeTimes = info.dailyChallengeTimes ?? 0;
      try {
        const body = await client.request('ArenaChallengeRequest', { rank: target.rankNo, challengeId }, 'ArenaChallengeResponse', 15000);
        if (body?.isChange) { report?.({ skipped: true, reason: '对手排名已变更，等待新名单', label: '竞技场挑战' }); return; }
        const after = await client.request('ArenaInfoRequest', {}, 'ArenaInfoResponse', 8000);
        const confirmed = uidText(body?.reportId) || (after.dailyChallengeTimes > beforeTimes);
        report?.({ ok: confirmed, sent: true, status: confirmed ? 'confirmed' : 'unknown',
          label: '竞技场挑战第 ' + target.rankNo + ' 名', reason: confirmed ? '' : '挑战已发送，次数尚未确认' });
        if (!confirmed) return;
      } catch (error) {
        report?.({ ok: false, label: '竞技场挑战', error: error.message });
        return;
      }
      continue;
    }
    if (!protocol.ArenaSweepRequest || !lowerArenaTarget(info, player?.playerId)) {
      report?.({ skipped: true, reason: '没有可挑战或可扫荡的对手', label: '竞技场挑战' });
      return;
    }
    const beforeTimes = info.dailyChallengeTimes ?? 0;
    try {
      await client.sendWatch('ArenaSweepRequest', {}, { window: 600 });
      const [afterInfo, afterResources] = await Promise.all([
        client.request('ArenaInfoRequest', {}, 'ArenaInfoResponse', 8000),
        client.request('AllResourceRequest', {}, 'AllResourceResponse', 8000),
      ]);
      const confirmed = (afterInfo.dailyChallengeTimes > beforeTimes) || (arenaTickets(afterResources) < tickets);
      report?.({ ok: confirmed, sent: true, status: confirmed ? 'confirmed' : 'unknown',
        label: '竞技场扫荡', reason: confirmed ? '' : '扫荡已发送，次数尚未确认' });
      if (!confirmed) return;
    } catch (error) {
      report?.({ ok: false, label: '竞技场扫荡', error: error.message });
      return;
    }
  }
}

export const arenaDailyDriver = {
  id: 1005, title: '竞技场战斗',
  probes: [['ArenaInfoRequest', {}], ['AllResourceRequest', {}]],
  evaluate: evaluateArena, run: runArena,
};
