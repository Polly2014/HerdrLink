import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { transcript } from './transcript.js';

const execute = promisify(execFile);
const statuses = new Set(['blocked', 'working', 'done', 'idle', 'unknown']);
const binding = Symbol('local agent session');

export async function cli(args) {
  const env = { ...process.env };
  // A launcher inside a Herdr pane must not pin all reads to that pane's socket.
  delete env.HERDR_SOCKET_PATH;
  delete env.HERDR_SESSION;
  const { stdout } = await execute('herdr', args, {
    env, timeout: 3500, maxBuffer: 4 * 1024 * 1024, windowsHide: true
  });
  return stdout;
}

async function snapshot(run, session) {
  const data = JSON.parse(await run(['--session', session, 'api', 'snapshot']));
  const { workspaces, tabs, panes } = data.result.snapshot;
  const work = new Map(workspaces.map(w => [w.workspace_id, w.label]));
  const tab = new Map(tabs.map(t => [t.tab_id, t.label]));
  return panes.map(pane => {
    const { pane_id: id, terminal_id: terminal, agent_status: status } = pane;
    if (!id || !terminal || !statuses.has(status)) throw new Error('Invalid pane snapshot');
    const ref = pane.agent_session;
    const key = createHash('sha256').update(JSON.stringify([
      session, id, terminal, pane.agent, ref?.agent, ref?.kind, ref?.value
    ])).digest('base64url');
    return {
      [binding]: { name: pane.agent, ref },
      key, session, id, status, reported: Boolean(ref?.value),
      workspace: work.get(pane.workspace_id) || pane.workspace_id,
      label: pane.label || tab.get(pane.tab_id) || pane.tab_id,
      agent: pane.display_agent || pane.agent || pane.agent_session?.agent || 'Shell'
    };
  });
}

export async function inbox(selected, run = cli, readChat = transcript) {
  const { sessions } = JSON.parse(await run(['session', 'list', '--json']));
  const live = sessions.filter(s => s.running === true);
  const results = await Promise.allSettled(live.map(s => snapshot(run, s.name)));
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
    const after = await snapshot(run, target.session);
    if (after.some(p => p.key === selected)) {
      data.output = text;
      data.chat = chat;
    } else data.panes = panes.filter(p => p.key !== selected);
  } catch {
    errors.push(`${target.session} / ${target.id}：无法确认终端输出，正在重试`);
  }
  return data;
}
