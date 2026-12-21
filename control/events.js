import { connect } from 'node:net';
import { cli, socketAddress } from '../herdr.js';

// Events are hints, never authoritative state. The browser still polls after reconnect.
export function subscribe(scope, notify) {
  const sockets = new Map();
  let closed = false;
  async function sync() {
    if (closed || !scope.size) return;
    try {
      const { sessions } = JSON.parse(await cli(['session', 'list', '--json']));
      for (const session of sessions) {
        const path = socketAddress(session.socket_path);
        if (closed || !session.running || !scope.has(session.name) || !path || sockets.has(path)) continue;
        const socket = connect(path);
        sockets.set(path, socket);
        socket.on('connect', () => {
          const subscriptions = ['pane.updated', 'pane.created', 'pane.closed', 'pane.agent_detected']
            .map(type => ({ type }));
          socket.write(JSON.stringify({ id: 'hl', method: 'events.subscribe', params: { subscriptions } }) + '\n');
        });
        socket.on('data', notify);
        socket.on('error', () => console.warn('Herdr 事件流中断，保留轮询。'));
        socket.on('close', () => sockets.delete(path));
      }
    } catch {
      console.warn('事件订阅不可用，保留轮询。');
    }
  }
  sync();
  const timer = setInterval(sync, 10000);
  return () => {
    closed = true;
    clearInterval(timer);
    for (const socket of sockets.values()) socket.destroy();
  };
}
