import test from 'node:test';
import assert from 'node:assert/strict';
import { inbox } from '../herdr.js';

function fixture() {
  const sessions = [{ name: 'default', running: true }, { name: 'lab', running: true },
    { name: 'old', running: false }];
  const reads = [];
  const run = async args => {
    if (args[0] === 'session') return JSON.stringify({ sessions });
    const session = sessions.find(s => s.name === args[1]);
    if (!session.running || session.failed) throw new Error('offline');
    if (args[2] === 'pane') {
      reads.push(args);
      if (session.replace) session.terminal = 'new';
      if (session.resume) session.ref = session.resume;
      return `${session.name} output`;
    }
    return JSON.stringify({ result: { snapshot: {
      tabs: [], workspaces: [{ workspace_id: 'w1', label: 'Shared' }],
      panes: [{ workspace_id: 'w1', tab_id: 'w1:t1', pane_id: 'w1:p1',
        terminal_id: session.terminal || 'original', agent: 'codex', agent_session: session.ref,
        agent_status: session.name === 'lab' ? 'blocked' : 'working' }]
    } } });
  };
  return { sessions, reads, run };
}

test('matching pane IDs across sessions remain distinct; only the selected pane is read', async () => {
  const { run, reads } = fixture();
  const { panes, sessions } = await inbox('', run);
  assert.equal(sessions, 2);
  assert.deepEqual(panes.map(p => p.status), ['working', 'blocked']);
  assert.notEqual(panes[0].key, panes[1].key);
  assert.equal((await inbox('unknown', run)).output, null);
  assert.equal(reads.length, 0);
  assert.equal((await inbox(panes[1].key, run)).output, 'lab output');
  assert.deepEqual(reads, [['--session', 'lab', 'pane', 'read', 'w1:p1',
    '--source', 'recent', '--lines', '120', '--format', 'text']]);
});

test('drops output if the terminal is replaced during a read', async () => {
  const { run, sessions, reads } = fixture();
  const { panes } = await inbox('', run);
  sessions[0].replace = true;
  const result = await inbox(panes[0].key, run);
  assert.equal(result.output, null);
  assert.ok(!result.panes.some(p => p.key === panes[0].key));
  assert.equal((await inbox(panes[0].key, run)).output, null);
  assert.equal(reads.length, 1);
});

test('an unavailable session leaves the other session usable and reports a warning', async () => {
  const { run, sessions } = fixture();
  sessions[0].failed = true;
  const { panes, errors } = await inbox('', run);
  assert.match(errors[0], /default/);
  assert.deepEqual(panes.map(p => p.session), ['lab']);
  assert.equal((await inbox(panes[0].key, run)).output, 'lab output');
});

test('a thread switch in the same terminal invalidates both views and the old selection', async () => {
  const { run, sessions, reads } = fixture();
  const ref = { agent: 'codex', kind: 'id', value: 'private-thread' };
  sessions[0].ref = ref;
  const list = await inbox('', run);
  assert.ok(!JSON.stringify(list).includes(ref.value));
  assert.deepEqual(list.panes.map(p => p.reported), [true, false]);
  assert.equal(reads.length, 0);
  const key = list.panes[0].key;
  sessions[0].resume = { ...ref, value: 'new-thread' };
  const result = await inbox(key, run, async () => ({ messages: [{ role: 'user', text: 'old' }] }));
  assert.equal(result.output, null);
  assert.equal(result.chat, undefined);
  assert.equal((await inbox(key, run)).output, null);
  assert.equal(reads.length, 1);
});
