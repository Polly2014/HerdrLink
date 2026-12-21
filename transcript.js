import { open, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const maxBytes = 2 * 1024 * 1024;
// Never serialize raw tool arguments or call IDs into the inbox.
export const pendingQuestion = Symbol('pending Claude question');
const validId = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const providers = new Map([
  ['codex', 'codex'], ['openai-codex', 'codex'],
  ['claude', 'claude'], ['claude-code', 'claude'],
  ['copilot', 'copilot'], ['github-copilot', 'copilot'], ['copilot-cli', 'copilot'], ['ghcs', 'copilot']
]);

function provider(name) {
  return typeof name === 'string' ? providers.get(name.toLowerCase().replace(/[\s_]+/g, '-')) : undefined;
}

function rootFor(agent, env) {
  if (agent === 'codex') return join(env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');
  if (agent === 'claude') return join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
  return join(env.COPILOT_HOME || join(homedir(), '.copilot'), 'session-state');
}

function inside(root, path) {
  const local = relative(root, path);
  return local !== '..' && !local.startsWith(`..${sep}`) && !isAbsolute(local);
}

function fileId(agent, path) {
  const file = basename(path);
  if (agent === 'copilot') return file === 'events.jsonl' ? basename(dirname(path)) : null;
  if (agent === 'claude') return /^(.+)\.jsonl$/.exec(file)?.[1];
  return /^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-(.+)\.jsonl$/.exec(file)?.[1];
}

async function candidates(agent, root, id) {
  if (agent === 'copilot') return [join(root, id, 'events.jsonl')];
  // Only walk the provider's known directory levels, never project trees or subagents.
  const levels = agent === 'claude' ? [/.+/] : [/^\d{4}$/, /^\d\d$/, /^\d\d$/];
  const matches = [];
  async function visit(dir, depth) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (depth < levels.length && entry.isDirectory() && levels[depth].test(entry.name)) {
        await visit(path, depth + 1);
      } else if (depth === levels.length && entry.isFile() && fileId(agent, path) === id) {
        matches.push(path);
      }
      if (matches.length > 1) return;
    }
  }
  await visit(root, 0);
  return matches;
}

function visibleMessage(agent, entry) {
  if (agent === 'copilot') {
    if (entry.data?.source === 'memory') return;
    if (entry.type !== 'user.message' && entry.type !== 'assistant.message') return;
    return { role: entry.type.split('.')[0], text: entry.data?.content };
  }
  const codex = agent === 'codex';
  if (codex && (entry.type !== 'response_item' || entry.payload?.type !== 'message')) return;
  if (!codex && (entry.isMeta || entry.isSidechain || !['user', 'assistant'].includes(entry.type))) return;
  const message = codex ? entry.payload : entry.message;
  const role = message?.role;
  if (!['user', 'assistant'].includes(role) || (!codex && role !== entry.type)) return;
  const type = codex ? (role === 'user' ? 'input_text' : 'output_text') : 'text';
  const text = Array.isArray(message.content)
    ? message.content.filter(part => part?.type === type && typeof part.text === 'string')
      .map(part => part.text).join('\n')
    : message.content;
  return { role, text };
}

function recordedId(agent, entry) {
  if (agent === 'claude') return entry.sessionId;
  if (agent === 'codex' && entry.type === 'session_meta') return entry.payload?.id;
  if (agent === 'copilot' && entry.type === 'session.start') return entry.data?.sessionId;
}

function collectActivity(calls, agent, entry) {
  // Keep only the display name and observed lifecycle. IDs stay inside the reader.
  function start(id, name, status) {
    if (typeof id !== 'string' || !id || typeof name !== 'string' || !name) return;
    const previous = calls.get(id);
    if (!previous || (previous.status === 'requested' && status === 'started')) {
      calls.set(id, { name: name.slice(0, 96), status });
    }
  }
  function finish(id, status) {
    const call = calls.get(id);
    if (call) call.status = status;
  }

  if (agent === 'claude') {
    if (entry.isSidechain || entry.isMeta || !Array.isArray(entry.message?.content)) return;
    for (const part of entry.message.content) {
      if (entry.type === 'assistant' && part?.type === 'tool_use') {
        start(part.id, part.name, 'requested');
        const questions = part.input?.questions;
        if (part.name === 'AskUserQuestion' && calls.has(part.id) &&
            Array.isArray(questions) && questions.length === 1) {
          const question = questions[0];
          calls.get(part.id)[pendingQuestion] = {
            id: part.id, question: question?.question, multiSelect: question?.multiSelect, options: question?.options
          };
        }
      } else if (entry.type === 'user' && part?.type === 'tool_result') {
        finish(part.tool_use_id, part.is_error === true ? 'error' : 'completed');
      }
    }
  } else if (agent === 'copilot') {
    const data = entry.data;
    if (!data || data.source === 'memory') return;
    if (entry.type === 'assistant.message' && Array.isArray(data.toolRequests)) {
      for (const request of data.toolRequests) start(request?.toolCallId, request?.name, 'requested');
    } else if (entry.type === 'tool.execution_start') {
      start(data.toolCallId, data.toolName, 'started');
    } else if (entry.type === 'tool.execution_complete') {
      finish(data.toolCallId, data.success === false ? 'error' : 'completed');
    }
  }
}

