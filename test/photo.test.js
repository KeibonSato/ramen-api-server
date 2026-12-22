'use strict';

// 写真の再試行と失敗ログのテスト。Googleへの通信（https.get）は偽物に差し替え、実際には呼ばない。

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { EventEmitter } = require('events');

const KEY = 'SECRET-TEST-KEY';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-'));
Object.assign(process.env, {
  DATA_DIR: dir,
  GOOGLE_PLACES_API_KEY: KEY,
  LIMIT_DETAILS_PER_MONTH: '100',
  LIMIT_PHOTO_PER_MONTH: '100',
  LIMIT_DETAILS_PER_IP_MIN: '20', // 詳細の上限のテストで使う
  LIMIT_PHOTO_PER_IP_MIN: '0',
  LIMIT_AUTOCOMPLETE_PER_IP_MIN: '0',
});

// Googleの偽物。calls に呼ばれたURLを残し、google(url) の戻り値を応答にする
let google;
const calls = [];
https.get = (url, callback) => {
  const parsed = new URL(url);
  calls.push(parsed);
  const { status, body } = google(parsed);
  const res = Object.assign(new EventEmitter(), {
    statusCode: status,
    headers: { 'content-type': 'image/jpeg' },
    resume() {},
  });
  setImmediate(() => {
    callback(res);
    res.emit('data', Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)));
    res.emit('end');
  });
  return new EventEmitter();
};

const logs = [];
for (const name of ['log', 'warn', 'error']) console[name] = (...args) => logs.push(args.join(' '));

const { app, usage } = require('../server');

