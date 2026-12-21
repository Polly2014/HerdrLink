import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { connect } from 'node:net';
import { basename, isAbsolute } from 'node:path';
import { realpathSync, statSync } from 'node:fs';
import { binding, cli, hostEnv, inbox } from '../herdr.js';
import { pendingQuestion, transcript } from '../transcript.js';
import { failure, operationGate } from './access.js';

const kinds = new Set(['claude', 'copilot', 'codex']);
const validName = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
export function agentKind(pane) {
  const name = pane[binding].name?.toLowerCase();
  return ({ 'claude-code': 'claude', 'github-copilot': 'copilot' })[name] ?? name;
}

export function approval(text, status) {
  if (status !== 'blocked' || !text) return;
  const lines = text.trimEnd().split('\n').slice(-18);
  const prompt = lines.findLastIndex(line => /^\s*(?:Do you want to proceed\?|Allow this action\?|Allow this tool call\?)\s*$/i.test(line));
  if (prompt < 0) return;
  const options = lines.slice(prompt + 1).filter(line => line.trim());
  if (!/^[❯›>]\s*1[.)]\s+(?:Yes|Allow once)$/i.test(options[0]?.trim() || '') ||
      !/^2[.)]\s+(?:No|Deny)$/i.test(options[1]?.trim() || '') ||
      options.slice(2).some(line => !/^\s*(?:Esc to cancel|Enter to confirm)/i.test(line))) return;
  return createHash('sha256').update(text).digest('base64url');
}

export function singleChoice(pane, text, chat) {
  const tool = chat?.[pendingQuestion];
  if (!text || pane?.status !== 'blocked' || !pane.reported || agentKind(pane) !== 'claude') return;
  if (tool && (!tool.id || tool.multiSelect !== false || typeof tool.question !== 'string' ||
      !Array.isArray(tool.options))) return;

  const lines = text.trimEnd().split('\n');
  const start = lines.findLastIndex(line => /^\s*[☐□◻]\s+\S/.test(line));
  if (start < 0 || !/^Enter to select\s*·\s*↑\/↓ to navigate\s*·\s*Esc to cancel$/.test(lines.at(-1).trim())) return;
  const rows = [];
  for (let i = start + 1; i < lines.length - 1; i++) {
    const match = /^\s*(❯)?\s*(\d+)\.\s+(.+?)\s*$/.exec(lines[i]);
    if (match) rows.push({ line: i, selected: Boolean(match[1]), number: Number(match[2]), label: match[3] });
  }
  const count = rows.length - 2;
  if (count < 2 || count > 4 || rows.some((row, i) => row.number !== i + 1) ||
      rows.filter(row => row.selected).length !== 1 ||
      rows[count].label !== 'Type something.' || rows[count + 1].label !== 'Chat about this') return;
  const options = rows.slice(0, count);
  const cursor = options.findIndex(row => row.selected);
  const title = lines.slice(start + 1, rows[0].line).join('\n').trim();
  if (cursor < 0 || !title) return;
  const compact = value => value.replace(/\s+/g, '');
  if (tool) {
    if (count !== tool.options.length || compact(title) !== compact(tool.question) ||
        options.some((row, i) => row.label !== tool.options[i]?.label)) return;
  } else {
    const rule = /^─{5,}\s*$/;
    const visible = pane[binding].visible;
    if (!Number.isSafeInteger(pane.sequence) || pane.sequence < 1 || !visible ||
        chat?.messages?.at(-1)?.role !== 'user' || chat.activity?.at(-1)?.status === 'requested' ||
        start < 1 || !rule.test(lines[start - 1]) || !/^ [☐□◻] [^☐□◻]+$/.test(lines[start].trimEnd()) ||
        !visible.trimEnd().endsWith(lines.slice(start - 1).join('\n')) ||
        rows[count + 1].line !== rows[count].line + 2 || !rule.test(lines[rows[count].line + 1]) ||
        lines.slice(rows[count + 1].line + 1, -1).some(line => line.trim()) ||
        options.some(row => /[☐☑☒□◻]|\[[ xX]\]/.test(row.label))) return;
    for (const [i, row] of options.entries()) {
      const description = lines.slice(row.line + 1, rows[i + 1].line);
      if (description.some(line => line.trim() && !/^ {5,}\S/.test(line))) return;
    }
  }
  const challenge = createHash('sha256').update(JSON.stringify([pane.key, pane.sequence, tool?.id, text])).digest('base64url');
  return { challenge, cursor, title: tool?.question ?? title, fromScreen: !tool, options: options.map((row, i) => ({
    ...row, end: rows[i + 1].line
  })) };
}

