const test = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

let base;
let server;
let limited;
let limitedBase;

const listen = (srv) => new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${srv.address().port}`)));
const post = (url, body, headers = { 'Content-Type': 'application/json' }) => fetch(url, { method: 'POST', headers, body });

test.before(async () => {
  const { createApp } = await import(pathToFileURL(path.join(__dirname, '..', 'server.mjs')).href);
  server = createApp({ askLimit: 1000 });
  base = await listen(server);
  limited = createApp({ askLimit: 3 });
  limitedBase = await listen(limited);
});

test.after(() => {
  server.close();
  limited.close();
});

test('serves the dashboard with security headers', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.match(res.headers.get('content-security-policy'), /script-src 'self'(;|$)/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.match(await res.text(), /MedSentinel/);
});

test('serves scripts compressed and revalidates with ETag', async () => {
  const res = await fetch(`${base}/js/engine.js`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-encoding'), 'gzip');
  const etag = res.headers.get('etag');
  assert.ok(etag);
  const again = await fetch(`${base}/js/engine.js`, { headers: { 'If-None-Match': etag } });
  assert.equal(again.status, 304);
});

test('does not serve files outside the public directory', async () => {
  for (const p of ['/..%2fpackage.json', '/%2e%2e/server.mjs', '/..%5cserver.mjs', '/js/../../package.json']) {
    const res = await fetch(`${base}${p}`);
    assert.ok([403, 404].includes(res.status), `${p} -> ${res.status}`);
    assert.doesNotMatch(await res.text(), /medsentinel|createApp/);
  }
});

test('unknown paths, bad encodings and wrong methods are rejected', async () => {
  assert.equal((await fetch(`${base}/nope.js`)).status, 404);
  assert.equal((await fetch(`${base}/%E0%A4%A`)).status, 400);
  assert.equal((await fetch(`${base}/`, { method: 'DELETE' })).status, 405);
  assert.equal((await fetch(`${base}/api/ask`)).status, 405);
});

test('health check responds', async () => {
  const res = await fetch(`${base}/healthz`);
  assert.deepEqual(await res.json(), { ok: true });
});

test('/api/ask validates its input', async () => {
  assert.equal((await post(`${base}/api/ask`, '{}', { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post(`${base}/api/ask`, '{not json')).status, 400);
  assert.equal((await post(`${base}/api/ask`, JSON.stringify({ question: 'hi' }))).status, 400);
  assert.equal((await post(`${base}/api/ask`, JSON.stringify({ question: '  ', snapshot: {} }))).status, 400);
  assert.equal((await post(`${base}/api/ask`, JSON.stringify({ question: 'hi', snapshot: [] }))).status, 400);
  assert.equal((await post(`${base}/api/ask`, JSON.stringify({ question: 'x'.repeat(501), snapshot: {} }))).status, 400);
  assert.equal((await post(`${base}/api/ask`, 'null')).status, 400);
});

test('/api/ask rejects oversized bodies', async () => {
  const res = await post(`${base}/api/ask`, JSON.stringify({ question: 'hi', snapshot: { pad: 'x'.repeat(300 * 1024) } }));
  assert.equal(res.status, 413);
});

test('/api/ask is rate limited per client', async () => {
  const statuses = [];
  for (let i = 0; i < 5; i++) statuses.push((await post(`${limitedBase}/api/ask`, '{}')).status);
  assert.deepEqual(statuses, [400, 400, 400, 429, 429]);
});
