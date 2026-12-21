import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { access } from '../control/access.js';
import { pushService } from '../control/push.js';

function fixture() {
  let time = 0;
  const devices = access(() => time);
  const pair = () => devices.pair(devices.invite('read'));
  const device = pair();
  const messages = [];
  const keys = {
    auth: randomBytes(16).toString('base64url'),
    p256dh: createECDH('prime256v1').generateKeys('base64url')
  };
  const subscription = { endpoint: 'https://web.push.apple.com/example', keys };
  const service = pushService(devices, 'mailto:test@example.com', async (_, body) => messages.push(JSON.parse(body)));
  const pane = { key: 'a'.repeat(43), status: 'working', workspace: 'private', reported: true };
  return { service, messages, device, subscription, pane, devices, pair, expire: () => { time = 9 * 3600000; } };
}

test('push is opt-in, private, edge-triggered and deduplicated across partial reads', async () => {
  const { service, messages, device, subscription, pane } = fixture();
  const tick = (status, errors = []) => service.observe({ panes: [{ ...pane, status }], errors });
  await tick('working');
  service.enable(device, subscription);
  await tick('blocked');
  assert.equal(messages.length, 0);
  await tick('working');
  await tick('blocked');
  await service.observe({ panes: [], errors: ['unavailable'] });
  await tick('blocked');
  assert.deepEqual(messages, [{ key: pane.key }]);
  await tick('unknown');
  await tick('blocked');
  assert.equal(messages.length, 1);
  await tick('working');
  await tick('blocked');
  assert.equal(messages.length, 2);
});

test('a replaced pane, expired or revoked device cannot receive old notifications', async () => {
  for (const reason of ['replaced', 'expired', 'revoked', 'disabled']) {
    const { service, messages, device, subscription, pane, expire, devices } = fixture();
    service.enable(device, subscription);
    await service.observe({ panes: [pane], errors: [] });
    if (reason === 'expired') expire();
    if (reason === 'revoked') devices.revoke(device.id);
    if (reason === 'disabled') service.disable(device.id);
    if (reason === 'replaced') pane.key = 'b'.repeat(43);
    await service.observe({ panes: [{ ...pane, status: 'blocked' }], errors: [] });
    assert.equal(messages.length, 0);
  }
});

test('a healthy session can alert even when another session fails', async () => {
  const { service, device, subscription, pane, messages } = fixture();
  service.enable(device, subscription, [pane]);
  await service.observe({ panes: [{ ...pane, status: 'blocked' }], errors: ['other session'] });
  assert.deepEqual(messages, [{ key: pane.key }]);
});

test('only validated browser push services and unique endpoints are accepted', () => {
  const { service, subscription, device, pair } = fixture();
  for (const endpoint of ['http://web.push.apple.com/x', 'https://web.push.apple.com.example.org/x',
    'https://127.0.0.1/x', 'https://web.push.apple.com:444/x', 'https://user@web.push.apple.com/x']) {
    assert.throws(() => service.enable(device, { ...subscription, endpoint }), /订阅/);
  }
  assert.throws(() => service.enable(device, { ...subscription, keys: {} }), /订阅/);
  assert.throws(() => service.enable(device, { ...subscription, keys: {
    ...subscription.keys, p256dh: 'A'.repeat(87)
  } }), /订阅/);
  service.enable(device, subscription);
  assert.throws(() => service.enable(pair(), subscription), /绑定/);
});

test('an expired push endpoint is removed without exposing provider errors', async () => {
  const { devices, device, subscription } = fixture();
  const service = pushService(devices, 'mailto:test@example.com', async () => {
    throw Object.assign(new Error('private'), { statusCode: 410 });
  });
  service.enable(device, subscription);
  await assert.rejects(service.test(device), /已失效/);
  assert.equal(service.enabled(device), false);
});
