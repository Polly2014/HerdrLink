import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { inbox } from './herdr.js';
import { transcript } from './transcript.js';
import { acceptsLocalRequest } from './request.js';

const host = '127.0.0.1';
const port = Number(process.env.HERDRLINK_PORT ?? 4317);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('HERDRLINK_PORT 必须是 1 至 65535 的整数');
}
const origin = `http://${host}:${port}`;
const assets = new Map([
  ['/', ['web/index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['web/app.js', 'text/javascript; charset=utf-8']],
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
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  const { headers } = req;
  if (!acceptsLocalRequest(headers, origin)) {
    return res.writeHead(403).end();
  }
  if (req.method !== 'GET') return res.writeHead(405, { Allow: 'GET' }).end();
  if (req.url === '/api/inbox') {
    if (headers['x-herdrlink'] !== 'read') return res.writeHead(403).end();
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const page = headers['x-history-page'] ?? '1';
    if (!/^[1-5]$/.test(page)) {
      return res.writeHead(400).end(JSON.stringify({ error: '历史页数应为 1 至 5' }));
    }
    try {
      const readChat = (name, ref) => transcript(name, ref, process.env, Number(page) * 80);
      res.end(JSON.stringify(await inbox(headers['x-terminal'], undefined, readChat)));
    } catch (error) {
      const message = error.code === 'ENOENT' ? '找不到 herdr，请检查 PATH。' : '无法列出 Herdr 会话，请检查 CLI 版本及运行状态。';
      res.writeHead(503).end(JSON.stringify({ error: message }));
    }
    return;
  }
  const asset = assets.get(req.url);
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

export function start(openBrowser) {
  server.listen(port, host, () => {
    console.log(`HerdrLink · 本机只读  ${origin}`);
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
