import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pendingQuestion, transcript } from '../transcript.js';

async function fixture(t, agent) {
  const root = await mkdtemp(join(tmpdir(), 'herdrlink-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { CODEX_HOME: root, CLAUDE_CONFIG_DIR: root, COPILOT_HOME: root };
  return {
    async write(file, rows, tail = '') {
      const path = join(root, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n' + tail);
      return path;
    },
    read: (value = 'abc', kind = 'id', limit) => transcript(agent, { agent, kind, value }, env, limit)
  };
}

test('history pages expand the same tail, stopping at 400 messages', async t => {
  const { write, read } = await fixture(t, 'copilot');
  await write('session-state/abc/events.jsonl', Array.from({ length: 405 }, (_, i) => ({
    type: 'assistant.message', data: { content: `Message ${i}` }
  })));
  const first = await read();
  assert.equal(first.earlier, true);
  assert.equal(first.skipped, 325);
  assert.equal(first.messages.length, 80);
  const second = await read('abc', 'id', 160);
  assert.deepEqual(second.messages.slice(80), first.messages);
  const last = await read('abc', 'id', 400);
  assert.equal(last.messages.length, 400);
  assert.equal(last.messages[0].text, 'Message 5');
  assert.ok(last.limited && !last.earlier);
  await assert.rejects(read('abc', 'id', 800), RangeError);
});

test('Codex: exact rollout, no event duplicates, hidden reasoning or partial final line', async t => {
  const { read, write } = await fixture(t, 'codex');
  const file = 'rollout-2026-12-20T10-00-00-abc.jsonl';
  const rows = [
    { type: 'session_meta', payload: { id: 'abc' } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'hello' } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello' }] } },
    { type: 'response_item', payload: { type: 'reasoning', text: 'private' } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '你好' }] } }
  ];
  await write(`sessions/2026/12/20/${file}`, rows, '{"type":');
  assert.deepEqual((await read()).messages, [{ role: 'user', text: 'hello' }, { role: 'assistant', text: '你好' }]);
  await write(`sessions/2026/12/21/${file}`, rows);
  assert.match((await read()).reason, /多份/);
});

test('Claude: explicit path and ID agree; tool output and thinking stay out of the conversation', async t => {
  const { read, write } = await fixture(t, 'claude');
  const path = await write('projects/project/abc.jsonl', [
    { type: 'user', sessionId: 'abc', message: { role: 'user', content: 'test' } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'private' }] } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking' }, { type: 'text', text: 'reply' }] } }
  ]);
  assert.deepEqual((await read(path, 'path')).messages, [{ role: 'user', text: 'test' }, { role: 'assistant', text: 'reply' }]);
  assert.deepEqual(await read(), await read(path, 'path'));
  assert.ok((await read(join(dirname(path), '..', '..', 'abc.jsonl'), 'path')).reason);
});

test('a large Codex rollout keeps recent messages but still verifies its header', async t => {
  const { read, write } = await fixture(t, 'codex');
  const path = 'sessions/2026/12/20/rollout-2026-12-20T10-00-00-abc.jsonl';
  const rows = [
    { type: 'session_meta', payload: { id: 'other' } },
    { type: 'event_msg', payload: { padding: 'x'.repeat(2 * 1024 * 1024) } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: 'recent' } }
  ];
  await write(path, rows);
  assert.match((await read()).reason, /头部/);
  rows[0].payload.id = 'abc';
  await write(path, rows);
  assert.deepEqual(await read(), { messages: [{ role: 'assistant', text: 'recent' }], limited: true });
});

test('Copilot: only visible content, not injected memory or tool events; rejects conflicting identity', async t => {
  const { read, write } = await fixture(t, 'github-copilot');
  const file = 'session-state/abc/events.jsonl';
  const rows = [
    { type: 'user.message', data: { source: 'memory', content: 'hidden' } },
    { type: 'user.message', data: { content: 'question' } },
    { type: 'tool.execution_complete', data: { content: 'private' } },
    { type: 'assistant.message', data: { content: 'answer', reasoningText: 'hidden' } }
  ];
  await write(file, rows);
  assert.deepEqual((await read()).messages, [{ role: 'user', text: 'question' }, { role: 'assistant', text: 'answer' }]);
  await write(file, [{ type: 'session.start', data: { sessionId: 'different' } }, ...rows]);
  assert.match((await read()).reason, /不一致/);
});

test('Claude: parallel tools match by ID even when results arrive in reverse order', async t => {
  const { read, write } = await fixture(t, 'claude');
  await write('projects/project/abc.jsonl', [
    { type: 'assistant', message: { role: 'assistant', content: [
      { type: 'text', text: 'Checking' },
      { type: 'tool_use', id: 'call-a', name: 'Read', input: { path: 'private' } },
      { type: 'tool_use', id: 'call-b', name: 'Edit', input: { text: 'private' } }
    ] } },
    { type: 'user', message: { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'call-b', is_error: true, content: 'private' },
      { type: 'tool_result', tool_use_id: 'call-a', content: 'private' }
    ] } },
    { type: 'assistant', isSidechain: true, message: { content: [{ type: 'tool_use', id: 'c', name: 'hidden' }] } }
  ]);
  assert.deepEqual(await read(), {
    messages: [{ role: 'assistant', text: 'Checking' }], limited: false,
    activity: [{ name: 'Read', status: 'completed' }, { name: 'Edit', status: 'error' }]
  });

});

test('Claude question identity stays server-side and expires with its tool result', async t => {
  const { read, write } = await fixture(t, 'claude');
  const path = 'projects/project/abc.jsonl';
  const ask = { type: 'assistant', message: { role: 'assistant', content: [{
    type: 'tool_use', id: 'private-call', name: 'AskUserQuestion',
    input: { questions: [{ question: 'private-question', multiSelect: false,
      options: [{ label: 'A' }, { label: 'B' }] }] }
  }] } };
  await write(path, [ask]);
  const chat = await read();
  assert.equal(chat[pendingQuestion].id, 'private-call');
  assert.ok(!JSON.stringify(chat).includes('private'));
  await write(path, [ask, { type: 'user', message: { role: 'user', content: [
    { type: 'tool_result', tool_use_id: 'private-call' }
  ] } }]);
  assert.equal((await read())[pendingQuestion], undefined);
});

test('Copilot: tool-only records deduplicate starts and never expose arguments or results', async t => {
  const { read, write } = await fixture(t, 'copilot');
  await write('session-state/abc/events.jsonl', [
    { type: 'assistant.message', data: { toolRequests: [
      { toolCallId: 'first', name: 'view', arguments: 'private' },
      { toolCallId: 'second', name: 'edit' },
      { toolCallId: 'third', name: 'grep' }
    ] } },
    { type: 'tool.execution_start', data: { toolCallId: 'first', toolName: 'view' } },
    { type: 'tool.execution_start', data: { toolCallId: 'second', toolName: 'edit' } },
    { type: 'tool.execution_complete', data: { toolCallId: 'first', success: false, result: 'private' } }
  ]);
  const result = await read();
  assert.ok(result.reason);
  assert.deepEqual(result.activity, [
    { name: 'view', status: 'error' }, { name: 'edit', status: 'started' }, { name: 'grep', status: 'requested' }
  ]);
});
