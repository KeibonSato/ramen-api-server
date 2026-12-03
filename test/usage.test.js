'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { dayKey, monthKey, createDailyUsage, createMonthlyUsage } = require('../usage');

function tmpFile(name) {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'usage-')), name);
}
const jst = (s) => Date.parse(`${s}+09:00`);

test('dayKey: 日本時間の暦で日付を返す（UTCでは前日でも、日本時間の0時を過ぎれば翌日）', () => {
  assert.strictEqual(dayKey(jst('2026-12-04T00:30:00'), 'Asia/Tokyo'), '2026-12-04');
  assert.strictEqual(dayKey(jst('2026-12-03T23:59:00'), 'Asia/Tokyo'), '2026-12-03');
});

test('日次: 上限に達したら加算せず false を返す', () => {
  const now = jst('2026-12-04T10:00:00');
  const u = createDailyUsage({ file: tmpFile('d.json'), now: () => now });
  for (let i = 0; i < 3; i++) assert.strictEqual(u.tryConsume('nearby', 3), true);
  assert.strictEqual(u.tryConsume('nearby', 3), false);
  assert.strictEqual(u.count('nearby'), 3);
});

test('日次: 再起動（作り直し）しても回数が残る', () => {
  const file = tmpFile('d.json');
  const now = jst('2026-12-04T10:00:00');
  const a = createDailyUsage({ file, now: () => now });
  a.tryConsume('nearby', 40);
  a.tryConsume('nearby', 40);
  const b = createDailyUsage({ file, now: () => now });
  assert.strictEqual(b.count('nearby'), 2);
  assert.deepStrictEqual(b.snapshot(), { date: '2026-12-04', counts: { nearby: 2 } });
});

test('日次: 日本時間の0時を過ぎたら0から数え直す', () => {
  const file = tmpFile('d.json');
  let now = jst('2026-12-04T23:59:00');
  const u = createDailyUsage({ file, now: () => now });
  u.tryConsume('nearby', 40);
  assert.strictEqual(u.count('nearby'), 1);
  now = jst('2026-12-05T00:01:00');
  assert.strictEqual(u.count('nearby'), 0);
  // 古い日のファイルを読み込んだ場合も、翌日には0から
  const v = createDailyUsage({ file, now: () => now });
  assert.strictEqual(v.count('nearby'), 0);
});

test('日次: 壊れたファイルでも0から数え始める', () => {
  const file = tmpFile('d.json');
  fs.writeFileSync(file, '{broken');
  const u = createDailyUsage({ file, now: () => jst('2026-12-04T10:00:00') });
  assert.strictEqual(u.count('nearby'), 0);
});

test('月間: 保存形式（month）が従来のまま読める', () => {
  const file = tmpFile('m.json');
  fs.writeFileSync(file, JSON.stringify({ month: '2026-12', counts: { nearby: 116 } }));
  const now = Date.parse('2026-12-04T10:00:00+09:00');
  const u = createMonthlyUsage({ file, tz: 'America/Los_Angeles', now: () => now });
  assert.strictEqual(monthKey(now, 'America/Los_Angeles'), '2026-12');
  assert.strictEqual(u.count('nearby'), 116);
  assert.deepStrictEqual(u.snapshot(), { month: '2026-12', counts: { nearby: 116 } });
});

test('月間: 上限（1000）に達したら false', () => {
  const file = tmpFile('m.json');
  fs.writeFileSync(file, JSON.stringify({ month: '2026-12', counts: { nearby: 999 } }));
  const now = Date.parse('2026-12-04T10:00:00+09:00');
  const u = createMonthlyUsage({ file, tz: 'America/Los_Angeles', now: () => now });
  assert.strictEqual(u.tryConsume('nearby', 1000), true);
  assert.strictEqual(u.tryConsume('nearby', 1000), false);
});
