import { ECDH } from 'node:crypto';
import { generateVAPIDKeys, sendNotification } from 'web-push';
import { failure } from './access.js';

const providers = new Set(['web.push.apple.com', 'fcm.googleapis.com', 'updates.push.services.mozilla.com']);

function validate(subscription) {
  const { endpoint, keys } = subscription ?? {};
  const invalid = () => failure(400, '无效或不支持的推送订阅');
  if (typeof endpoint !== 'string' || endpoint.length > 4096 || !URL.canParse(endpoint)) throw invalid();
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || !providers.has(url.hostname) || url.username || url.password ||
      url.port || url.hash || url.pathname === '/' || url.href !== endpoint) throw invalid();
  const { auth, p256dh } = keys ?? {};
  if (typeof auth !== 'string' || !/^[\w-]{22}$/.test(auth) ||
      typeof p256dh !== 'string' || !/^[\w-]{87}$/.test(p256dh)) throw invalid();
  try {
    ECDH.convertKey(Buffer.from(p256dh, 'base64url'), 'prime256v1');
  } catch (error) {
    if (!['ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY', 'ERR_CRYPTO_OPERATION_FAILED'].includes(error.code)) throw error;
    throw invalid();
  }
  return { endpoint, keys: { auth, p256dh } };
}

export function pushService(devices, subject, send = sendNotification, store) {
  if (!/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/.test(subject)) {
    throw failure(400, '请设置 HERDRLINK_PUSH_CONTACT=mailto:你的联系邮箱');
  }
  const vapidDetails = { subject, ...(store ? store.vapid(generateVAPIDKeys) : generateVAPIDKeys()) };
  const subscriptions = new Map();
  function disable(id) {
    store?.subscription(id, undefined);
    subscriptions.delete(id);
  }
  function restore(origin) {
    for (const [id, entry] of subscriptions) {
      if (entry.device.remembered) subscriptions.delete(id);
    }
    for (const grant of store?.grants() ?? []) {
      if (grant.origin !== origin || !grant.subscription || subscriptions.has(grant.id)) continue;
      subscriptions.set(grant.id, {
        device: { id: grant.id, remembered: true }, subscription: validate(grant.subscription),
        states: new Map(), lastTest: 0
      });
    }
  }
  function valid(device) {
    return device.remembered ? store?.grants().some(g => g.id === device.id) :
      devices.lookup(device.token) === device;
  }
  function active() {
    for (const [id, entry] of subscriptions) {
      if (!valid(entry.device)) subscriptions.delete(id);
    }
    return subscriptions.size > 0;
  }
  function enable(device, value, initial = []) {
    const subscription = validate(value);
    active();
    for (const entry of subscriptions.values()) {
      if (entry.subscription.endpoint !== subscription.endpoint) continue;
      if (entry.device.id !== device.id) throw failure(409, '此订阅已绑定其他设备，请先解绑');
      return;
    }
    const states = new Map(initial.filter(p => p.reported && p.status !== 'unknown').map(p => [p.key, p.status]));
    if (device.remembered) store.subscription(device.id, subscription);
    subscriptions.set(device.id, { device, subscription, states, lastTest: 0 });
  }
  async function deliver(entry, payload) {
    const { device, subscription } = entry;
    if (subscriptions.get(device.id) !== entry || !valid(device)) {
      throw failure(403, '设备已失效');
    }
    try {
      await send(subscription, JSON.stringify(payload), { vapidDetails, TTL: 300, timeout: 10000 });
    } catch (error) {
      if ([404, 410].includes(error.statusCode)) {
        if (subscriptions.get(device.id) === entry) disable(device.id);
        throw failure(410, '推送订阅已失效，请重新开启');
      }
      throw failure(502, '推送服务未确认接收，请检查主机网络');
    }
  }
  async function test(device) {
    const entry = subscriptions.get(device.id);
    if (!entry) throw failure(409, '请先开启提醒');
    if (Date.now() - entry.lastTest < 10000) throw failure(429, '请稍后再发送测试提醒');
    entry.lastTest = Date.now();
    await deliver(entry, { test: true });
  }
  async function observe({ panes, errors }) {
    if (!active()) return;
    for (const entry of subscriptions.values()) {
      const next = errors.length ? new Map(entry.states) : new Map();
      for (const { key, reported, status } of panes) {
        if (!reported) continue;
        const previous = entry.states.get(key);
        next.set(key, status === 'unknown' ? previous : status);
        if (status !== 'blocked' || !previous || previous === 'blocked') continue;
        try {
          await deliver(entry, { key });
        } catch (error) {
          console.warn('等待提醒未送达', error.status);
        }
      }
      entry.states = next;
    }
  }
  return { publicKey: vapidDetails.publicKey, active, enable, disable, restore, test, observe,
    enabled: device => subscriptions.has(device.id) };
}