export async function resolvePane(scope, key, run = cli) {
  const data = await inbox('', run, undefined, scope);
  const pane = data.panes.find(p => p.key === key);
  if (!pane || !kinds.has(agentKind(pane))) throw failure(409, '目标已变化或不是已支持的 Agent');
  return pane;
}

// Keep prompt text out of the OS process list. Never fall back to pane input.
export function prompt(pane, text) {
  return new Promise((ok, reject) => {
    const path = pane[binding].socket;
    if (!path || (process.platform === 'win32' && !path.startsWith('\\\\.\\pipe\\'))) {
      return reject(failure(409, '缺少可验证的本机 Herdr API 地址'));
    }
    const socket = connect(path);
    const id = randomUUID();
    let response = '';
    socket.setEncoding('utf8');
    socket.setTimeout(6000, () => socket.destroy(new Error('timeout')));
    socket.on('connect', () => socket.write(JSON.stringify({
      id, method: 'agent.prompt', params: { target: pane.id, text }
    }) + '\n'));
    socket.on('error', reject);
    socket.on('close', () => reject(new Error('closed before acknowledgment')));
    socket.on('data', chunk => {
      response += chunk;
      if (response.length > 1048576) return socket.destroy(new Error('response too large'));
      if (!response.includes('\n')) return;
      socket.destroy();
      try {
        const reply = JSON.parse(response.split('\n', 1)[0]);
        if (reply.id === id && reply.result && !reply.error) ok();
        else reject(failure(409, 'Herdr 未确认提交，请检查 Agent 前台状态'));
      } catch (error) {
        reject(error);
      }
    });
  });
}

async function newSession(name, run) {
  const sessions = JSON.parse(await run(['session', 'list', '--json'])).sessions;
  if (!validName.test(name) || sessions.some(s => s.name.toLowerCase() === name.toLowerCase())) {
    throw failure(409, '会话名无效或已存在（包括已停止会话）');
  }
  const child = spawn('herdr', ['--session', name, 'server'], {
    stdio: 'ignore', detached: true, windowsHide: true, env: hostEnv()
  });
  await new Promise((ok, fail) => child.once('spawn', ok).once('error', fail));
  child.unref();
  for (let n = 0; n < 25 && child.exitCode === null; n++) {
    await delay(200);
    if (JSON.parse(await run(['session', 'list', '--json'])).sessions.some(s => s.name === name && s.running)) return;
  }
  throw failure(503, '新会话尚未就绪，请在主机核对');
}

