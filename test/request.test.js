import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptsLocalRequest } from '../request.js';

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
});

test('does not extend the exception to other origins, hosts or missing evidence', () => {
  for (const change of [
    { host: 'localhost:4317' }, { origin: 'http://127.0.0.1:8080' },
    { origin: 'null' }, { referer: undefined }, { referer: 'http://127.0.0.1/' },
    { 'sec-fetch-site': undefined }, { 'sec-fetch-site': 'same-site' },
    { 'sec-fetch-site': 'cross-site', origin: undefined }
  ]) {
    assert.equal(acceptsLocalRequest({ ...stripped, ...change }, origin), false);
  }
});
