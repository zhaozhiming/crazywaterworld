import { toNumber } from './client.mjs';
import { exactAutomationId, automationWireId } from './automation-policy.mjs';

const rows = (config, name) => config?.tables?.[name]?.data ?? [];

function leagueTickets(resources) {
  const tickets = resources?.list?.find(row => row.res === 6);
  const amount = tickets ? toNumber(tickets.amount) : NaN;
  return Number.isSafeInteger(amount) ? amount : null;
}

function rivalPower(row) {
  const power = toNumber(row?.power);
  return Number.isFinite(power) ? power : Number.POSITIVE_INFINITY;
}

export async function runLeagueFights(client, protocol, config, player, { enabled = () => true, report } = {}) {
  if (!enabled() || !client.connected) return;
  const openLevel = rows(config, 'ModuleOpenCfg').find(row => row.moduleId === '跨服积分赛')?.playerLevel;
  if (!Number.isSafeInteger(openLevel) || !(player?.level >= openLevel)) {
    report?.({ skipped: true, reason: '跨服积分赛尚未开放', label: '积分赛挑战' });
    return;
  }
  if (!protocol.LeagueFightRequest || !protocol.LeagueFightResponse || !protocol.LeagueRefreshRivalRequest || !protocol.LeagueRefreshRivalResponse) {
    report?.({ skipped: true, reason: '当前协议缺少积分赛挑战能力', label: '积分赛挑战' });
    return;
  }
  for (let n = 0; n < 10 && enabled() && client.connected; n += 1) {
    const [info, resources] = await Promise.all([
      client.request('LeagueInfoRequest', {}, 'LeagueInfoResponse', 8000),
      client.request('AllResourceRequest', {}, 'AllResourceResponse', 8000),
    ]);
    if (!Array.isArray(info?.ownFormations) || !info.ownFormations.length) {
      report?.({ skipped: true, reason: '积分赛编队未确认', label: '积分赛挑战' });
      return;
    }
    const tickets = leagueTickets(resources);
    if (tickets == null) { report?.({ skipped: true, reason: '积分赛挑战券未确认', label: '积分赛挑战' }); return; }
    if (tickets < 1) { report?.({ skipped: true, reason: '积分赛挑战券已用完', label: '积分赛挑战' }); return; }
    const rivalsReply = await client.request('LeagueRefreshRivalRequest', { isRefresh: false }, 'LeagueRefreshRivalResponse', 8000);
    const rivals = (rivalsReply.rivals ?? []).filter(row => exactAutomationId(row.playerId));
    if (!rivals.length) { report?.({ skipped: true, reason: '当前没有可挑战的积分赛对手', label: '积分赛挑战' }); return; }
    const target = rivals.sort((a, b) => rivalPower(a) - rivalPower(b))[0];
    const before = tickets;
    try {
      const reply = await client.request('LeagueFightRequest', { playerId: automationWireId(target.playerId) }, 'LeagueFightResponse', 20000);
      const afterResources = await client.request('AllResourceRequest', {}, 'AllResourceResponse', 8000);
      const after = leagueTickets(afterResources);
      const confirmed = Boolean(reply?.lPlayer || reply?.rPlayer) || Number.isSafeInteger(reply?.win) || (after != null && after < before);
      report?.({
        ok: confirmed, sent: true, status: confirmed ? 'confirmed' : 'unknown',
        label: '积分赛挑战 ' + (target.nickname || exactAutomationId(target.playerId)),
        reason: confirmed ? (reply.win ? '胜利' : '已结算') : '挑战已发送，结果尚未确认',
      });
      if (!confirmed) return;
    } catch (error) {
      report?.({ ok: false, label: '积分赛挑战', error: error.message });
      return;
    }
  }
}
