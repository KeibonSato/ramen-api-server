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

/**
 * Googleへ問い合わせた回数を月ごとに数える。
 * 再起動をまたいで数えるため、増えるたびにファイルへ保存する（Azureは頻繁に再起動する）。
 * Googleの月間無料枠に収めるための歯止めなので、月の区切りはGoogleの請求と同じ暦（既定: 太平洋時間）にそろえる。
 */
function createMonthlyUsage({ file, tz, now = Date.now }) {
  const state = { month: '', counts: {} };

  function load() {
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (d && typeof d.month === 'string' && d.counts && typeof d.counts === 'object') {
        state.month = d.month;
        state.counts = d.counts;
      }
    } catch (_) {
      // ファイルが無い・壊れている場合は0から数える
    }
  }

  function rollover() {
    const current = monthKey(now(), tz);
    if (state.month !== current) {
      state.month = current;
      state.counts = {};
    }
  }

  function persist() {
    try {
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state));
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
    return { month: state.month, counts: { ...state.counts } };
  }

  load();
  return { count, tryConsume, snapshot };
}

module.exports = { monthKey, createMonthlyUsage };
