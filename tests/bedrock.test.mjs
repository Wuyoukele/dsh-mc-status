// Bedrock RakNet ping 测试：本地 UDP mock 服务器 + 纯函数用例，零外部依赖。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import {
  RAKNET_MAGIC,
  buildUnconnectedPing,
  parseUnconnectedPong,
  pingBedrockServer,
  toBedrockToolResult,
} from '../dist/bedrock.js';

function buildPong(serverIdString) {
  const str = Buffer.from(serverIdString, 'utf8');
  const buf = Buffer.alloc(1 + 8 + 8 + 16 + 2 + str.length);
  buf[0] = 0x1c;
  buf.writeBigInt64BE(123456789n, 1);
  buf.writeBigInt64BE(987654321n, 9);
  RAKNET_MAGIC.copy(buf, 17);
  buf.writeUInt16BE(str.length, 33);
  str.copy(buf, 35);
  return buf;
}

const SAMPLE =
  'MCPE;§aMy §lBedrock§r Server;685;1.21.44;7;40;123456789;My World;Survival;1;19132;19133;';

test('buildUnconnectedPing: 33 字节、id 0x01、magic 位置正确', () => {
  const ping = buildUnconnectedPing(1700000000000, 42n);
  assert.equal(ping.length, 33);
  assert.equal(ping[0], 0x01);
  assert.equal(ping.readBigInt64BE(1), 1700000000000n);
  assert.ok(ping.subarray(9, 25).equals(RAKNET_MAGIC));
  assert.equal(ping.readBigInt64BE(25), 42n);
});

test('parseUnconnectedPong: 正常解析全部字段并去掉颜色码', () => {
  const parsed = parseUnconnectedPong(buildPong(SAMPLE));
  assert.equal(parsed.motd, 'My Bedrock Server');
  assert.equal(parsed.protocol, 685);
  assert.equal(parsed.version, '1.21.44');
  assert.equal(parsed.playersOnline, 7);
  assert.equal(parsed.playersMax, 40);
  assert.equal(parsed.levelName, 'My World');
  assert.equal(parsed.gamemode, 'Survival');
});

test('parseUnconnectedPong: 坏包抛错（短包/错 id/错 magic/非 MCPE）', () => {
  assert.throws(() => parseUnconnectedPong(Buffer.alloc(10)), /too short/);
  const wrongId = buildPong(SAMPLE);
  wrongId[0] = 0x01;
  assert.throws(() => parseUnconnectedPong(wrongId), /unexpected pong id/);
  const wrongMagic = buildPong(SAMPLE);
  wrongMagic[20] ^= 0xff;
  assert.throws(() => parseUnconnectedPong(wrongMagic), /magic mismatch/);
  assert.throws(() => parseUnconnectedPong(buildPong('HELLO;world')), /not a Bedrock/);
});

test('pingBedrockServer: 本地 UDP mock 往返成功', async (t) => {
  const server = dgram.createSocket('udp4');
  server.on('message', (msg, rinfo) => {
    assert.equal(msg[0], 0x01);
    server.send(buildPong(SAMPLE), rinfo.port, rinfo.address);
  });
  await new Promise((resolve) => server.bind(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const status = await pingBedrockServer('127.0.0.1', port, 3000);
    if (!status.online && /EPERM/.test(status.error)) {
      t.skip('sandbox blocks UDP send (EPERM); packet codec covered by unit tests above');
      return;
    }
    assert.equal(status.online, true);
    assert.equal(status.version, '1.21.44');
    assert.equal(status.playersOnline, 7);
    assert.equal(status.playersMax, 40);
    assert.ok(status.latencyMs >= 0);
    assert.equal(status.error, undefined);
  } finally {
    server.close();
  }
});

test('pingBedrockServer: 无响应超时报 timeout（含 NetherNet 提示）', async (t) => {
  const server = dgram.createSocket('udp4'); // 收包但不回
  await new Promise((resolve) => server.bind(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const status = await pingBedrockServer('127.0.0.1', port, 1000);
    if (/EPERM/.test(status.error)) {
      t.skip('sandbox blocks UDP send (EPERM); timeout path untestable here');
      return;
    }
    assert.equal(status.online, false);
    assert.match(status.error, /^timeout:/);
    assert.match(status.error, /NetherNet/);
  } finally {
    server.close();
  }
});

test('pingBedrockServer: 非法输入直接抛错', async () => {
  await assert.rejects(() => pingBedrockServer('', 19132, 5000), /invalid host/);
  await assert.rejects(() => pingBedrockServer('a b', 19132, 5000), /invalid host/);
  await assert.rejects(() => pingBedrockServer('example.com', 0, 5000), /invalid port/);
  await assert.rejects(() => pingBedrockServer('example.com', 19132, 10), /invalid timeout/);
});

test('toBedrockToolResult: 离线时全部字段有默认值', () => {
  const result = toBedrockToolResult({ online: false, host: 'x', port: 19132, error: 'timeout' });
  assert.deepEqual(result, {
    online: false,
    host: 'x',
    port: 19132,
    latencyMs: 0,
    motd: '',
    protocol: 0,
    version: '',
    playersOnline: 0,
    playersMax: 0,
    levelName: '',
    gamemode: '',
    error: 'timeout',
  });
});
