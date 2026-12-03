'use strict';

const fs = require('fs');

/** 指定したタイムゾーンの暦で、月（YYYY-MM）を返す */
function monthKey(nowMs, tz) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(new Date(nowMs));
  const year = parts.find(p => p.type === 'year').value;
  const month = parts.find(p => p.type === 'month').value;
  return `${year}-${month}`;
}

/** 指定したタイムゾーンの暦で、日（YYYY-MM-DD）を返す */
function dayKey(nowMs, tz) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(nowMs));
  const get = type => parts.find(p => p.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/**
 * Googleへ問い合わせた回数を、期間（月・日）ごとに数える。
 * 再起動をまたいで数えるため、増えるたびにファイルへ保存する（Azureは頻繁に再起動する）。
 * keyOf は現在時刻から期間の名前（例: 2026-12・2026-12-04）を返す。名前が変わると0から数え直す。
 * keyField は、ファイルと snapshot() に使う期間の名前の項目名（月: month、日: date）。
 */
function createPeriodUsage({ file, keyOf, keyField, now = Date.now }) {
  const state = { key: '', counts: {} };

  function load() {
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (d && typeof d[keyField] === 'string' && d.counts && typeof d.counts === 'object') {
        state.key = d[keyField];
        state.counts = d.counts;
      }
    } catch (_) {
      // ファイルが無い・壊れている場合は0から数える
    }
  }

  function rollover() {
    const current = keyOf(now());
    if (state.key !== current) {
      state.key = current;
      state.counts = {};
    }
  }

  function persist() {
    try {
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ [keyField]: state.key, counts: state.counts }));
      fs.renameSync(tmp, file);
    } catch (e) {
      console.error('usage persist error:', e.message);
    }
  }

  function count(kind) {
    rollover();
    return state.counts[kind] || 0;
  }

  /** 上限（0なら無制限）に達していなければ1回分を加算してtrueを返す。達していれば加算せずfalse */
  function tryConsume(kind, limit) {
    rollover();
    const used = state.counts[kind] || 0;
    if (limit && used >= limit) return false;
    state.counts[kind] = used + 1;
    persist();
    return true;
  }

  function snapshot() {
    rollover();
    return { [keyField]: state.key, counts: { ...state.counts } };
  }

  load();
  return { count, tryConsume, snapshot };
}

/**
 * 月ごとの回数。Googleの月間無料枠に収めるための歯止めなので、
 * 月の区切りはGoogleの請求と同じ暦（既定: 太平洋時間）にそろえる。
 */
function createMonthlyUsage({ file, tz, now = Date.now }) {
  return createPeriodUsage({ file, keyOf: ms => monthKey(ms, tz), keyField: 'month', now });
}

/** 日ごとの回数。日の区切りは tz の暦（既定: 日本時間） */
function createDailyUsage({ file, tz = 'Asia/Tokyo', now = Date.now }) {
  return createPeriodUsage({ file, keyOf: ms => dayKey(ms, tz), keyField: 'date', now });
}

module.exports = { monthKey, dayKey, createMonthlyUsage, createDailyUsage };
