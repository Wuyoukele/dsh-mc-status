// 状态卡片测试：SVG 渲染、XML 转义、宽度截断、Markdown 摘要。
import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeXml, truncateByWidth, renderStatusCard, renderStatusMarkdown } from '../dist/card.js';

const base = {
  edition: 'java', online: true, host: 'mc.example.com', port: 25565,
  version: '1.20.1', motd: '欢迎来到测试服务器', playersOnline: 2, playersMax: 20, latencyMs: 42,
};

test('escapeXml escapes all five entities', () => {
  assert.equal(escapeXml(`<a href="x">&'</a>`), '&lt;a href=&quot;x&quot;&gt;&amp;&apos;&lt;/a&gt;');
});

test('truncateByWidth counts CJK as double width', () => {
  assert.equal(truncateByWidth('abcdef', 4), 'abcd…');
  assert.equal(truncateByWidth('欢迎来到', 4), '欢迎…');
  assert.equal(truncateByWidth('短', 10), '短');
});

test('online card shows title, address, players and green accent', () => {
  const svg = renderStatusCard(base);
  assert.match(svg, /^<svg /);
  assert.match(svg, /mc\.example\.com/);
  assert.match(svg, /玩家 2 \/ 20/);
  assert.match(svg, /#3fb950/);
  assert.match(svg, /在线/);
});

test('offline card shows red accent and error, no player bar fill', () => {
  const svg = renderStatusCard({ ...base, online: false, error: 'timeout', playersOnline: 0, playersMax: 0 });
  assert.match(svg, /#f85149/);
  assert.match(svg, /离线/);
  assert.match(svg, /timeout/);
});

test('hostile MOTD cannot inject markup into the SVG', () => {
  const svg = renderStatusCard({ ...base, motd: '<script>alert(1)</script>', title: '"><img src=x>' });
  assert.ok(!svg.includes('<script>'));
  assert.ok(!svg.includes('<img'));
  assert.match(svg, /&lt;script&gt;/);
});

test('player bar clamps when online exceeds max', () => {
  const svg = renderStatusCard({ ...base, playersOnline: 99, playersMax: 20 });
  assert.match(svg, /width="560" height="10" rx="5" fill="#3fb950"/);
});

test('markdown summary for online and offline', () => {
  assert.match(renderStatusMarkdown(base), /🟢/);
  assert.match(renderStatusMarkdown(base), /玩家：2\/20/);
  assert.match(renderStatusMarkdown({ ...base, online: false, error: 'timeout' }), /🔴.*离线（timeout）/s);
});