let server;
let base;
test.before(async () => {
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());
test.beforeEach(() => { calls.length = 0; logs.length = 0; });

const IMAGE = Buffer.from('fake-jpeg');
const ref = name => `${name}-`.padEnd(40, 'x');
const kinds = () => calls.map(u => u.pathname.split('/').slice(4).join('/').replace('/json', ''));
const photoRefs = () => calls.filter(u => u.pathname.endsWith('/photo')).map(u => u.searchParams.get('photo_reference'));
const getPhoto = (reference, placeId) =>
  fetch(`${base}/places/photo?photo_reference=${reference}&maxwidth=400${placeId ? `&place_id=${placeId}` : ''}`);
const getDetails = placeId => fetch(`${base}/places/details?place_id=${placeId}`);

/** 詳細は photos を返し、写真は valid に入っている参照だけ成功する偽物 */
function fakeGoogle(photos, valid) {
  return url => {
    if (url.pathname.endsWith('/details/json')) {
      return { status: 200, body: { status: 'OK', result: { photos: photos.map(r => ({ photo_reference: r })) } } };
    }
    return valid.includes(url.searchParams.get('photo_reference'))
      ? { status: 200, body: IMAGE }
      : { status: 400, body: Buffer.from('<html>Bad Request</html>') };
  };
}

/** 古い参照を詳細キャッシュに入れる */
async function seedDetails(placeId, photos) {
  google = fakeGoogle(photos, []);
  await getDetails(placeId);
  calls.length = 0;
}

test('400なら店舗詳細を取り直し、同じ順番の新しい参照で再試行する。古い参照の名前でも保存する', async () => {
  const place = 'place_retry_0001';
  await seedDetails(place, [ref('old1'), ref('old2')]);
  google = fakeGoogle([ref('new1'), ref('new2')], [ref('new1'), ref('new2')]);

  const res = await getPhoto(ref('old2'), place);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(Buffer.from(await res.arrayBuffer()), IMAGE);
  assert.deepStrictEqual(kinds(), ['photo', 'details', 'photo']);
  assert.deepStrictEqual(photoRefs(), [ref('old2'), ref('new2')]);

  // 古い参照も新しい参照も、次はGoogleを呼ばない
  calls.length = 0;
  assert.strictEqual((await getPhoto(ref('old2'), place)).headers.get('x-cache'), 'HIT');
  assert.strictEqual((await getPhoto(ref('new2'), place)).headers.get('x-cache'), 'HIT');
  assert.strictEqual(calls.length, 0);

  // 取り直した詳細でキャッシュが更新されている
  const details = await (await getDetails(place)).json();
  assert.strictEqual(details.result.photos[0].photo_reference, ref('new1'));

  // 詳細の上書き後でも、残りの古い参照の順番が分かる
  google = fakeGoogle([ref('new1'), ref('new2'), ref('new3')], [ref('new1'), ref('new2')]);
  calls.length = 0;
  assert.strictEqual((await getPhoto(ref('old1'), place)).status, 200);
  assert.deepStrictEqual(photoRefs(), [ref('old1'), ref('new1')]);
});

test('順番が分からない参照は、1枚目で再試行する', async () => {
  google = fakeGoogle([ref('first'), ref('second')], [ref('first')]);
  assert.strictEqual((await getPhoto(ref('unknown'), 'place_first_0001')).status, 200);
  assert.deepStrictEqual(photoRefs(), [ref('unknown'), ref('first')]);
});

test('再試行は1回だけ。再試行も400なら400を返す', async () => {
  google = fakeGoogle([ref('stillbad')], []);
  const res = await getPhoto(ref('bad'), 'place_once_00001');
  assert.strictEqual(res.status, 400);
  assert.deepStrictEqual(kinds(), ['photo', 'details', 'photo']);
  assert.ok(logs.some(l => l.includes('op=photo http=400')));
  assert.ok(logs.some(l => l.includes('op=photo_retry http=400')));
});

test('place_id がなければ、今までどおり400をそのまま返す', async () => {
  google = fakeGoogle([ref('new')], [ref('new')]);
  const res = await getPhoto(ref('noplace'));
  assert.strictEqual(res.status, 400);
  assert.strictEqual(await res.text(), '<html>Bad Request</html>');
  assert.deepStrictEqual(kinds(), ['photo']);
});

test('place_id の形式が不正なら400。Googleは呼ばない', async () => {
  const res = await getPhoto(ref('invalid'), 'short');
  assert.strictEqual(res.status, 400);
  assert.deepStrictEqual(await res.json(), { error: 'place_id is invalid' });
  assert.strictEqual(calls.length, 0);
});

test('長い photo_reference でも、写真がキャッシュに残る', async () => {
  const long = 'L'.repeat(600);
  google = fakeGoogle([], [long]);
  assert.strictEqual((await getPhoto(long)).headers.get('x-cache'), 'MISS');
  assert.strictEqual((await getPhoto(long)).headers.get('x-cache'), 'HIT');
});

test('失敗ログに、APIキー・URL・入力文字列を出さない', async () => {
  google = url => ({
    status: 404,
    body: { status: 'INVALID_REQUEST', error_message: `bad request: ${url.href} input=${url.searchParams.get('input')} ${KEY}` },
  });
  await fetch(`${base}/places/autocomplete?input=${encodeURIComponent('秘密の店名')}`);
  const line = logs.find(l => l.startsWith('[google-error]'));
  assert.match(line, /op=autocomplete http=404 status=INVALID_REQUEST error_message=bad request/);
  for (const hidden of [KEY, 'https://', '秘密の店名', encodeURIComponent('秘密の店名')]) {
    assert.ok(!logs.join('\n').includes(hidden), hidden);
  }
});

test('成功と ZERO_RESULTS は、失敗として記録しない', async () => {
  google = () => ({ status: 200, body: { status: 'ZERO_RESULTS', predictions: [] } });
  await fetch(`${base}/places/autocomplete?input=nothing`);
  assert.ok(!logs.some(l => l.startsWith('[google-error]')));
});

test('再試行の店舗詳細が上限に当たれば、429', async () => {
  const headers = { 'x-forwarded-for': '10.0.0.1' };
  google = fakeGoogle([ref('new')], [ref('new')]);
  // このIPの詳細の上限（1分20回）を使い切る
  for (let i = 0; i < 20; i++) await fetch(`${base}/places/details?place_id=place_fill_${1000 + i}`, { headers });
  calls.length = 0;
  const res = await fetch(`${base}/places/photo?photo_reference=${ref('limit-details')}&place_id=place_limit_0001`, { headers });
  assert.strictEqual(res.status, 429);
  assert.deepStrictEqual(await res.json(), { error: 'rate_limited', reason: 'ip_limit' });
  assert.deepStrictEqual(kinds(), ['photo']);
});

// 写真の回数を上限まで進めるため、最後に実行する
test('再試行の写真が月間の上限に当たれば、429（再試行の分も数える）', async () => {
  const before = { photo: usage.count('photo'), details: usage.count('details') };
  google = fakeGoogle([ref('counted')], [ref('counted')]);
  assert.strictEqual((await getPhoto(ref('count-me'), 'place_count_0001')).status, 200);
  assert.strictEqual(usage.count('photo'), before.photo + 2);
  assert.strictEqual(usage.count('details'), before.details + 1);

  // 詳細を取り直している間に、写真の回数が上限に届いた場合
  const fake = fakeGoogle([ref('new')], [ref('new')]);
  google = url => {
    if (url.pathname.endsWith('/details/json')) {
      while (usage.count('photo') < 100) usage.tryConsume('photo', 0);
    }
    return fake(url);
  };
  calls.length = 0;
  const res = await getPhoto(ref('limit-photo'), 'place_limit_0002');
  assert.strictEqual(res.status, 429);
  assert.deepStrictEqual(await res.json(), { error: 'rate_limited', reason: 'monthly_limit' });
  assert.deepStrictEqual(kinds(), ['photo', 'details']);
});
