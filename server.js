import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { hostname, homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { realpathSync } from 'node:fs';
import { access, failure } from './control/access.js';
import { trustStore, trustSeconds } from './control/trust.js';
import { actions, approval, agentKind, singleChoice } from './control/actions.js';
import { transport, transportSupport } from './control/transport.js';
import { tunnel } from './control/tunnel.js';
import { pushService } from './control/push.js';
import { readFile } from 'node:fs/promises';
import { inbox } from './herdr.js';
import { transcript } from './transcript.js';
import { acceptsLocalRequest, acceptsPairedRequest, fixedTunnelHeaders, loopbackHost, matchesTunnelHost } from './request.js';

const host = '127.0.0.1';
const port = Number(process.env.HERDRLINK_PORT ?? 4317);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('HERDRLINK_PORT 必须是 1 至 65535 的整数');
}
const origin = `http://${host}:${port}`;
const require = createRequire(import.meta.url);
let options;
let remote;
let control, disconnect;
let scope;
let push;
let devices, store;
const cookieName = '__Host-herdrlink';
function setTrustCookie(res, key) {
  res.setHeader('Set-Cookie', `${cookieName}=${key || ''}; Path=/; Max-Age=${key ? trustSeconds : 0}; Secure; HttpOnly; SameSite=Strict`);
}

function revoke(id) {
  disconnect?.(id);
  const removed = devices.revoke(id);
  push?.disable(id);
  return removed;
}
function requestHeaders(req, asset) {
  if (!options?.tunnelName) return req.headers;
  return fixedTunnelHeaders(req.headers, port, remote, req.method, req.url, Boolean(asset));
}
function allowed(req, headers = requestHeaders(req)) {
  return options ? acceptsPairedRequest(headers, origin, remote, req.method, req.url) : acceptsLocalRequest(headers, origin);
}

function entryError(headers, tunnelHost) {
  if (!remote) return 'PENDING';
  if (!tunnelHost) {
    const host = headers.host?.toLowerCase();
    if (!host) return 'HOST-MISSING';
    if (loopbackHost(host, port)) {
      if (headers.origin === undefined) return 'HOST-LOCAL';
      return headers.origin === 'null' ? 'ORIGIN-NULL' : 'ORIGIN';
    }
    return /^(localhost|127\.0\.0\.1):\d+$/.test(host) ? 'HOST-LOCAL-PORT' : 'HOST-OTHER';
  }
  if (headers.origin === 'null') return 'ORIGIN-NULL';
  if (headers.origin !== undefined && headers.origin !== remote) return 'ORIGIN';
  return 'FETCH-SITE';
}

