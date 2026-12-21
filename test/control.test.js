import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, operationGate } from '../control/access.js';
import { actions, approval, singleChoice } from '../control/actions.js';
import { binding, inbox } from '../herdr.js';
import { pendingQuestion } from '../transcript.js';
import { privateTunnel } from '../control/tunnel.js';
import { socketAddress } from '../herdr.js';

test('persistent tunnel must be dedicated, owner-only and have the selected HTTP port', () => {
  const port = { portNumber: 4319, protocol: 'http' };
  const owner = { accessControl: [] };
  assert.ok(privateTunnel(owner, [port], 4319));
  assert.ok(!privateTunnel({}, [port], 4319));
  assert.ok(!privateTunnel({ accessControl: [{}] }, [port], 4319));
  assert.ok(!privateTunnel(owner, [{ ...port, accessControl: [{}] }], 4319));
  assert.ok(!privateTunnel(owner, [port, port], 4319));
  assert.ok(!privateTunnel(owner, [port], 4318));
});

test('Windows maps the Herdr marker path to a named pipe only once', () => {
  const path = 'C:\\local\\herdr\\herdr.sock';
  const pipe = `\\\\.\\pipe\\${path}`;
  assert.equal(socketAddress(path, 'win32'), pipe);
  assert.equal(socketAddress(pipe, 'win32'), pipe);
});

test('device grants are single-use, short lived, revocable and role-specific', () => {
  let now = 0;
  const a = access(() => now);
  const first = a.invite('agent');
  now = 120001;
  assert.equal(a.pair(first), undefined);
  const second = a.invite('terminal');
  for (let i = 0; i < 5; i++) a.pair('bad');
  assert.equal(a.pair(second), undefined);
  const third = a.invite('read');
  const device = a.pair(third);
  assert.equal(a.pair(third), undefined);
  assert.deepEqual(a.list(), [{ id: device.id, role: 'read' }]);
  assert.ok(a.revoke(device.id));
  assert.equal(a.lookup(device.token), undefined);
  const other = a.pair(a.invite('agent'));
  now += 8 * 3600000;
  assert.equal(a.lookup(other.token), undefined);
});

test('unknown delivery is not replayed and simultaneous submissions are rejected', async () => {
  const gate = operationGate();
  const id = randomUUID();
  let reject;
  const first = gate(id, 'pane', () => new Promise((_, fail) => { reject = fail; }));
  await assert.rejects(gate(randomUUID(), 'pane', () => {}), /目标忙/);
  reject(new Error('timeout'));
  await assert.rejects(first, /timeout/);
  await assert.rejects(gate(id, 'pane', () => {}), /重复提交/);
});

const menu = 'Allow this action?\n❯ 1. Allow once\n  2. Deny\nEnter to confirm';

const question = {
  id: 'call-1', question: '选一种颜色？', multiSelect: false,
  options: ['蓝色', '绿色', '红色', '黄色'].map(label => ({ label }))
};
const screen = ` ☐ 颜色

选一种颜色？

❯ 1. 蓝色
     天空
  2. 绿色
     森林
  3. 红色
  4. 黄色
  5. Type something.
────────────────────
  6. Chat about this

Enter to select · ↑/↓ to navigate · Esc to cancel
`;

test('Claude single choice matches only the active tool and its complete numbered menu', () => {
  const pane = { [binding]: { name: 'claude' }, status: 'blocked', reported: true, key: 'lab' };
  const parse = (text, data = question) => singleChoice(pane, text, { [pendingQuestion]: data });
  assert.deepEqual(parse(screen).options.map(o => o.label), ['蓝色', '绿色', '红色', '黄色']);
  assert.equal(parse(screen, { ...question, multiSelect: true }), undefined);
  for (const text of [screen.replace('蓝色', '紫色'), screen.replace('2.', '3.'),
    screen.replace('❯', ' '), screen + 'stale', screen.replace('Enter to select', 'Space to select')]) {
    assert.equal(parse(text), undefined);
  }
  assert.equal(singleChoice(pane, screen, {}), undefined);
  assert.equal(singleChoice({ ...pane, status: 'idle' }, screen, { [pendingQuestion]: question }), undefined);
});

