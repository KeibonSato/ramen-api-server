'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { isValidAppUserId, isEntitlementActive, createEntitlementChecker } = require('../entitlement');

const NOW = Date.parse('2026-12-04T00:00:00Z');
const ID = '$RCAnonymousID:0123456789abcdef0123456789abcdef';

function body(ent) {
  return { subscriber: { entitlements: ent } };
}
function okFetch(json, calls) {
  return async (url, opts) => {
    calls.push({ url, opts });
    return { status: 200, json: async () => json };
  };
}

test('isValidAppUserId: 形式の確認（パスに入れてよい文字だけ）', () => {
  assert.strictEqual(isValidAppUserId(ID), true);
  assert.strictEqual(isValidAppUserId('short'), false);
  assert.strictEqual(isValidAppUserId('a/b/c/d/e/f/g'), false);
  assert.strictEqual(isValidAppUserId('x'.repeat(101)), false);
  assert.strictEqual(isValidAppUserId(undefined), false);
});

test('isEntitlementActive: 期限・期限なし・猶予期間・権利なし', () => {
  const future = '2026-12-10T00:00:00Z';
  const past = '2026-12-01T00:00:00Z';
  assert.strictEqual(isEntitlementActive(body({ premium: { expires_date: future } }), 'premium', NOW), true);
  assert.strictEqual(isEntitlementActive(body({ premium: { expires_date: null } }), 'premium', NOW), true);
  assert.strictEqual(isEntitlementActive(body({ premium: { expires_date: past } }), 'premium', NOW), false);
  assert.strictEqual(
    isEntitlementActive(body({ premium: { expires_date: past, grace_period_expires_date: future } }), 'premium', NOW), true);
  assert.strictEqual(isEntitlementActive(body({}), 'premium', NOW), false);
  assert.strictEqual(isEntitlementActive({}, 'premium', NOW), false);
});

test('秘密鍵がなければ、問い合わせずに無料扱い', async () => {
  const calls = [];
  const c = createEntitlementChecker({ secretKey: '', fetchFn: okFetch(body({}), calls), now: () => NOW });
  assert.strictEqual(c.enabled, false);
  assert.strictEqual(await c.isPremium(ID, '1.1.1.1'), false);
  assert.strictEqual(calls.length, 0);
});

test('プレミアム会員を判定し、秘密鍵を付けて問い合わせ、結果をキャッシュする', async () => {
  const calls = [];
  const c = createEntitlementChecker({
    secretKey: 'sk_test', now: () => NOW,
    fetchFn: okFetch(body({ premium: { expires_date: '2026-12-10T00:00:00Z' } }), calls),
  });
  assert.strictEqual(await c.isPremium(ID, '1.1.1.1'), true);
  assert.strictEqual(await c.isPremium(ID, '1.1.1.1'), true);
  assert.strictEqual(calls.length, 1);
  assert.ok(calls[0].url.endsWith(`/subscribers/${encodeURIComponent(ID)}`));
  assert.strictEqual(calls[0].opts.headers.Authorization, 'Bearer sk_test');
});

test('形式が不正なIDは問い合わせない', async () => {
  const calls = [];
  const c = createEntitlementChecker({ secretKey: 'k', now: () => NOW, fetchFn: okFetch(body({}), calls) });
  assert.strictEqual(await c.isPremium('../../x', '1.1.1.1'), false);
  assert.strictEqual(await c.isPremium('', '1.1.1.1'), false);
  assert.strictEqual(calls.length, 0);
});

test('通信失敗: 初めてなら無料扱い、直前に有料なら有料のまま', async () => {
  let t = NOW;
  let fail = false;
  const c = createEntitlementChecker({
    secretKey: 'k', now: () => t, ttlMs: 1000, errorTtlMs: 100, onError: () => {},
    fetchFn: async () => {
      if (fail) throw new Error('down');
      return { status: 200, json: async () => body({ premium: { expires_date: null } }) };
    },
  });
  const other = '$RCAnonymousID:ffffffffffffffffffffffffffffffff';
  fail = true;
  assert.strictEqual(await c.isPremium(other, '1.1.1.1'), false); // 初めて・失敗 → 無料
  fail = false;
  t += 200; // エラーの待ち時間が過ぎた
  assert.strictEqual(await c.isPremium(ID, '1.1.1.1'), true);
  fail = true;
  t += 2000; // キャッシュ切れ → 失敗しても有料のまま
  assert.strictEqual(await c.isPremium(ID, '1.1.1.1'), true);
});

test('RevenueCatが200・201以外を返したときは失敗扱い（無料）', async () => {
  const c = createEntitlementChecker({
    secretKey: 'k', now: () => NOW, onError: () => {},
    fetchFn: async () => ({ status: 401, json: async () => ({}) }),
  });
  assert.strictEqual(await c.isPremium(ID, '1.1.1.1'), false);
  assert.strictEqual(c.stats.error, 1);
});

test('IPごとの問い合わせ回数の制限（超えたら問い合わせず無料扱い）', async () => {
  const calls = [];
  const c = createEntitlementChecker({
    secretKey: 'k', now: () => NOW, lookupsPerIpPerMin: 2, fetchFn: okFetch(body({}), calls),
  });
  for (let i = 0; i < 4; i++) {
    await c.isPremium(`$RCAnonymousID:${String(i).repeat(32)}`, '9.9.9.9');
  }
  assert.strictEqual(calls.length, 2);
  assert.strictEqual(c.stats.rateLimited, 2);
});

test('同じIDの同時の問い合わせは1回にまとめる', async () => {
  const calls = [];
  const c = createEntitlementChecker({
    secretKey: 'k', now: () => NOW,
    fetchFn: okFetch(body({ premium: { expires_date: null } }), calls),
  });
  const [a, b] = await Promise.all([c.isPremium(ID, '1.1.1.1'), c.isPremium(ID, '2.2.2.2')]);
  assert.strictEqual(a && b, true);
  assert.strictEqual(calls.length, 1);
});
