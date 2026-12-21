import { randomBytes, randomInt } from 'node:crypto';

export function access(now = Date.now, store, control = false) {
  const devices = new Map();
  let invitation;
  let sequence = store?.sequence ?? 0;
  function invite(role) {
    const code = String(randomInt(100000000)).padStart(8, '0');
    invitation = { code, role, expires: now() + 120000, tries: 5 };
    return code;
  }
  function issue(id, role, grant) {
    const device = {
      id, role, expires: Math.min(now() + 8 * 3600000, grant?.expires ?? Infinity),
      token: randomBytes(32).toString('base64url'), remembered: Boolean(grant)
    };
    devices.set(device.token, device);
    return device;
  }
  function pair(code, rememberOrigin) {
    if (!invitation || invitation.expires <= now() || invitation.tries <= 0) return;
    invitation.tries--;
    if (invitation.code !== code) return;
    const { role } = invitation;
    if (rememberOrigin && (!store || role === 'terminal')) {
      throw failure(400, '终端权限不可记住，请取消勾选或使用只读、Agent 配对码');
    }
    const id = ++sequence;
    const saved = rememberOrigin && store.remember(id, role, rememberOrigin);
    invitation = undefined;
    const device = issue(id, role, saved?.grant);
    return saved ? { ...device, rememberKey: saved.key } : device;
  }
  function restore(key, origin) {
    const grant = store?.find(key, origin);
    if (!grant) return;
    for (const device of devices.values()) {
      if (device.id === grant.id && lookup(device.token)) return device;
    }
    return issue(grant.id, control ? grant.role : 'read', grant);
  }
  function lookup(token) {
    const device = devices.get(token);
    if (device && device.expires > now()) return device;
    devices.delete(token);
  }
  function list() {
    const current = [...devices.keys()].map(lookup).filter(Boolean)
      .filter(device => !device.remembered).map(({ id, role }) => ({ id, role }));
    for (const { id, role, expires } of store?.grants() ?? []) {
      current.push({ id, role, trustedUntil: new Date(expires).toISOString() });
    }
    return current;
  }
  function revoke(id) {
    const removed = store?.revoke(id);
    for (const [token, device] of devices) {
      if (id === device.id) return devices.delete(token);
    }
    return Boolean(removed);
  }
  return { invite, pair, restore, lookup, list, revoke };
}

export function failure(status, message) {
  return Object.assign(new Error(message), { status });
}

export function operationGate(active = new Set()) {
  const seen = new Set();
  return async function perform(id, target, fn) {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw failure(400, '缺少操作编号');
    if (seen.has(id)) throw failure(409, '操作已接收，请核对原会话，不要重复提交');
    if (active.has(target)) throw failure(409, '目标忙，请等待当前操作结束');
    if (seen.size >= 50000) throw failure(503, '操作记录已满，请重启查看器并重新配对');
    seen.add(id);
    active.add(target);
    try {
      return await fn();
    } finally {
      active.delete(target);
    }
  };
}