function rejectEntry(res, headers, tunnelHost) {
  const reason = entryError(headers, tunnelHost);
  const retry = tunnelHost || (remote && options.tunnelName && loopbackHost(headers.host, port))
    ? '<p>请确认这是主机显示的私有网址，再点下面的链接。</p><a href="/">重新打开首页</a>'
    : '<p>请等主机显示私有入口后，在 Safari 打开主机显示的最新网址。</p>';
  res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
<html lang="zh-CN"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>HerdrLink · 403</title>
<style>body{color-scheme:light dark;font:17px/1.6 system-ui;margin:10vh auto;padding:24px;max-width:32em}a{display:inline-block;padding:12px 0}</style>
<h2>HerdrLink · 入口验证失败</h2><code>403 · ${reason}</code>${retry}</html>`);
}

async function body(req) {
  if (req.headers['content-type'] !== 'application/json') throw failure(415, '请求格式不支持');
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 65536) throw failure(413, '请求过长');
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString());
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  throw failure(400, '请求无效');
}

const assets = new Map([
  ['/', ['web/index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['web/app.js', 'text/javascript; charset=utf-8']],
  ['/sw.js', ['web/sw.js', 'text/javascript; charset=utf-8']],
  ['/controls.js', ['web/controls.js', 'text/javascript; charset=utf-8']],
  ['/mobile.js', ['web/mobile.js', 'text/javascript; charset=utf-8']],
  ['/term.js', [pathToFileURL(require.resolve('@xterm/xterm').replace(/\.js$/, '.mjs')), 'text/javascript']],
  ['/fit.js', [pathToFileURL(require.resolve('@xterm/addon-fit').replace(/\.js$/, '.mjs')), 'text/javascript']],
  ['/term.css', [pathToFileURL(require.resolve('@xterm/xterm/css/xterm.css')), 'text/css']],
  ['/style.css', ['web/style.css', 'text/css']],
  ['/manifest.webmanifest', ['web/manifest.webmanifest', 'application/manifest+json']],
  ['/marks/ridge-h.svg', ['prototypes/marks/ridge-h.svg', 'image/svg+xml']],
  ['/icons/favicon.ico', ['prototypes/icons/favicon.ico', 'image/x-icon']]
]);
for (const name of ['dawn', 'day', 'dusk', 'night']) {
  assets.set(`/sky/${name}.webp`, [`prototypes/sky/${name}.webp`, 'image/webp']);
}
for (const name of ['icon-192', 'icon-512', 'maskable-512', 'apple-touch-icon']) {
  assets.set(`/icons/${name}.png`, [`prototypes/icons/${name}.png`, 'image/png']);
}

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  const entry = options?.tunnel && req.method === 'GET' && (req.url === '/' || req.url.startsWith('/?'));
  const asset = req.method === 'GET' && assets.get(entry ? '/' : req.url);
  const headers = requestHeaders(req, asset);
  const tunnelHost = matchesTunnelHost(headers.host, remote);
  if (!allowed(req, headers)) {
    if (entry) return rejectEntry(res, headers, tunnelHost);
    if (req.url === '/api/inbox' && options?.tunnelName) {
      return res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' })
        .end(JSON.stringify({ error: `403 · ${entryError(headers, tunnelHost)}` }));
    }
    return res.writeHead(403).end();
  }
  const token = headers['x-device'];
  const device = options && devices.lookup(token);
  const canRemember = Boolean(store && tunnelHost);
  if (options && req.method === 'POST' && ['/api/pair', '/api/restore', '/api/action', '/api/leave', '/api/push'].includes(req.url)) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    // allowed(req) already matched the origin to this specific host.
    if (headers['x-herdrlink'] !== 'write' || !headers.origin) return res.writeHead(403).end('{}');
    try {
      const data = await body(req);
      if (req.url === '/api/restore') {
        if (!canRemember || headers.origin !== remote) throw failure(403, '当前入口不支持记住设备');
        const cookie = headers.cookie?.split(/;\s*/).find(value => value.startsWith(`${cookieName}=`));
        const restored = devices.restore(cookie?.slice(cookieName.length + 1), remote);
        if (cookie && !restored) setTrustCookie(res, null);
        return res.end(JSON.stringify({ token: restored?.token ?? null }));
      }
      if (req.url === '/api/pair') {
        if (data.remember && (!canRemember || headers.origin !== remote)) throw failure(403, '请使用固定私有入口配对');
        const paired = devices.pair(data.code, data.remember === true ? remote : undefined);
        if (!paired) throw failure(401, '配对码无效或已过期，请在主机申请新码');
        if (paired.rememberKey) setTrustCookie(res, paired.rememberKey);
        console.log(`设备 ${paired.id} 已配对 · ${paired.role}`);
        return res.end(JSON.stringify({ token: paired.token }));
      }
      if (req.url === '/api/leave') {
        if (!device) throw failure(401, '设备已失效，请在主机确认撤销');
        revoke(device.id);
        if (canRemember) setTrustCookie(res, null);
        return res.end('{}');
      }
      if (req.url === '/api/push') {
        if (!push || !device || devices.lookup(token) !== device) throw failure(403, '提醒未启用或设备已失效');
        if (data.action === 'enable') {
          const initial = await inbox('', undefined, undefined, scope);
          if (devices.lookup(token) !== device) throw failure(403, '设备已失效');
          push.enable(device, data.subscription, initial.panes);
        }
        else if (data.action === 'disable') push.disable(device.id);
        else if (data.action === 'test') await push.test(device);
        else throw failure(400, '未知提醒操作');
        return res.end(JSON.stringify({ enabled: push.enabled(device) }));
      }
      if (!options.control || !device || device.role === 'read') throw failure(403, '当前设备没有操作权限');
      const result = await control.act(data, () => devices.lookup(token) === device);
      return res.end(JSON.stringify(result));
    } catch (error) {
      const status = error.status || 502;
      const message = error.status ? error.message : req.url === '/api/push'
        ? '无法确认提醒设置，请检查主机状态' : '操作未确认，请检查原会话，不要自动重发';
      return res.writeHead(status).end(JSON.stringify({ error: message }));
    }
  }
  if (req.method !== 'GET') return res.writeHead(405, { Allow: 'GET' }).end();
  if (req.url === '/api/inbox') {
    if (headers['x-herdrlink'] !== 'read') return res.writeHead(403).end();
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (options && !device) return res.writeHead(401).end(JSON.stringify({ pair: true, remember: canRemember }));
    const page = headers['x-history-page'] ?? '1';
    if (!/^[1-5]$/.test(page)) {
      return res.writeHead(400).end(JSON.stringify({ error: '历史页数应为 1 至 5' }));
    }
    try {
      const readChat = (name, ref) => transcript(name, ref, process.env, Number(page) * 80);
      const result = await inbox(headers['x-terminal'], undefined, readChat, scope);
      if (options) {
        if (!devices.lookup(token)) return res.writeHead(401).end(JSON.stringify({ pair: true, remember: canRemember }));
        const pane = result.panes.find(p => p.key === headers['x-terminal']);
        result.host = { name: hostname(), role: device.role, id: device.id, remembered: device.remembered,
          sessions: [...scope], watch: Boolean(disconnect) };
        if (push) result.host.push = { publicKey: push.publicKey, enabled: push.enabled(device) };
        if (device.role !== 'read') {
          for (const item of result.panes) item.interactive = ['claude', 'copilot', 'codex'].includes(agentKind(item));
          result.resume = control.available();
          result.projects = control.choices;
          result.challenge = approval(result.output, pane?.status);
          result.question = singleChoice(pane, result.output, result.chat);
        }
      }
      res.end(JSON.stringify(result));
    } catch (error) {
      const message = error.code === 'ENOENT' ? '找不到 herdr，请检查 PATH。' : '无法列出 Herdr 会话，请检查 CLI 版本及运行状态。';
      res.writeHead(503).end(JSON.stringify({ error: message }));
    }
    return;
  }
  if (!asset) return res.writeHead(404).end();
  try {
    const body = await readFile(new URL(asset[0], import.meta.url));
    res.writeHead(200, { 'Content-Type': asset[1] }).end(body);
  } catch (error) {
    console.error('缺少页面资源', asset[0], error.code);
    res.writeHead(500).end('Asset unavailable');
  }
}).on('error', error => {
  if (error.code !== 'EADDRINUSE') throw error;
  console.error(`端口 ${port} 已被占用。请先确认已有服务，或用 HERDRLINK_PORT 指定其他端口。`);
  process.exitCode = 1;
});

export function start(openBrowser, settings) {
  options = settings;
  const support = options && transportSupport(options.terminal);
  if (support?.issue) {
    if (options.terminal) {
      console.error(`无法启用 --terminal：${support.issue}。请安装可选依赖或去掉 --terminal。`);
      process.exitCode = 1;
      return;
    }
    console.warn(`${support.issue}，使用 HTTP 轮询刷新；终端接管不可用。`);
  }
  const projects = process.env.HERDRLINK_PROJECTS ? process.env.HERDRLINK_PROJECTS.split(delimiter).filter(Boolean) : [];
  if (options?.remember) {
    if (!options.tunnel || !options.tunnelName) throw new Error('记住设备需要固定私有入口');
    const dir = process.platform === 'win32' ? join(process.env.LOCALAPPDATA, 'HerdrLink', 'trusted') : join(homedir(), '.herdrlink');
    store = trustStore(dir, options.tunnelName, port, options.name, [process.cwd(), ...projects].map(p => realpathSync(p)));
  }
  devices = access(Date.now, store, options?.control);
  if (options?.push) push = pushService(devices, process.env.HERDRLINK_PUSH_CONTACT, undefined, store);
  server.listen(port, host, () => {
    console.log(`HerdrLink · ${options ? '配对模式' : '本机只读'}  ${origin}`);
    if (options) {
      scope = new Set([options.name]);
      if (push) {
        // Keep watching when iOS suspends the page, without reading terminal contents.
        const poll = async () => {
          try {
            if (push.active()) {
              const data = await inbox('', undefined, undefined, scope);
              await push.observe(data);
            }
          } catch {
            console.warn('无法检查等待状态，稍后重试。');
          } finally {
            if (server.listening) setTimeout(poll, 3000).unref();
          }
        };
        poll();
      }
      control = actions(scope, undefined, undefined, options.control ? projects : []);
      if (support.ws) disconnect = transport(server, allowed, devices, scope, control.locks, support);
      const roles = ['read'];
      if (options.control) roles.push('agent');
      if (options.terminal) roles.push('terminal');
      const invite = role => console.log(`${role} 一次性配对码（2 分钟）：${devices.invite(role)}`);
      console.log(`授权范围：${options.name} · 新工作区目录：${process.cwd()}`);
      console.log(`输入 ${roles.join(' / ')} 签发对应权限新码；list 列出设备；revoke 数字 撤销。`);
      if (store) console.log('固定入口支持记住设备 30 天 · 仅限只读和 Agent，list 查看有效期。');
      if (options.terminal) console.warn('terminal 设备可接管 Agent 终端，等同本机用户权限！');
      invite('read');
      const consoleInput = createInterface({ input: process.stdin });
      consoleInput.on('line', line => {
        if (roles.includes(line.trim())) invite(line.trim());
        else if (line === 'list') console.table(devices.list());
        else if (/^revoke \d+$/.test(line)) {
          const id = Number(line.split(' ')[1]);
          console.log(revoke(id) ? '已撤销' : '设备不存在');
        } else console.warn('未知命令或超出授权范围');
      });
      consoleInput.on('close', () => process.exit(0));
      if (options.tunnel) tunnel(port, options.tunnelName, url => {
        remote = url;
        if (store && push) push.restore(url);
      })
        .catch(() => console.error('私有隧道未启动，请检查名称、端口与访问控制。'));
    }
    if (process.platform === 'win32' && openBrowser) {
      execFile('rundll32.exe', ['url.dll,FileProtocolHandler', `${origin}/`], error => {
        if (error) console.error(`无法自动打开浏览器，请手动访问 ${origin}/`);
      });
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  start(process.argv.includes('--open'));
}
