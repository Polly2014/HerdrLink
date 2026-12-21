import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const trustSeconds = 30 * 24 * 3600;
const hash = value => createHash('sha256').update(value).digest('hex');

function checkPath(path, directory) {
  const info = lstatSync(path);
  if (!(directory ? info.isDirectory() : info.isFile()) ||
      (process.platform !== 'win32' && (info.uid !== process.getuid() || (info.mode & 0o077)))) {
    throw new Error('HerdrLink 信任目录或文件不是当前用户的私有存储');
  }
}

export function trustStore(dir, tunnelName, port, session, projects, now = Date.now) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  checkPath(dir, true);
  const path = join(dir, `${hash(JSON.stringify([tunnelName, port]))}.json`);
  const scope = hash(JSON.stringify([session, projects]));
  let state = { version: 1, scope, sequence: 0, grants: [] };
  let raw;
  try {
    checkPath(path, false);
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (raw !== undefined) {
    try {
      state = JSON.parse(raw);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new Error('HerdrLink 信任文件格式异常，未恢复设备');
    }
    if (state?.version !== 1 || state.scope !== scope) throw new Error('会话或项目范围已变化，请使用原配置或另一个专用入口');
    if (!Number.isSafeInteger(state.sequence) || state.sequence < 0 || !Array.isArray(state.grants) ||
        (state.vapid && (!/^[\w-]{87}$/.test(state.vapid.publicKey) || !/^[\w-]{43}$/.test(state.vapid.privateKey))) ||
        state.grants.some(g => !Number.isSafeInteger(g?.id) || g.id <= 0 || g.id > state.sequence ||
          !['read', 'agent'].includes(g.role) || !Number.isSafeInteger(g.expires) ||
          typeof g.origin !== 'string' || !/^[a-f0-9]{64}$/.test(g.digest) || (g.subscription && !state.vapid)) ||
        new Set(state.grants.map(g => g.id)).size !== state.grants.length) {
      throw new Error('HerdrLink 设备记录异常，未恢复设备');
    }
  }

  function save(changes) {
    const next = { ...state, ...changes };
    const tmp = `${path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
      renameSync(tmp, path);
      state = next;
    } finally {
      rmSync(tmp, { force: true });
    }
  }
  function grants() {
    const valid = state.grants.filter(g => g.expires > now());
    if (valid.length !== state.grants.length) save({ grants: valid });
    return valid;
  }
  function remember(id, role, origin) {
    if (!['read', 'agent'].includes(role) || new URL(origin).protocol !== 'https:') {
      throw new Error('无效的可信设备范围');
    }
    const key = randomBytes(32).toString('base64url');
    const grant = { id, role, origin, digest: hash(key), expires: now() + trustSeconds * 1000 };
    save({ sequence: id, grants: [...grants(), grant] });
    return { grant, key };
  }
  function find(key, origin) {
    if (typeof key !== 'string' || !/^[\w-]{43}$/.test(key)) return;
    const digest = hash(key);
    return grants().find(g => g.origin === origin && g.digest === digest);
  }
  function revoke(id) {
    const remaining = state.grants.filter(g => g.id !== id);
    if (remaining.length === state.grants.length) return false;
    save({ grants: remaining });
    return true;
  }
  function subscription(id, value) {
    const current = grants();
    if (!current.some(g => g.id === id)) return;
    save({ grants: current.map(g => g.id === id ? { ...g, subscription: value } : g) });
  }
  function vapid(generate) {
    if (!state.vapid) save({ vapid: generate() });
    return { publicKey: state.vapid.publicKey, privateKey: state.vapid.privateKey };
  }
  return { path, sequence: state.sequence, grants, remember, find, revoke, subscription, vapid };
}
