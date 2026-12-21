import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { pendingQuestion, transcript } from './transcript.js';

const execute = promisify(execFile);
const statuses = new Set(['blocked', 'working', 'done', 'idle', 'unknown']);
export const binding = Symbol('local agent session');

export function hostEnv() {
  const env = { ...process.env };
  // A launcher inside a Herdr pane must not pin all reads to that pane's socket.
  delete env.HERDR_SOCKET_PATH;
  delete env.HERDR_SESSION;
  delete env.HERDR_ENV;
  delete env.HERDR_PANE_ID;
  return env;
}

export async function cli(args, timeout = 3500) {
  const { stdout } = await execute('herdr', args, {
    env: hostEnv(), timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true
  });
  return stdout;
}

async function snapshot(run, session, instance, socket) {
  const data = JSON.parse(await run(['--session', session, 'api', 'snapshot']));
  const { workspaces, tabs, panes } = data.result.snapshot;
  const work = new Map(workspaces.map(w => [w.workspace_id, w.label]));
  const tab = new Map(tabs.map(t => [t.tab_id, t.label]));
  return panes.map(pane => {
    const { pane_id: id, terminal_id: terminal, agent_status: status } = pane;
    if (!id || !terminal || !statuses.has(status)) throw new Error('Invalid pane snapshot');
    const ref = pane.agent_session;
    const key = createHash('sha256').update(JSON.stringify([
      session, instance, id, terminal, pane.agent, ref?.agent, ref?.kind, ref?.value
    ])).digest('base64url');
    return {
      [binding]: { name: pane.agent, ref, terminal, instance, socket, workspace: pane.workspace_id },
      key, session, id, status, reported: Boolean(ref?.value),
      workspaceId: pane.workspace_id, focused: pane.focused === true,
      sequence: data.result.snapshot.agents?.find(a => a.pane_id === id)?.state_change_seq ?? 0,
      workspace: work.get(pane.workspace_id) || pane.workspace_id,
      label: pane.label || tab.get(pane.tab_id) || pane.tab_id,
      agent: pane.display_agent || pane.agent || pane.agent_session?.agent || 'Shell'
    };
  });
}

export function socketAddress(path, platform = process.platform) {
  if (platform !== 'win32' || !path || path.startsWith('\\\\.\\pipe\\')) return path;
  return `\\\\.\\pipe\\${path}`;
}

async function instanceOf(session) {
  if (!session.socket_path) return session.name;
  if (process.platform === 'win32') {
    if (session.socket_path.startsWith('\\\\.\\pipe\\')) return session.name;
    const marker = (await readFile(session.socket_path, 'utf8')).trim();
    if (!/^\d+:\d+$/.test(marker)) throw new Error('Invalid Herdr socket marker');
    return marker;
  }
  const info = await stat(session.socket_path, { bigint: true });
  return `${info.dev}:${info.ino}:${info.birthtimeNs}`;
}

export async function inbox(selected, run = cli, readChat = transcript, scope) {
  const { sessions } = JSON.parse(await run(['session', 'list', '--json']));
  const live = sessions.filter(s => s.running === true && (!scope || scope.has(s.name)));
  const results = await Promise.allSettled(live.map(async s =>
    snapshot(run, s.name, await instanceOf(s), socketAddress(s.socket_path))));
  const panes = [];
  const errors = [];
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') panes.push(...result.value);
    else errors.push(`${live[index].name}：无法读取会话快照`);
  });
  const data = { sessions: live.length, panes, errors, output: null };
  if (!selected) return data;

  // Only use arguments from a fresh snapshot, never CLI arguments from the browser.
  const target = panes.find(p => p.key === selected);
  if (!target) return data;
  try {
    const { name, ref } = target[binding];
    const [text, chat] = await Promise.all([
      run(['--session', target.session, 'pane', 'read', target.id,
        '--source', 'recent', '--lines', '120', '--format', 'text']),
      readChat(name, ref)
    ]);
    // Claude can display a question before recording the tool call. Recent history
    // alone is not evidence that the question is still on screen.
    let visible;
    if (scope && target.status === 'blocked' && target.reported && target.sequence > 0 &&
        ['claude', 'claude-code'].includes(name?.toLowerCase()) && !chat?.[pendingQuestion] &&
        text.trimEnd().endsWith('Esc to cancel')) {
      visible = await run(['--session', target.session, 'pane', 'read', target.id,
        '--source', 'visible', '--lines', '120', '--format', 'text']);
    }
    const after = await snapshot(run, target.session, await instanceOf(live.find(s => s.name === target.session)));
    const verified = after.find(p => p.key === selected);
    if (verified) {
      if (verified.sequence === target.sequence && verified.status === target.status) {
        target[binding].visible = visible;
      }
      target.status = verified.status;
      target.sequence = verified.sequence;
      data.output = text;
      data.chat = chat;
    } else data.panes = panes.filter(p => p.key !== selected);
  } catch {
    errors.push(`${target.session} / ${target.id}：无法确认终端输出，正在重试`);
  }
  return data;
}
