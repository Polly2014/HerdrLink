import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptsLocalRequest, acceptsPairedRequest } from '../request.js';

test('paired endpoint requires the exact managed origin and rejects host rewrites', () => {
  const remote = 'https://example-4317.jpe1.devtunnels.ms';
  const headers = { host: new URL(remote).host, origin: remote, 'sec-fetch-site': 'same-origin' };
  assert.ok(acceptsPairedRequest(headers, origin, remote));
  assert.ok(!acceptsPairedRequest(headers, origin, null));
  assert.ok(!acceptsPairedRequest({ ...headers, host: 'localhost' }, origin, remote));
  assert.ok(!acceptsPairedRequest({ ...headers, origin }, origin, remote));
  assert.ok(!acceptsPairedRequest({ ...stripped, host: headers.host }, origin, remote));
  assert.ok(!acceptsPairedRequest({ ...stripped, origin: remote }, origin, remote));
});

const origin = 'http://127.0.0.1:4317';
const stripped = {
  host: '127.0.0.1:4317',
  origin: 'http://127.0.0.1',
  referer: `${origin}/`,
  'sec-fetch-site': 'same-origin'
};

test('accepts local navigation, standard module loads and corroborated portless Origin', () => {
  assert.ok(acceptsLocalRequest({ host: stripped.host, 'sec-fetch-site': 'none' }, origin));
  assert.ok(acceptsLocalRequest({ ...stripped, origin }, origin));
  assert.ok(acceptsLocalRequest(stripped, origin));
  assert.ok(acceptsPairedRequest(stripped, origin, null));
});

test('portless local Origin allows only known nested script imports, not API calls', () => {
  const module = { ...stripped, referer: `${origin}/app.js`, 'sec-fetch-dest': 'script' };
  const request = (headers, path, method = 'GET') => acceptsPairedRequest(headers, origin, null, method, path);
  assert.ok(request(module, '/controls.js'));
  for (const path of ['/term.js', '/fit.js']) {
    assert.ok(request({ ...module, referer: `${origin}/controls.js` }, path));
    assert.ok(!request(module, path));
  }
  assert.ok(!request(module, '/api/inbox'));
  assert.ok(!request(module, '/api/pair', 'POST'));
  assert.ok(!request(module, '/api/action', 'POST'));
  assert.ok(!request({ ...module, 'sec-fetch-site': 'same-site' }, '/controls.js'));
  assert.ok(!request({ ...module, referer: 'http://127.0.0.1:4319/app.js' }, '/controls.js'));
});

test('does not extend the exception to other origins, hosts or missing evidence', () => {
  for (const change of [
    { host: 'localhost:4317' }, { origin: 'http://127.0.0.1:8080' },
    { origin: 'null' }, { referer: undefined }, { referer: 'http://127.0.0.1/' },
    { 'sec-fetch-site': undefined }, { 'sec-fetch-site': 'same-site' },
    { 'sec-fetch-site': 'cross-site', origin: undefined }
  ]) {
    assert.equal(acceptsLocalRequest({ ...stripped, ...change }, origin), false);
    assert.equal(acceptsPairedRequest({ ...stripped, ...change }, origin, null), false);
  }
});
