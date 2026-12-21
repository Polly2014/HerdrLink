import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptsLocalRequest, acceptsPairedRequest, fixedTunnelHeaders } from '../request.js';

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

test('a rewritten fixed Host still requires evidence of the live public origin', () => {
  const remote = 'https://example-4317.jpe1.devtunnels.ms';
  const request = (headers, method = 'POST', path = '/api/restore', endpoint = remote) => {
    const normalized = fixedTunnelHeaders({ host: 'localhost', ...headers }, 4317, endpoint, method, path);
    return acceptsPairedRequest(normalized, origin, endpoint, method, path);
  };
  const referer = `${remote}/`;
  assert.ok(request({ origin: remote }));
  assert.ok(request({ host: 'localhost:4317', referer }, 'GET', '/api/inbox'));
  assert.ok(!request({ origin: remote }, 'POST', '/api/restore', null));
  assert.ok(!request({ referer }));
  assert.ok(!request({ referer }, 'GET', '/live'));
  assert.ok(!request({ origin: remote, host: 'localhost:9999' }));
  for (const headers of [{}, { referer: `${remote}.example/` }, { referer, origin: 'null' },
    { referer, origin: 'https://elsewhere.example' }, { 'x-forwarded-host': new URL(remote).host }]) {
    assert.ok(!request(headers, 'GET', '/api/inbox'));
  }
});

test('rewritten module and fetch origins need both a fixed referrer and same-origin metadata', () => {
  const remote = 'https://example-4317.jpe1.devtunnels.ms';
  const base = { host: 'localhost', origin: 'http://localhost', referer: `${remote}/`,
    'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'script' };
  const request = (headers, method, path) => {
    const normalized = fixedTunnelHeaders(headers, 4317, remote, method, path, path.endsWith('.js'));
    return acceptsPairedRequest(normalized, origin, remote, method, path);
  };
  const write = { ...base, 'sec-fetch-dest': 'empty', 'x-herdrlink': 'write' };
  assert.ok(request(base, 'GET', '/app.js'));
  assert.ok(request({ ...base, referer: `${remote}/app.js` }, 'GET', '/controls.js'));
  assert.ok(request(write, 'POST', '/api/restore'));
  assert.ok(!request(base, 'GET', '/live'));
  for (const change of [{ referer: undefined }, { referer: `${remote}.example/` }, { origin: 'null' },
    { 'sec-fetch-site': undefined }, { 'sec-fetch-site': 'cross-site' }, { origin: 'https://elsewhere.example' }]) {
    assert.ok(!request({ ...base, ...change }, 'GET', '/app.js'));
    assert.ok(!request({ ...write, ...change }, 'POST', '/api/restore'));
  }
  assert.ok(!request({ ...write, referer: `${remote}/app.js` }, 'POST', '/api/restore'));
});

test('a private HTTPS entry accepts only the same DNS name and default port', () => {
  const remote = 'https://example-4317.jpe1.devtunnels.ms';
  const host = new URL(remote).host;
  const request = (headers, method = 'GET', path = '/') =>
    acceptsPairedRequest({ host, ...headers }, origin, remote, method, path);
  assert.ok(request({ host: `${host}:443`, origin: remote }));
  assert.ok(request({ host: host.toUpperCase(), origin: remote }));
  assert.ok(request({ host: `${host.toUpperCase()}:443`, origin: remote }));
  assert.ok(!request({ host: `${host}:444`, origin: remote }));
  assert.ok(!request({ host: `${host}.example`, origin: remote }));
  assert.ok(!request({ host: `${host}@example.com`, origin: remote }));
  assert.ok(!request({ host: undefined, origin: remote }));
  const nav = { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'document' };
  assert.ok(!request(nav));
  assert.ok(request({ ...nav, 'sec-fetch-mode': 'navigate' }));
  assert.ok(!request(nav, 'GET', '/api/inbox'));
  assert.ok(!request(nav, 'GET', '/live'));
  assert.ok(!request(nav, 'POST', '/api/restore'));
  assert.ok(!request(nav, 'POST', '/api/pair'));
  assert.ok(!request({ ...nav, 'sec-fetch-dest': 'iframe' }));
  assert.ok(!request({ ...nav, 'sec-fetch-mode': 'cors' }));
  assert.ok(!request({ ...nav, 'sec-fetch-mode': 'navigate', origin: 'null' }));
  assert.ok(!request({ ...nav, origin: 'https://elsewhere.example' }));
  assert.ok(!request({ ...nav, host: 'localhost' }));
});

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