export function actions(scope, run = cli, submit = prompt, directories = [], readChat = transcript) {
  const projects = new Map();
  for (const dir of [process.cwd(), ...directories]) {
    if (!isAbsolute(dir) || !statSync(dir).isDirectory()) throw failure(400, '项目必须是已存在的绝对目录');
    const path = realpathSync(dir);
    if (![...projects.values()].includes(path)) projects.set(randomUUID(), path);
  }
  const choices = [...projects].map(([id, path]) => ({ id, label: basename(path) || path }));
  const closed = new Map();
  const locks = new Set();
  const perform = operationGate(locks);
  const answered = new Set();
  const available = () => [...closed].map(([id, { kind, session }]) => ({ id, kind, session }));

  async function launch(session, kind, thread, authorized, placement = {}) {
    const prefix = ['--session', session];
    const args = [];
    if (kind === 'codex') {
      const { stdout: help } = await promisify(execFile)('codex', ['--help'], { timeout: 4000 });
      if (!help.includes('--no-daemon')) throw failure(409, '当前 Codex 不支持独立模式');
      args.push('--no-daemon');
    }
    if (thread) args.push(kind === 'codex' ? 'resume' : '--resume', thread);
    const dir = projects.get(placement.project ?? choices[0].id);
    if (!dir || realpathSync(dir) !== dir) throw failure(409, '项目目录失效，请刷新');
    let command = ['workspace', 'create'];
    if (placement.tabTarget) {
      const list = await inbox('', run, undefined, new Set([session]));
      const target = list.panes.find(p => p.key === placement.tabTarget);
      if (!target?.workspaceId) throw failure(409, '目标工作区已变化，请重新选择');
      command = ['tab', 'create', '--workspace', target.workspaceId];
    }
    if (!authorized()) throw failure(403, '授权已失效');
    const created = JSON.parse(await run([...prefix, ...command, '--no-focus',
      '--cwd', dir, '--label', placement.label || kind])).result.root_pane;
    if (!created?.pane_id || !created.terminal_id) throw failure(409, '无法确认新工作区');
    const target = `${session} / ${created.pane_id}`;
    const start = [...prefix, 'agent', 'start', `hl-${randomUUID().slice(0, 8)}`, '--kind', kind,
      '--pane', created.pane_id, ...(args.length ? ['--', ...args] : [])];
    const deadline = Date.now() + 8000;
    let initialKey;
    for (;;) {
      const list = await inbox('', run, undefined, new Set([session]));
      const pane = list.panes.find(p => p.id === created.pane_id &&
        p[binding].terminal === created.terminal_id && !p[binding].name && !p.reported);
      if (!pane || (initialKey && pane.key !== initialKey) || !authorized()) {
        throw failure(409, `已创建 ${target}，目标或授权已变化，已停止启动。`);
      }
      initialKey = pane.key;
      try {
        await run(start, 35000);
        return { message: `${target} · ${kind} 已启动` };
      } catch (error) {
        let code;
        try {
          code = JSON.parse(error.stderr || error.stdout || '{}')?.error?.code;
        } catch (parseError) {
          if (!(parseError instanceof SyntaxError)) throw parseError;
        }
        // Herdr rejects a busy shell before dispatch. Never replay an uncertain launch.
        if (code !== 'agent_pane_busy') {
          const reason = code === 'timeout' || error.killed ? '启动超时' :
            code === 'agent_not_ready' ? '等待交互' : '启动结果未确认';
          throw failure(409, `已创建 ${target}，${kind} ${reason}。请在主机查看该窗格，不要重复创建。`);
        }
        if (Date.now() >= deadline) {
          throw failure(409, `已创建 ${target}，Shell 仍被占用，未发送启动命令。请在原窗格启动 ${kind}。`);
        }
        await delay(300);
      }
    }
  }

  async function act(body, authorized) {
    const { action, key, id } = body;
    const create = action === 'create' || action === 'resume';
    return perform(id, create ? 'launch' : key, async () => {
      if (!authorized()) throw failure(403, '需要设备授权');
      if (body.label !== undefined && (typeof body.label !== 'string' ||
          body.label.length > 80 || /[\x00-\x1f\x7f]/.test(body.label) || body.label.trim().startsWith('-'))) {
        throw failure(400, '名称限 80 字符，且不能以短横线开头');
      }
      if (action === 'create') {
        const { session, kind, fresh } = body;
        if (!kinds.has(kind) || typeof session !== 'string' || !validName.test(session)) throw failure(400, '无效的会话或 Agent');
        if (body.project !== undefined && !projects.has(body.project)) throw failure(403, '项目目录未授权');
        if (fresh === true) {
          if (body.tabTarget) throw failure(400, '新会话需要新工作区');
          await newSession(session, run);
          scope.add(session);
        }
        if (!scope.has(session)) throw failure(403, '会话未授权');
        return launch(session, kind, null, authorized, { project: body.project, tabTarget: body.tabTarget, label: body.label?.trim() });
      }
      if (action === 'resume') {
        const item = closed.get(key);
        if (!item) throw failure(409, '未找到可恢复的线程');
        const result = await launch(item.session, item.kind, item.thread, authorized);
        closed.delete(key);
        return result;
      }
      const pane = await resolvePane(scope, key, run);
      const { ref } = pane[binding];
      const kind = agentKind(pane);
      const prefix = ['--session', pane.session];
      if (!authorized()) throw failure(409, '控制状态变化，请刷新');
      if (action === 'rename') {
        if (!body.label?.trim()) throw failure(400, '名称不能为空');
        await run([...prefix, 'pane', 'rename', pane.id, body.label.trim()]);
        return { message: '窗格已改名' };
      }
      if (action === 'focus') {
        await run([...prefix, 'agent', 'focus', pane.id]);
        return { message: '已请求主机聚焦该 Agent' };
      }
      if (action === 'close') {
        if (body.confirm !== key) throw failure(400, '请确认关闭目标');
        await run([...prefix, 'pane', 'close', pane.id]);
        if (ref?.kind === 'id' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(ref.value) &&
            [kind, pane[binding].name].includes(ref.agent)) {
          closed.set(randomUUID(), { kind, session: pane.session, thread: ref.value });
        }
        return { message: '已关闭窗格，未删除历史' };
      }
      if (!ref?.value || ![kind, pane[binding].name].includes(ref.agent)) throw failure(409, '无可靠会话标识，拒绝输入');
      if (action === 'reply') {
        if (!['idle', 'done'].includes(pane.status)) throw failure(409, 'Agent 当前不能接收回复');
        if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > 16000 ||
            /[\x00-\x09\x0b-\x1f\x7f]/.test(body.text) || /^\s*\//.test(body.text)) throw failure(400, '请输入普通文本（最多 16000 字符，不含控制键或斜杠命令）');
        await submit(pane, body.text);
      } else if (action === 'interrupt' && pane.status === 'working' && body.confirm === key) {
        await run([...prefix, 'agent', 'send-keys', pane.id, 'esc']);
      } else if (action === 'choose') {
        const current = await inbox(key, run, readChat, scope);
        const target = current.panes.find(p => p.key === key);
        const choice = singleChoice(target, current.output, current.chat);
        const { index } = body;
        if (!authorized() || !choice || body.confirm !== key || body.challenge !== choice.challenge ||
            !Number.isInteger(index) || index < 0 || index >= choice.options.length) {
          throw failure(409, '问题或选项已变化，请重新核对');
        }
        // A late transcript must not allow the same blocked turn to submit twice.
        const call = current.chat[pendingQuestion]?.id;
        const markers = [target.sequence, call].filter(Boolean).map(value => JSON.stringify([key, value]));
        if (markers.some(marker => answered.has(marker))) throw failure(409, '此题已尝试提交，请核对原会话，不要重复选择');
        const distance = index - choice.cursor;
        const arrows = Array(Math.abs(distance)).fill(distance < 0 ? 'up' : 'down');
        for (const marker of markers) answered.add(marker);
        await run([...prefix, 'agent', 'send-keys', pane.id, ...arrows, 'enter']);
      } else if (action === 'approve' || action === 'deny') {
        const current = await inbox(key, run, async () => ({}), scope);
        const fingerprint = approval(current.output, current.panes.find(p => p.key === key)?.status);
        if (!authorized() || !fingerprint || fingerprint !== body.challenge || body.confirm !== key) {
          throw failure(409, '审批已变化或不再可确认');
        }
        await run([...prefix, 'agent', 'send-keys', pane.id, ...(action === 'deny' ? ['down'] : []), 'enter']);
      } else throw failure(409, '操作不支持或状态已变化');
      return { message: '输入已提交，请等待 Agent 响应' };
    });
  }
  return { act, available, locks, choices };
}
