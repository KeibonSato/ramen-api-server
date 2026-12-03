'use strict';

/**
 * RevenueCat で、アプリのユーザーがプレミアム会員（サブスク有効）かを確かめる。
 *
 * - アプリが付けるユーザーID（RevenueCatのApp User ID）を使い、RevenueCatのREST API v1
 *   `GET /v1/subscribers/{app_user_id}` で権利（entitlement）の期限を見る。
 * - 毎回の検索で問い合わせないよう、結果を数分キャッシュする（キャッシュが効いている検索では問い合わせない）。
 * - 確認できないとき（秘密鍵なし・通信失敗・IDの形式が不正・問い合わせが多すぎる）は、無料ユーザー扱いにする。
 *   ただし、直前に有料と分かっている人は、通信失敗のときも有料のままにする（RevenueCatの一時的な障害で外れないように）。
 * - v1の GET は、存在しないIDだと顧客を新しく作る。作りすぎを避けるため、IDの形式を確かめ、IPごとの問い合わせ回数も制限する。
 */

// RevenueCatの匿名ID（$RCAnonymousID:英数字）や、アプリが決めたID。パスに入れるので、記号は限る
const APP_USER_ID_PATTERN = /^[A-Za-z0-9$:_-]{8,100}$/;

function isValidAppUserId(id) {
  return typeof id === 'string' && APP_USER_ID_PATTERN.test(id);
}

/** RevenueCatの応答（subscriber）から、指定の権利が今有効かを返す */
function isEntitlementActive(body, entitlementId, nowMs) {
  const ent = body && body.subscriber && body.subscriber.entitlements
    ? body.subscriber.entitlements[entitlementId]
    : null;
  if (!ent) return false;
  // 期限なし（買い切りなど）は有効
  if (ent.expires_date === null || ent.expires_date === undefined) return true;
  const expires = Date.parse(ent.expires_date);
  if (Number.isFinite(expires) && expires > nowMs) return true;
  // 支払いの猶予期間中も有効にする
  const grace = ent.grace_period_expires_date ? Date.parse(ent.grace_period_expires_date) : NaN;
  return Number.isFinite(grace) && grace > nowMs;
}

function createEntitlementChecker({
  secretKey,
  entitlementId = 'premium',
  fetchFn = globalThis.fetch,
  now = Date.now,
  baseUrl = 'https://api.revenuecat.com/v1',
  ttlMs = 5 * 60 * 1000,          // 結果を覚えておく時間
  errorTtlMs = 30 * 1000,         // 通信失敗のとき、次に試し直すまでの時間
  timeoutMs = 3000,
  maxEntries = 5000,
  lookupsPerIpPerMin = 30,
  onError = () => {},
} = {}) {
  const enabled = Boolean(secretKey);
  const cache = new Map();     // id -> { premium, expiresAt }
  const inflight = new Map();  // id -> Promise<boolean>
  const ipWindows = new Map(); // ip -> { start, count }
  const stats = { lookup: 0, hit: 0, error: 0, rateLimited: 0, invalid: 0 };

  function sweep() {
    const t = now();
    for (const [k, v] of cache) {
      if (t > v.expiresAt + ttlMs) cache.delete(k);
    }
    for (const [k, w] of ipWindows) {
      if (t - w.start > 2 * 60 * 1000) ipWindows.delete(k);
    }
    // 上限を超えたら、古いものから消す（Mapは挿入順）
    while (cache.size > maxEntries) cache.delete(cache.keys().next().value);
  }

  function ipAllowed(ip) {
    if (!lookupsPerIpPerMin) return true;
    const t = now();
    let w = ipWindows.get(ip);
    if (!w || t - w.start >= 60 * 1000) {
      w = { start: t, count: 0 };
      ipWindows.set(ip, w);
    }
    if (w.count >= lookupsPerIpPerMin) return false;
    w.count++;
    return true;
  }

  async function lookup(id) {
    stats.lookup++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(`${baseUrl}/subscribers/${encodeURIComponent(id)}`, {
        headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' },
        signal: controller.signal,
      });
      if (res.status !== 200 && res.status !== 201) throw new Error(`RevenueCat status ${res.status}`);
      const body = await res.json();
      return isEntitlementActive(body, entitlementId, now());
    } finally {
      clearTimeout(timer);
    }
  }

  /** プレミアム会員ならtrue。IPは、問い合わせの回数制限に使う */
  async function isPremium(appUserId, ip = 'unknown') {
    if (!enabled) return false;
    if (!isValidAppUserId(appUserId)) {
      stats.invalid++;
      return false;
    }
    const cached = cache.get(appUserId);
    if (cached && now() < cached.expiresAt) {
      stats.hit++;
      return cached.premium;
    }
    const running = inflight.get(appUserId);
    if (running) return running;

    // 覚えている結果が古いとき: 問い合わせを抑えるとき・失敗したときは、古い結果を使う
    const stale = cached ? cached.premium : false;
    if (!ipAllowed(ip)) {
      stats.rateLimited++;
      return stale;
    }

    const promise = (async () => {
      try {
        const premium = await lookup(appUserId);
        cache.set(appUserId, { premium, expiresAt: now() + ttlMs });
        sweep();
        return premium;
      } catch (e) {
        stats.error++;
        onError(e);
        cache.set(appUserId, { premium: stale, expiresAt: now() + errorTtlMs });
        return stale;
      } finally {
        inflight.delete(appUserId);
      }
    })();
    inflight.set(appUserId, promise);
    return promise;
  }

  return { enabled, isPremium, stats };
}

module.exports = { isValidAppUserId, isEntitlementActive, createEntitlementChecker };
