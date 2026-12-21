import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createECDH, randomBytes } from 'node:crypto';
import { access } from '../control/access.js';
import { trustStore } from '../control/trust.js';
import { pushService } from '../control/push.js';

const origin = 'https://lab-4317.example.devtunnels.ms';
const day = 86400000;

function lab(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hl-remember-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let time = Date.now();
  const now = () => time;
  function start(control = true, session = 'lab') {
    const store = trustStore(dir, 'lab', 4317, session, [dir], now);
    const devices = access(now, store, control);
    return { store, devices };
  }
  return { start, advance: delta => { time += delta; } };
}

test('remembered grants create short sessions without storing either bearer; expiry never slides', t => {
  const { start, advance } = lab(t);
  const { devices, store } = start();
  const original = devices.pair(devices.invite('agent'), origin);
  const file = readFileSync(store.path, 'utf8');
  assert.ok(!file.includes(original.token) && !file.includes(original.rememberKey));
  if (process.platform !== 'win32') assert.equal(statSync(store.path).mode & 0o077, 0);
  const restarted = start().devices;
  assert.equal(restarted.lookup(original.token), undefined);
  assert.equal(restarted.restore(original.rememberKey, 'https://other.example'), undefined);
  const fresh = restarted.restore(original.rememberKey, origin);
  assert.equal(fresh.role, 'agent');
  assert.notEqual(fresh.token, original.token);
  advance(day / 3);
  assert.equal(restarted.lookup(fresh.token), undefined);
  assert.equal(start(false).devices.restore(original.rememberKey, origin).role, 'read');
  advance(30 * day - day / 3 - 1000);
  const last = restarted.restore(original.rememberKey, origin);
  assert.equal(last.id, original.id);
  assert.equal(last.expires, original.expires + 30 * day - day / 3);
  advance(1000);
  assert.equal(restarted.lookup(last.token), undefined);
  assert.equal(start().devices.restore(original.rememberKey, origin), undefined);
});

test('invalid trust data is not silently replaced or elevated', t => {
  const { start } = lab(t);
  const { store, devices } = start();
  devices.pair(devices.invite('read'), origin);
  const state = JSON.parse(readFileSync(store.path, 'utf8'));
  state.grants[0].role = 'terminal';
  writeFileSync(store.path, JSON.stringify(state));
  assert.throws(() => start(), /设备记录异常/);
  writeFileSync(store.path, '{');
  assert.throws(() => start(), /信任文件格式异常/);
  assert.equal(readFileSync(store.path, 'utf8'), '{');
});

test('trust is opt-in, scoped, revocable offline and excludes terminal grants', t => {
  const { start } = lab(t);
  const { devices } = start();
  const ephemeral = devices.pair(devices.invite('read'));
  assert.equal(ephemeral.rememberKey, undefined);
  const code = devices.invite('terminal');
  assert.throws(() => devices.pair(code, origin), /终端/);
  assert.equal(devices.pair(code).role, 'terminal');
  const saved = devices.pair(devices.invite('read'), origin);
  assert.throws(() => start(true, 'other'), /范围/);
  const restarted = start().devices;
  assert.equal(restarted.list().length, 1);
  assert.equal(restarted.restore(saved.rememberKey, origin).role, 'read');
  assert.ok(start().devices.revoke(saved.id));
  assert.equal(start().devices.restore(saved.rememberKey, origin), undefined);
});

test('push resumes before the browser returns and stops on revocation or expiry', async t => {
  for (const reason of ['revoke', 'expire', 'disable', 'gone']) {
    const { start, advance } = lab(t);
    const { devices, store } = start();
    const device = devices.pair(devices.invite('agent'), origin);
    const first = pushService(devices, 'mailto:test@example.com', undefined, store);
    first.enable(device, {
      endpoint: 'https://web.push.apple.com/example',
      keys: { auth: randomBytes(16).toString('base64url'), p256dh: createECDH('prime256v1').generateKeys('base64url') }
    });
    const messages = [];
    const next = start();
    const push = pushService(next.devices, 'mailto:test@example.com', async (_, text) => {
      messages.push(JSON.parse(text));
      if (reason === 'gone') throw Object.assign(new Error('expired'), { statusCode: 410 });
    }, next.store);
    assert.equal(push.publicKey, first.publicKey);
    push.restore('https://other.example');
    assert.ok(!push.active());
    push.restore(origin);
    assert.ok(push.active());
    push.restore(null);
    assert.ok(!push.active());
    push.restore(origin);
    const tick = status => push.observe({ panes: [{ key: 'test', reported: true, status }], errors: [] });
    await tick('working');
    await tick('blocked');
    assert.deepEqual(messages, [{ key: 'test' }]);
    if (reason === 'revoke') next.devices.revoke(device.id);
    if (reason === 'expire') advance(31 * day);
    if (reason === 'disable') push.disable(device.id);
    assert.ok(!push.active());
    const again = start();
    const service = pushService(again.devices, 'mailto:test@example.com', undefined, again.store);
    service.restore(origin);
    assert.ok(!service.active());
  }
});
