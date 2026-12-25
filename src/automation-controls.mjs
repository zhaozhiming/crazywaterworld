import { automationTasks } from './automation.mjs';

// 这里只定义界面的唯一入口；保存时仍使用原字段，不迁移或重置既有值。
const controls = [];
const add = (key, label, group, options = {}) => controls.push({ key, label, group, fields: [key], ...options });
add('loop.world', '基地执行总开关', '总控制');
add('loop.dailies', '日常行动与点金总开关', '总控制', { help: '控制英雄免费/券招募、点金、竞技场、海盗日常和折扣店。免费领奖等独立项目不由本项控制。' });
add('loop.tasks', '主线、支线与成就总开关', '总控制');
add('dailies.enabled', '每日任务与奖励总开关', '总控制', { help: '控制日常行动和每日任务、活跃宝箱、免费赠礼。钻石点金独立受点金和钻石开关限制。' });
add('heroes.enabled', '英雄养成总开关', '总控制', { help: '允许按英雄参数执行养成；自动养成还需开启下方“随挂机养成英雄”。' });
add('loop.heroes', '随挂机养成英雄', '总控制', { gates: ['heroes.enabled'] });
add('resources.allowDiamonds', '允许自动消耗钻石', '总控制', { help: '仅授权已开启项目在保存的保留量、次数和预算内消费。不会开启任何其他项目。' });
for (const [key,label] of [
 ['building.enabled','建筑总开关'],['building.collect','收取建筑产出'],['building.build','自动建造'],['building.upgrade','自动升级建筑'],['building.finish','自动完工'],['building.supply','缺料时为建筑备料'],['building.speedUp','建筑自动加速'],
 ['factory.enabled','工厂总开关'],['factory.gain','领取工厂产品'],['factory.produce','工厂自动生产'],['factory.cooperateNative','按需调整原生自动生产'],['factory.speedUp','工厂自动加速'],
 ['farm.enabled','农田总开关'],['resident.enabled','自动交居民订单'],['resident.reroll','刷新不符合条件的订单'],['resident.rewards','领取居民订单进度奖励'],['cargo.enabled','贸易港自动交货与收货'],['events.enabled','处理已支持的随机事件'],
 ['pet.enabled','海兽培育总开关'],['museum.enabled','自动探宝'],['museum.upgrade','升级博物馆技能与展区'],['gold.enabled','每日钻石点金'],['forge.enabled','装备自动锻造'],
]) {
 const base = key.split('.')[0], gates = key === 'gold.enabled' ? ['loop.dailies'] : key === 'forge.enabled' ? [] : ['loop.world'];
 if (['building','factory'].includes(base) && !key.endsWith('.enabled')) gates.push(base+'.enabled');
 add(key,label,'基地',{gates});
}
for (const [key,label] of [['fishing','自动钓鱼'],['floaters','拾取海面原料漂浮物'],['antiqueFloaters','打捞海面藏品宝箱'],['diving','潜水打捞原料'],['salvage','拾荒船自动拾荒'],['upgradeFishing','钓具强化与升级'],['upgradeDiving','潜水船坞强化与升级'],['upgradeSalvage','拾荒船强化与升级']]) add('gather.'+key,label,'采集',{gates:['loop.world']});
for (const [key,label] of [['claimTasks','领取每日任务奖励'],['claimDailyChest','领取每日活跃宝箱'],['claimWeeklyChest','领取每周活跃宝箱'],['claimGift','每日免费赠礼']]) add('dailies.'+key,label,'任务与领奖',{gates:['dailies.enabled']});
add('worldBoss.enabled','世界Boss每日首战派遣','世界与挑战',{help:'每天仅在服务器计数为0时派出一支空闲舰队；消耗汽油，结果不明确时不重复派遣。'});
add('radar.enabled','联盟情报自动处理','世界与挑战',{help:'逐条领取已完成奖励，并用所选空闲舰队处理新情报。不会开启游戏原生月卡自动功能；消耗遵守情报预算。'});
add('treasure.enabled','万吨巨轮自动参与','世界与挑战');
add('cityWar.enabled','城战自动接续','世界与挑战');
add('antique.enabled','藏品自动养成','英雄',{help:'按游戏配置 → 英雄 → 藏品养成执行激活、升星、大师等级和套装升级；只使用现有资源，不购买或消耗钻石。'});
add('trials.paid','试炼钻石扫荡','世界与挑战');
add('trials.ads','试炼免广告扫荡','世界与挑战');
const nativeKeys = new Set(['trialPaidSweep','trialAdSweep','diveEnhance','autoDive','salvageEnhance','autoSalvage','autoFish','fishEnhance','floaters','antiqueFloaters','cargo','farm','collect','finishUpgrade','build','buildSupply','upgrade','finishOrder','startProduce','speedUp','denyOrder','paidGold','dailyRewards','chests','gift','tasks']);
for (const task of automationTasks) {
 if (nativeKeys.has(task.key)) continue;
 const group = ['freeRecruit','ticketRecruit','freeAntiqueRecruit','antiqueRecruitRewards','heroRecruitRewards','heroAdRecruit','antiqueAdRecruit'].includes(task.key) ? '日常招募' : ['周期活动','限时活动'].includes(task.group) ? '活动' : ['联盟','挑战'].includes(task.group) ? '世界与挑战' : task.group === '日常' ? '日常行动' : task.group === '海面' ? '基地' : '任务与领奖';
 const gates = task.group==='日常' ? ['loop.dailies','dailies.enabled'] : task.key==='leagueFight'?['loop.dailies','dailies.enabled']:task.key==='dualCombine'?['loop.world']:task.key==='weekFactory'||task.key==='adSpeedUpBuilding'?['loop.world','building.enabled']:task.key==='adSpeedUpProduce'?['loop.world','factory.enabled']:task.key==='adSpeedUpMuseum'?['loop.world']:[];
 add('schedule.'+task.key,task.label,group,{gates,taskKey:task.key,...(task.key==='arena'?{help:'日常 3 次完成后，继续使用剩余挑战券。优先挑战排名更高的对手；没有更高排名时，对更低排名使用扫荡。不购买挑战券。'}:{}),...(task.key==='leagueFight'?{help:'默认关闭。使用现有积分赛挑战券挑战当前对手，优先战力较低者。不刷新对手，不购买挑战券。'}:{}),...(task.key==='dualCombine'?{help:'默认关闭。使用现有工坊体力生产棋子，并合成、提交已备齐的订单。不购买体力，不出售棋子。'}:{}),...(task.key==='pirate'?{help:'在游戏配置 → 世界 → 海盗日常扫荡选择种类。只使用每日免费次数，无需派舰队，不消耗汽油；与首杀配置独立。'}:{}),...(task.key==='guildTitleReward'?{help:'默认开启，每天只领取服务器确认可领的职级礼包；结果未知时保留记录，不重复提交。'}:{}),...(task.key==='seasonChest'?{help:'默认关闭。每箱消耗服务器指定的 3 把赛季钥匙，钥匙不足时等待，不花钻石。钥匙在进入新赛季时清零。'}:{})});
}
// 挂机页仅展示现有模块入口；其余细项仍使用原字段，在游戏配置编辑。
const idleModules = {
 'loop.world':['基地','building','基地运行'],
 'building.enabled':['基地','building','建筑'], 'factory.enabled':['基地','factory','工厂'],
 'farm.enabled':['基地','farm','农田'], 'resident.enabled':['基地','resident','居民需求'],
 'cargo.enabled':['基地','cargo','贸易港口'], 'events.enabled':['基地','events','随机事件'],
 'pet.enabled':['基地','pet','海兽培育室'], 'museum.enabled':['基地','museum','博物馆探宝'],
 'forge.enabled':['基地','forge','装备锻造'], 'gold.enabled':['基地','gold','每日付费点金'],
 'worldBoss.enabled':['世界','worldBoss','世界Boss首战'], 'radar.enabled':['世界','radar','联盟情报'],
 'treasure.enabled':['世界','treasure','万吨巨轮'], 'cityWar.enabled':['世界','cityWar','城战接续'],
 'schedule.pirate':['世界','pirate-sweep','海盗日常扫荡'],
 'heroes.enabled':['英雄','heroes','英雄养成'],
 'antique.enabled':['英雄','antique','藏品养成'],
 'dailies.enabled':['日常与活动','rewards','每日任务与奖励'],
 'loop.tasks':['日常与活动','rewards','主线、支线与成就'],
 'loop.dailies':['日常与活动','daily-actions','日常行动'],
 'schedule.guildOrders':['世界','guild-orders','联盟订单'],
 'schedule.radarAuto':['世界','radar','联盟情报派遣（沿用原规则）'],
 'schedule.radarRepair':['世界','radar','情报舰队维修'],
 'schedule.equipmentCollect':['英雄','equipment-legacy','装备制造领取（沿用原规则）'],
 'schedule.equipmentCraft':['英雄','equipment-legacy','装备制造续产（沿用原规则）'],
 'schedule.museumCollect':['基地','museum','博物馆领奖（沿用原规则）'],
 'schedule.museumExplore':['基地','museum','博物馆探险（沿用原规则）'],
 'schedule.petCollect':['基地','pet','海兽成熟领取（沿用原规则）'],
 'schedule.petBreed':['基地','pet','海兽培育（沿用原规则）'],
 'schedule.leagueFight':['世界','daily-challenges','积分赛挑战'],
 'schedule.dualCombine':['基地','building','工坊'],
};
for(const control of controls){const module=idleModules[control.key];if(module)Object.assign(control,{idleGroup:module[0],configTarget:module[1],idleLabel:module[2]});}
export const idleAutomationControls=controls.filter(c=>c.idleGroup);
export const idleControlFields=idleAutomationControls.flatMap(c=>c.fields);
export const automationControls = controls;
export const automationControlFields = controls.flatMap(c=>c.fields);
const get = (settings,path) => path.split('.').reduce((obj,key)=>obj?.[key],settings);
export function automationControlView(settings) {
 return controls.map(c=>({ ...c, enabled:c.fields.every(path=>get(settings,path)===true), blockedBy:(c.gates??[]).filter(path=>get(settings,path)!==true).map(path=>controls.find(x=>x.key===path)?.label??path) }));
}
export function setAutomationControl(settings,key,enabled) {
 const control=controls.find(c=>c.key===key);
 if(!control || typeof enabled!=='boolean') throw new Error('无效的挂机控制项');
 const next=structuredClone(settings);
 for(const path of control.fields){const [group,field]=path.split('.');next[group][field]=enabled;}
 return next;
}