test('a delayed question requires a live, complete Claude single-choice screen and fresh turn', () => {
  const text = `────────────────────\n${screen}`;
  const pane = { [binding]: { name: 'claude', visible: text }, reported: true, status: 'blocked', key: 'test', sequence: 9 };
  const chat = { messages: [{ role: 'user', text: 'again' }], activity: [{ name: 'AskUserQuestion', status: 'error' }] };
  const parsed = singleChoice(pane, text, chat);
  assert.deepEqual(parsed.options.map(o => o.label), ['蓝色', '绿色', '红色', '黄色']);
  assert.equal(parsed.title, question.question);
  assert.equal(singleChoice({ ...pane, sequence: 0 }, text, chat), undefined);
  assert.notEqual(singleChoice({ ...pane, sequence: 10 }, text, chat).challenge, parsed.challenge);
  assert.equal(singleChoice({ ...pane, [binding]: { name: 'claude', visible: 'no menu' } }, text, chat), undefined);
  assert.equal(singleChoice(pane, text, { ...chat, activity: [{ name: 'Other', status: 'requested' }] }), undefined);
  assert.equal(singleChoice(pane, text, { ...chat, [pendingQuestion]: { ...question, multiSelect: true } }), undefined);
  for (const bad of [screen, text.replace('  2.', '  1.'), text.replace('颜色', '颜色 ☐ 色彩'),
    text.replace('绿色', '☐ 绿色'), text.replace('Type something.', 'Allow always'),
    text.replace('Enter to select', 'Space to select'), text + 'other']) {
    assert.equal(singleChoice({ ...pane, [binding]: { name: 'claude', visible: bad } }, bad, chat), undefined);
  }
});

test('single choice uses only bounded cursor moves, rechecks identity and never replays', async () => {
  const scope = new Set(['lab']);
  const sent = [];
  let text = screen.replace('❯ 1.', '  1.').replace('  3.', '❯ 3.');
  let tool = question;
  let status = 'blocked';
  let changeOnRead = false;
  const read = async () => ({ [pendingQuestion]: tool });
  const run = async args => {
    if (args[0] === 'session') return JSON.stringify({ sessions: [{ name: 'lab', running: true }] });
    if (args[2] === 'api') return JSON.stringify({ result: { snapshot: {
      workspaces: [], tabs: [], panes: [{ pane_id: 'w1:p1', terminal_id: 'one', agent: 'claude',
        agent_status: status, agent_session: { kind: 'id', agent: 'claude', value: 'lab' } }]
    } } });
    if (args[3] === 'read') {
      if (changeOnRead) status = 'working';
      return text;
    }
    sent.push(args);
  };
  const controller = actions(scope, run, undefined, [], read);
  const [pane] = (await inbox('', run, read, scope)).panes;
  const { key } = pane;
  const send = (index, challenge) => controller.act({
    action: 'choose', id: randomUUID(), key, confirm: key, index, challenge
  }, () => true);
  const current = () => singleChoice(pane, text, { [pendingQuestion]: tool }).challenge;
  const first = current();
  for (const index of [-1, 4, '1', 1.5]) await assert.rejects(send(index, first));
  changeOnRead = true;
  await assert.rejects(send(0, first), /问题或选项已变化/);
  changeOnRead = false;
  status = 'blocked';
  text = screen;
  await assert.rejects(send(0, first));
  const second = current();
  tool = { ...question, id: 'call-2' };
  await assert.rejects(send(0, second));
  await send(0, current());
  await assert.rejects(send(1, current()));
  tool = { ...question, id: 'call-3' };
  await send(2, current());
  tool = { ...question, id: 'call-4' };
  text = screen.replace('❯ 1.', '  1.').replace('  3.', '❯ 3.');
  await send(1, current());
  assert.deepEqual(sent.map(a => a.slice(5)), [['enter'], ['down', 'down', 'enter'], ['up', 'enter']]);
});

test('a delayed transcript cannot replay a screen answer, even after uncertain delivery', async () => {
  const scope = new Set(['lab']);
  const text = `────────────────────\n${screen}`;
  let recorded = false;
  let writes = 0;
  let sequence = 9;
  const read = async () => recorded ? { [pendingQuestion]: question } : { messages: [{ role: 'user' }] };
  const run = async args => {
    if (args[0] === 'session') return JSON.stringify({ sessions: [{ name: 'lab', running: true }] });
    if (args[2] === 'api') return JSON.stringify({ result: { snapshot: {
      workspaces: [], tabs: [], agents: [{ pane_id: 'w1:p1', state_change_seq: sequence }],
      panes: [{ pane_id: 'w1:p1', terminal_id: 'one', agent: 'claude', agent_status: 'blocked',
        agent_session: { kind: 'id', agent: 'claude', value: 'lab' } }]
    } } });
    if (args[3] === 'read') return text;
    writes++;
    throw new Error('timeout');
  };
  const controller = actions(scope, run, undefined, [], read);
  const { key } = (await inbox('', run, read, scope)).panes[0];
  const get = async () => {
    const data = await inbox(key, run, read, scope);
    return singleChoice(data.panes[0], data.output, data.chat).challenge;
  };
  const send = challenge => controller.act({ action: 'choose', id: randomUUID(), key, confirm: key,
    index: 0, challenge }, () => true);
  const old = await get();
  sequence++;
  await assert.rejects(send(old), /已变化/);
  await assert.rejects(send(await get()), /timeout/);
  recorded = true;
  await assert.rejects(send(await get()), /不要重复/);
  assert.equal(writes, 1);
});

