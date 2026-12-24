// 心跳超时后重新登录并继续；重连失败才断开。不连接真实游戏。
import assert from 'node:assert/strict';
import { GameClient } from '../src/client.mjs';

function fakeSocket() {
  return { readyState: 1, close() { this.readyState = 3; }, send() {} };
}

const client = new GameClient({ protocol: {}, login: { token: 'fixture' } });
let connects = 0;
client.connect = async function (login) {
  connects++;
  assert.equal(login.token, 'fixture');
  this.socket = fakeSocket();
  this.stopping = false;
  return { result: 0, playerInfo: { nickname: '测试' } };
};
client.send = () => 1;
client.socket = fakeSocket();
const closes = [];
client.on('close', () => closes.push('close'));
const recovered = [];
client.on('reconnect', event => recovered.push(event.attempt));

client.lastPingTimestamp = Date.now() - 2000;
client.tick();
assert.equal(client.recovering, true);
const pending = client.request('OnWaterRequest', {}, 'OnWaterResponse', 200).then(
  () => 'sent',
  error => error.message,
);
await client.recovery;
const outcome = await pending;
assert.notEqual(outcome, 'not connected', 'a request started during reconnect must not fail as disconnected');
assert.equal(connects, 1);
assert.deepEqual(recovered, [1]);
assert.equal(closes.length, 0, 'a successful reconnect must not look like a dropped connection');
assert.equal(client.connected, true);
assert.equal(client.recovering, false);

const failed = new GameClient({ protocol: {}, login: { token: 'fixture' } });
failed.connect = async () => { throw new Error('socket error during login'); };
failed.socket = fakeSocket();
const failedCloses = [];
failed.on('close', event => failedCloses.push(event.reason));
failed.lastPingTimestamp = Date.now() - 2000;
failed.tick();
await failed.recovery;
assert.equal(failedCloses.length, 1);
assert.match(failedCloses[0], /重新连接失败/);
assert.equal(failed.connected, false);

console.log('ping recover ok: heartbeat timeout reconnects, and a failed reconnect still closes');
