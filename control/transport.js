import { createRequire } from 'node:module';
import { hostEnv } from '../herdr.js';
import { resolvePane } from './actions.js';
import { subscribe } from './events.js';

const require = createRequire(import.meta.url);

export function transportSupport(terminal) {
  const expected = require('../package.json').optionalDependencies.ws;
  let version;
  try {
    version = require('ws/package.json').version;
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND' && error.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error;
  }
  // npm may omit ws while Node can still resolve a different system-wide copy.
  if (version !== expected) return { issue: `未安装匹配的 ws@${expected}` };
  const ws = require('ws');
  if (!terminal) return { ws };
  try {
    return { ws, pty: require('@lydell/node-pty') };
  } catch (error) {
    if (!['MODULE_NOT_FOUND', 'ERR_DLOPEN_FAILED'].includes(error.code) &&
        error.cause?.code !== 'MODULE_NOT_FOUND' && !error.message.startsWith('Failed to load native module:')) throw error;
    return { ws, issue: `无法加载 @lydell/node-pty 或其 ${process.platform}-${process.arch} 原生组件` };
  }
}

export function transport(server, allowed, access, scope, locks, support) {
  const { ws: { WebSocketServer, WebSocket }, pty } = support;
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 65536, perMessageDeflate: false });
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/live' || !req.headers.origin || !allowed(req)) return socket.destroy();
    sockets.handleUpgrade(req, socket, head, ws => sockets.emit('connection', ws));
  });
  let timer;
  const unsubscribe = subscribe(scope, () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      for (const ws of sockets.clients) {
        if (ws.watch && access.lookup(ws.token) && ws.readyState === WebSocket.OPEN) ws.send('refresh');
      }
    }, 400);
  });
  server.once('close', unsubscribe);
  sockets.on('connection', ws => {
    let child, target, busy = false;
    let lastSeen = Date.now();
    let lastInput = lastSeen;
    const timeout = setTimeout(() => ws.terminate(), 5000);
    const stop = () => {
      clearTimeout(timeout);
      clearInterval(heartbeat);
      if (child) {
        child.kill();
        child = null;
      }
      if (target) locks.delete(target);
      target = null;
    };
    const terminate = () => { stop(); ws.terminate(); };
    const heartbeat = setInterval(async () => {
      if (!ws.token) return;
      if (!access.lookup(ws.token) || Date.now() - lastSeen > 15000 ||
          (child && Date.now() - lastInput > 120000)) return terminate();
      if (child && !busy) {
        busy = true;
        try {
          await resolvePane(scope, target);
        } catch {
          terminate();
        } finally {
          busy = false;
        }
      }
    }, 2000);
    ws.on('close', stop);
    ws.on('error', terminate);
    let queue = Promise.resolve();
    let outstanding = 0;
    ws.on('message', raw => {
      if (++outstanding > 64) return terminate();
      queue = queue.then(async () => {
        if (ws.readyState !== WebSocket.OPEN) return;
        const msg = JSON.parse(raw.toString());
        const device = access.lookup(ws.token ?? msg.token);
        if (!device) return terminate();
        if (!ws.token) {
          ws.token = device.token;
          clearTimeout(timeout);
          if (msg.type === 'watch') {
            ws.watch = true;
            return;
          }
          if (!pty || msg.type !== 'unlock' || device.role !== 'terminal' || !msg.key || msg.confirm !== msg.key) return terminate();
          const pane = await resolvePane(scope, msg.key);
          if (locks.has(msg.key) || ws.readyState !== WebSocket.OPEN || !access.lookup(ws.token)) return terminate();
          locks.add(msg.key);
          target = msg.key;
          child = pty.spawn('herdr', ['--session', pane.session, 'agent', 'attach', pane.id], {
            name: 'xterm-256color', cols: 90, rows: 24, env: hostEnv()
          });
          child.onExit(terminate);
          child.onData(data => {
            if (ws.bufferedAmount > 1024 * 1024 || !access.lookup(ws.token)) return terminate();
            if (ws.readyState === WebSocket.OPEN) ws.send(data);
          });
          return;
        }
        if (msg.type === 'ping') {
          lastSeen = Date.now();
          ws.send(JSON.stringify({ pong: true }), { binary: true });
          return;
        }
        if (!child || device.role !== 'terminal') return terminate();
        if (msg.type === 'size' && Number.isInteger(msg.cols) && Number.isInteger(msg.rows) &&
            msg.cols >= 2 && msg.cols <= 500 && msg.rows >= 2 && msg.rows <= 200) {
          child.resize(msg.cols, msg.rows);
        } else if (msg.type === 'input' && typeof msg.data === 'string' && msg.data.length <= 16000) {
          await resolvePane(scope, target);
          if (child && access.lookup(ws.token) && ws.readyState === WebSocket.OPEN) {
            lastInput = Date.now();
            child.write(msg.data);
          }
        } else terminate();
      }).catch(() => {
        console.warn('终端授权或目标检查失败，已锁定。');
        terminate();
      }).finally(() => { outstanding--; });
    });
  });
  return id => {
    for (const ws of sockets.clients) {
      if (access.lookup(ws.token)?.id === id) ws.terminate();
    }
  };
}