function launchFixture(code, replaced = false) {
  const starts = [];
  let creates = 0;
  const run = async args => {
    const pane = { pane_id: 'w1:p1', terminal_id: replaced && starts.length ? 'other' : 'first', agent_status: 'unknown' };
    if (args[0] === 'session') return JSON.stringify({ sessions: [{ name: 'lab', running: true }] });
    if (args[2] === 'workspace') {
      creates++;
      return JSON.stringify({ result: { root_pane: pane } });
    }
    if (args[2] === 'api') return JSON.stringify({ result: { snapshot: { workspaces: [], tabs: [], panes: [pane] } } });
    starts.push(args);
    if (starts.length === 1) throw Object.assign(new Error('rejected'), { stderr: JSON.stringify({ error: { code } }) });
  };
  const controller = actions(new Set(['lab']), run);
  const launch = () => controller.act({ action: 'create', kind: 'claude', session: 'lab', id: randomUUID() }, () => true);
  return { launch, starts, creates: () => creates };
}

test('busy shell at startup retries the identical launch without creating another workspace', async () => {
  const f = launchFixture('agent_pane_busy');
  await f.launch();
  assert.equal(f.creates(), 1);
  assert.equal(f.starts.length, 2);
  assert.deepEqual(f.starts[0], f.starts[1]);
});

test('project and tab selection cannot supply host paths or target another session', async () => {
  const commands = [];
  const run = async args => {
    commands.push(args);
    if (args[0] === 'session') return JSON.stringify({ sessions: [{ name: 'lab', running: true }] });
    if (args[2] === 'api') return JSON.stringify({ result: { snapshot: { workspaces: [], tabs: [], panes: [] } } });
    assert.fail('unexpected mutation');
  };
  const controller = actions(new Set(['lab']), run);
  const launch = params => controller.act({
    action: 'create', session: 'lab', kind: 'claude', id: randomUUID(), ...params
  }, () => true);
  await assert.rejects(launch({ project: '/tmp' }), /未授权/);
  await assert.rejects(launch({ label: '--help' }), /名称/);
  assert.equal(commands.length, 0);
  await assert.rejects(launch({ tabTarget: 'stale' }), /工作区已变化/);
  assert.equal(commands.length, 2);
});

test('never retries after an uncertain launch or terminal replacement', async () => {
  for (const code of ['timeout', 'agent_not_ready', 'agent_start_input_failed', 'agent_pane_busy']) {
    const f = launchFixture(code, true);
    await assert.rejects(f.launch(), /已创建 lab/);
    assert.equal(f.starts.length, 1);
    assert.equal(f.creates(), 1);
  }
});
test('approval requires a fresh blocked menu, not quoted prose or additional options', () => {
  assert.ok(approval(menu, 'blocked'));
  assert.equal(approval(menu, 'idle'), undefined);
  assert.equal(approval(menu + '\n3. Always', 'blocked'), undefined);
  assert.equal(approval('Example: ' + menu, 'blocked'), undefined);
});

test('scope, identity, lock, state and screen changes prevent incorrect actions', async () => {
  let status = 'idle';
  const sent = [];
  const run = async args => {
    if (args[0] === 'session') return JSON.stringify({ sessions: ['a', 'b'].map(name => ({ name, running: true })) });
    assert.equal(args[1], 'a');
    if (args[2] === 'api') return JSON.stringify({ result: { snapshot: {
      workspaces: [], tabs: [], panes: [{ pane_id: 'w1:p1', terminal_id: 'one', agent: 'claude',
        agent_status: status, agent_session: { kind: 'id', agent: 'claude', value: 'example' } }]
    } } });
    if (args[3] === 'read') return menu;
    sent.push(args);
  };
  const scope = new Set(['a']);
  const { key } = (await inbox('', run, undefined, scope)).panes[0];
  const controller = actions(scope, run, async (pane, text) => sent.push([pane.session, pane.id, text]));
  const send = (action, extra = {}) => controller.act({ action, key, confirm: key, id: randomUUID(), ...extra }, () => true);
  await assert.rejects(send('reply', { key: 'stale' }), /目标/);
  controller.locks.add(key);
  await assert.rejects(send('reply', { text: 'test' }), /目标忙/);
  controller.locks.clear();
  await assert.rejects(send('reply', { text: '\x1b' }), /普通文本/);
  await send('reply', { text: '你好\n世界' });
  status = 'blocked';
  await assert.rejects(send('reply', { text: 'test' }), /不能/);
  await assert.rejects(send('approve', { challenge: approval('old\n' + menu, status) }), /审批/);
  await send('deny', { challenge: approval(menu, status) });
  await send('approve', { challenge: approval(menu, status) });
  status = 'working';
  await assert.rejects(send('interrupt', { confirm: 'old' }), /操作不支持/);
  await send('interrupt');
  assert.deepEqual(sent, [
    ['a', 'w1:p1', '你好\n世界'],
    ['--session', 'a', 'agent', 'send-keys', 'w1:p1', 'down', 'enter'],
    ['--session', 'a', 'agent', 'send-keys', 'w1:p1', 'enter'],
    ['--session', 'a', 'agent', 'send-keys', 'w1:p1', 'esc']
  ]);
});
