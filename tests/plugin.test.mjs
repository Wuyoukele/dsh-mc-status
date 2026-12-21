// 插件接线测试：用桩 ctx 加载编译后的插件，确认工具注册成功，
// 并直接调用 execute() 对 mock 服务器做一次真实查询。
// 注意：这验证的是「插件加载 + 工具注册 + execute 逻辑」；
// 模型真正调用工具的端到端需要 DEEPSEEK_API_KEY，本机不测。
// 运行：npm run build && npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { name, inject, apply } from '../dist/index.js';
import { startMockServer } from './mock-mc-server.mjs';

function makeStubCtx() {
  const registered = new Map();
  return {
    registered,
    tools: {
      register(tool) {
        registered.set(tool.name, tool);
        return () => registered.delete(tool.name);
      },
      get(toolName) {
        return registered.get(toolName);
      },
    },
  };
}

test('plugin metadata', () => {
  assert.equal(name, 'wuyoukele-mc-status');
  assert.deepEqual(inject, ['tools']);
});

test('apply() registers mc_server_status', () => {
  const ctx = makeStubCtx();
  apply(ctx);
  const tool = ctx.registered.get('mc_server_status');
  assert.ok(tool, 'tool should be registered');
  assert.equal(tool.name, 'mc_server_status');
  assert.match(tool.description, /Minecraft/);
  // defineTool 把 parameters 规范化成 JSON Schema：字段在 properties 下
  assert.ok(tool.parameters.properties.host, 'host parameter should exist');
  assert.ok(tool.parameters.properties.port, 'port parameter should exist');
  assert.equal(tool.parameters.properties.host.type, 'string');
  assert.ok(tool.output, 'output schema should exist');
  assert.equal(Object.keys(tool.output.schema.properties).length, 13);
});

test('apply() registers mc_bedrock_status', () => {
  const ctx = makeStubCtx();
  apply(ctx);
  const tool = ctx.registered.get('mc_bedrock_status');
  assert.ok(tool, 'tool should be registered');
  assert.match(tool.description, /Bedrock/);
  assert.ok(tool.parameters.properties.host, 'host parameter should exist');
  assert.equal(Object.keys(tool.output.schema.properties).length, 12);
});

test('apply() registers mc_status_card and execute() renders an SVG card', async () => {
  const mock = await startMockServer();
  try {
    const ctx = makeStubCtx();
    apply(ctx);
    const tool = ctx.registered.get('mc_status_card');
    assert.ok(tool, 'tool should be registered');
    assert.equal(Object.keys(tool.output.schema.properties).length, 12);
    const result = await tool.execute({ host: '127.0.0.1', port: mock.address().port, title: '测试服' });
    assert.equal(result.online, true);
    assert.equal(result.edition, 'java');
    assert.match(result.svg, /^<svg /);
    assert.match(result.svg, /测试服/);
    assert.match(result.markdown, /玩家：2\/20/);
    assert.equal(result.error, '');
  } finally {
    mock.close();
  }
});

test('execute() queries a mock server and returns the strict shape', async () => {
  const mock = await startMockServer();
  try {
    const ctx = makeStubCtx();
    apply(ctx);
    const tool = ctx.registered.get('mc_server_status');
    const result = await tool.execute({ host: '127.0.0.1', port: mock.address().port });
    assert.equal(result.online, true);
    assert.equal(result.version, '1.20.1');
    assert.equal(result.playersOnline, 2);
    assert.equal(result.playersMax, 20);
    assert.deepEqual(result.playersSample, ['Steve', 'Alex']);
    assert.equal(result.motd, '欢迎来到 测试服务器');
    assert.equal(result.error, '');
    // 严格形态：每个字段都存在且类型正确（无 undefined）
    for (const [key, value] of Object.entries(result)) {
      assert.notEqual(value, undefined, `${key} must not be undefined`);
    }
  } finally {
    mock.close();
  }
});

test('execute() offline server returns online:false with error', async () => {
  const ctx = makeStubCtx();
  apply(ctx);
  const tool = ctx.registered.get('mc_server_status');
  const result = await tool.execute({ host: '127.0.0.1', port: 59999 });
  assert.equal(result.online, false);
  assert.match(result.error, /connection_refused/);
  assert.equal(result.version, '');
  assert.equal(result.playersOnline, 0);
  assert.deepEqual(result.playersSample, []);
});
