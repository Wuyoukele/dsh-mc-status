// 协议层测试：VarInt、MOTD 展平、输入校验、以及对 mock 服务器的端到端查询。
// 运行：npm test（或 node --test tests/）
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pingMinecraftServer,
  encodeVarInt,
  decodeVarInt,
  flattenMotd,
  stripColorCodes,
  toToolResult,
} from '../src/mcstatus.ts';
import { startMockServer, startSilentServer, startGarbageServer } from './mock-mc-server.mjs';

test('varint round-trip', () => {
  for (const n of [0, 1, 127, 128, 300, 2097151, 2147483647]) {
    const enc = encodeVarInt(n);
    const { value, bytes } = decodeVarInt(enc, 0);
    assert.equal(value, n);
    assert.equal(bytes, enc.length);
  }
});

test('motd flattening', () => {
  assert.equal(flattenMotd('§a你好§r世界'), '你好世界');
  assert.equal(
    flattenMotd({ text: '', extra: [{ text: '§a欢迎来到' }, { text: ' §b测试服务器' }] }),
    '欢迎来到 测试服务器',
  );
  assert.equal(
    flattenMotd({ text: 'A', extra: [{ text: 'B', extra: [{ text: 'C' }] }] }),
    'ABC',
  );
  assert.equal(flattenMotd('hello'), 'hello');
  assert.equal(flattenMotd(undefined), '');
  assert.equal(stripColorCodes('§1a§2b§rc'), 'abc');
});

test('online mock server: full status', async () => {
  const mock = await startMockServer();
  try {
    const res = await pingMinecraftServer('127.0.0.1', mock.address().port, 5000);
    assert.equal(res.online, true);
    assert.equal(res.version, '1.20.1');
    assert.equal(res.protocol, 763);
    assert.equal(res.playersOnline, 2);
    assert.equal(res.playersMax, 20);
    assert.deepEqual(res.playersSample, ['Steve', 'Alex']);
    assert.equal(res.motd, '欢迎来到 测试服务器');
    assert.equal(res.hasFavicon, true);
    assert.equal(typeof res.latencyMs, 'number');
    assert.ok(res.latencyMs >= 0);
    assert.equal(typeof res.pingMs, 'number');
    assert.ok(res.pingMs >= 0);
  } finally {
    mock.close();
  }
});

test('offline: closed port', async () => {
  const res = await pingMinecraftServer('127.0.0.1', 59999, 3000);
  assert.equal(res.online, false);
  assert.match(res.error ?? '', /connection_refused/);
});

test('timeout: silent server', async () => {
  const silent = await startSilentServer();
  try {
    const t0 = Date.now();
    const res = await pingMinecraftServer('127.0.0.1', silent.address().port, 1000);
    const took = Date.now() - t0;
    assert.equal(res.online, false);
    assert.match(res.error ?? '', /timeout/);
    assert.ok(took >= 900 && took < 2500, `took ${took}ms`);
  } finally {
    silent.close();
  }
});

test('invalid response: garbage JSON', async () => {
  const garbage = await startGarbageServer();
  try {
    const res = await pingMinecraftServer('127.0.0.1', garbage.address().port, 3000);
    assert.equal(res.online, false);
    assert.match(res.error ?? '', /invalid_response/);
  } finally {
    garbage.close();
  }
});

test('input validation throws', async () => {
  for (const [h, p, t] of [
    ['', 25565, 5000],
    ['a b', 25565, 5000],
    ['example.com', 0, 5000],
    ['example.com', 70000, 5000],
    ['example.com', 25565, 500],
  ]) {
    await assert.rejects(() => pingMinecraftServer(h, p, t));
  }
});

test('unresolvable host: dns_error, timeout, or network_error', async () => {
  // 真实环境应为 dns_error；但沙箱 DNS 会把所有域名都解析到黑洞地址，
  // 此时连接要么挂起超时、要么被中间网络直接重置（ECONNRESET）——
  // 三种结果都是诚实的失败，测试接受其一。关键不变量是 online:false。
  const res = await pingMinecraftServer('nonexistent.invalid', 25565, 3000);
  assert.equal(res.online, false);
  assert.match(res.error ?? '', /dns_error|timeout|network_error/);
});

test('toToolResult: strict shape with defaults', async () => {
  const mock = await startMockServer();
  try {
    const res = await pingMinecraftServer('127.0.0.1', mock.address().port, 5000);
    const strict = toToolResult(res);
    assert.equal(strict.online, true);
    assert.equal(strict.version, '1.20.1');
    assert.equal(strict.error, '');
    assert.deepEqual(strict.playersSample, ['Steve', 'Alex']);
  } finally {
    mock.close();
  }
  const offline = toToolResult({ online: false, host: 'x', port: 25565, error: 'timeout: x' });
  assert.equal(offline.version, '');
  assert.equal(offline.protocol, 0);
  assert.equal(offline.playersOnline, 0);
  assert.deepEqual(offline.playersSample, []);
  assert.equal(offline.motd, '');
  assert.equal(offline.hasFavicon, false);
  assert.equal(offline.latencyMs, 0);
  assert.equal(offline.pingMs, 0);
});