async function readMessages(path, agent, id, limit) {
  if (!(await stat(path)).isFile()) return { reason: '会话记录不是普通文件' };
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    const start = Math.max(0, size - maxBytes);
    // Preserve the session header even when only the recent tail is displayed.
    if (start && agent !== 'claude') {
      const head = Buffer.alloc(256 * 1024);
      const { bytesRead } = await file.read(head, 0, head.length, 0);
      const end = head.subarray(0, bytesRead).indexOf(10);
      if (end < 0) return { reason: '无法核对记录头部' };
      const first = JSON.parse(head.toString('utf8', 0, end));
      if (!first || recordedId(agent, first) !== id) return { reason: '无法核对记录头部' };
    }
    const offset = Math.max(0, start - 1);
    const buffer = Buffer.alloc(size - offset);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
    if (bytesRead !== buffer.length) return { reason: '记录正在变化，稍后重试' };
    const lines = buffer.toString('utf8').split('\n');
    if (start) lines.shift();
    const messages = [];
    const calls = new Map();
    for (const [i, line] of lines.entries()) {
      if (!line.trim()) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch (error) {
        if (error instanceof SyntaxError && i === lines.length - 1) break;
        return { reason: '会话记录格式异常' };
      }
      if (!entry || typeof entry !== 'object') return { reason: '会话记录格式异常' };
      const recorded = recordedId(agent, entry);
      if (recorded && recorded !== id) return { reason: '记录与会话标识不一致' };
      if (agent !== 'codex') collectActivity(calls, agent, entry);
      const message = visibleMessage(agent, entry);
      if (typeof message?.text !== 'string' || !message.text.trim()) continue;
      if (agent === 'codex' && message.role === 'user' &&
          /^\s*(?:<environment_context>|<turn_aborted>|<permissions instructions>|# AGENTS\.md instructions for )/.test(message.text)) continue;
      if (typeof entry.timestamp === 'string') {
        const time = Date.parse(entry.timestamp);
        if (Number.isFinite(time)) message.time = time;
      }
      messages.push(message);
    }
    const result = messages.length
      ? { messages: messages.slice(-limit), limited: start > 0 || messages.length > limit }
      : { reason: '最近记录中暂无可展示的对话' };
    if (messages.length > limit && limit < 400) result.earlier = true;
    if (messages.length > limit) result.skipped = messages.length - limit;
    if (calls.size) {
      result.activity = Array.from(calls.values()).slice(-50);
      const last = result.activity.at(-1);
      if (last.status === 'requested' && last[pendingQuestion]) result[pendingQuestion] = last[pendingQuestion];
    }
    return result;
  } finally {
    await file.close();
  }
}

export async function transcript(name, ref, env = process.env, limit = 80) {
  if (![80, 160, 240, 320, 400].includes(limit)) throw new RangeError('Invalid message limit');
  if (!ref) return { reason: 'Herdr 未上报会话标识' };
  const agent = provider(ref.agent);
  if (!agent) return { reason: '暂不支持此 Agent' };
  if (name && provider(name) !== agent) return { reason: 'Agent 与会话标识不一致' };
  if (!['path', 'id'].includes(ref.kind) || typeof ref.value !== 'string') {
    return { reason: '会话标识无效' };
  }
  const root = resolve(rootFor(agent, env));
  const byPath = ref.kind === 'path';
  if (byPath && (!isAbsolute(ref.value) || !inside(root, ref.value))) {
    return { reason: '记录不在允许的会话目录内' };
  }
  const id = byPath ? fileId(agent, ref.value) : ref.value;
  if (!id || !validId.test(id)) return { reason: '会话标识无效' };
  try {
    const matches = byPath ? [ref.value] : await candidates(agent, root, id);
    if (!matches.length) return { reason: '未找到对应的会话记录' };
    if (matches.length > 1) return { reason: '存在多份同名记录，无法确认' };
    const path = await realpath(matches[0]);
    if (!inside(await realpath(root), path) || fileId(agent, path) !== id) {
      return { reason: '记录路径与会话标识不符' };
    }
    return await readMessages(path, agent, id, limit);
  } catch (error) {
    if (error instanceof SyntaxError) return { reason: '会话记录格式异常' };
    if (error.code === 'ENOENT') return { reason: '未找到对应的会话记录' };
    if (error.code === 'EACCES' || error.code === 'EPERM') return { reason: '无权读取会话记录' };
    if (error.code) return { reason: `会话读取失败（${error.code}）` };
    throw error;
  }
}
