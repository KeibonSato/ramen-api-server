'use strict';

// 上限の判定（allowUpstream）のテスト。server.js は、テストから読み込んだときはポートを開かない。
// 保存先とGoogleの鍵は一時のものにし、環境変数は server.js を読み込む前に決める。

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-'));
Object.assign(process.env, {
  DATA_DIR: dir,
  GOOGLE_API_KEY: 'dummy',
  LIMIT_NEARBY_PER_DAY: '3',
  LIMIT_NEARBY_PER_MONTH: '10',
  LIMIT_NEARBY_PER_IP_MIN: '0', // この試験ではIPごとの制限を使わない
  PREMIUM_NEARBY_PER_USER_MONTH: '5',
  PREMIUM_NEARBY_CEILING_PER_MONTH: '15',
});
const { allowUpstream, usage, premiumUserUsage } = require('../server');

const U1 = '$RCAnonymousID:11111111111111111111111111111111';
const U2 = '$RCAnonymousID:22222222222222222222222222222222';

test('無料ユーザー: 1日の上限（3回）で止まる', () => {
  for (let i = 0; i < 3; i++) assert.strictEqual(allowUpstream('nearby', 'ip').ok, true);
  assert.deepStrictEqual(allowUpstream('nearby', 'ip'), { ok: false, reason: 'daily_limit' });
});

test('プレミアム会員: 1日の上限は適用されない。1人あたりの月間上限（5回）で止まる', () => {
  // ここまでの無料の3回で、全体は3回。プレミアムは1日の上限なしで続けて使える
  for (let i = 0; i < 5; i++) assert.strictEqual(allowUpstream('nearby', 'ip', U1).ok, true);
  assert.strictEqual(premiumUserUsage.count(U1), 5);
  assert.deepStrictEqual(allowUpstream('nearby', 'ip', U1), { ok: false, reason: 'monthly_limit' });
});

test('無料ユーザーの月間上限（10回）に全体の回数が届くと、無料は止まるが、プレミアムは天井（15回）まで使える', () => {
  assert.strictEqual(usage.count('nearby'), 8); // 無料3 + プレミアム5
  assert.strictEqual(allowUpstream('nearby', 'ip', U2).ok, true); // 9
  assert.strictEqual(allowUpstream('nearby', 'ip', U2).ok, true); // 10
  assert.deepStrictEqual(allowUpstream('nearby', 'ip'), { ok: false, reason: 'monthly_limit' }); // 無料は止まる
  assert.strictEqual(allowUpstream('nearby', 'ip', U2).ok, true); // 11（プレミアムは続けられる）
});

test('プレミアムの全体の天井（15回）で、プレミアムも止まる', () => {
  // 1人あたりの上限（5回）に先に届かないよう、ユーザーを替えながら全体を15回まで進める
  for (let i = 0; usage.count('nearby') < 15; i++) {
    const u = `$RCAnonymousID:${String(i % 10).repeat(31)}a`;
    assert.strictEqual(allowUpstream('nearby', 'ip', u).ok, true);
  }
  assert.strictEqual(usage.count('nearby'), 15);
  // 1人あたりの上限に余裕のある新しいユーザーでも、全体の天井で止まる
  const fresh = '$RCAnonymousID:ffffffffffffffffffffffffffffffff';
  assert.deepStrictEqual(allowUpstream('nearby', 'ip', fresh), { ok: false, reason: 'monthly_limit' });
});

test('プレミアムの扱いは周辺検索だけ（詳細は、IDがあっても無料と同じ判定）', () => {
  // 詳細の日次上限（既定2000）は十分大きく、ここでは通ることだけ確認する
  assert.strictEqual(allowUpstream('details', 'ip', U1).ok, true);
});
