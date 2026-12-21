import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import QRCode from 'qrcode';

const execute = promisify(execFile);

export function privateTunnel(meta, entries, port) {
  const emptyAcl = acl => Array.isArray(acl) ? acl.length === 0 :
    acl && typeof acl === 'object' && (Object.keys(acl).length === 0 ||
      (Array.isArray(acl.entries) && acl.entries.length === 0));
  if (!meta || !emptyAcl(meta.accessControl) || meta.accessControlEntries?.length ||
      !Array.isArray(entries) || entries.length !== 1) return false;
  const endpoint = entries[0];
  return endpoint.portNumber === port && endpoint.protocol === 'http' &&
    !endpoint.accessControlEntries?.length && (!endpoint.accessControl || emptyAcl(endpoint.accessControl));
}

export async function tunnel(port, name, ready) {
  const args = ['host'];
  if (name) {
    if (!/^[a-zA-Z0-9][\w.-]{1,100}$/.test(name)) throw new Error('隧道名称无效');
    const show = async (...cmd) => JSON.parse((await execute('devtunnel', [...cmd, name, '--json'], { timeout: 15000 })).stdout);
    const { tunnel: meta } = await show('show');
    const ports = await show('port', 'list');
    const entries = Array.isArray(ports) ? ports : ports.ports;
    if (!privateTunnel(meta, entries, port)) {
      throw new Error('持久隧道必须是专用、仅所有者、仅一个匹配端口');
    }
    args.push(name);
  } else args.push('-p', String(port), '--protocol', 'http', '--expiration', '1h');
  args.push('--host-header', 'unchanged', '--origin-header', 'unchanged');
  const proc = spawn('devtunnel', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const close = () => proc.kill();
  process.once('exit', close);
  let previous = '';
  let text = '';
  const read = chunk => {
    text = (text + chunk).slice(-8192);
    const origin = text.match(new RegExp(`https://[a-z0-9-]+-${port}\\.[a-z0-9-]+\\.devtunnels\\.ms(?=[/\\s]|$)`, 'i'))?.[0].toLowerCase();
    if (origin && origin !== previous) {
      previous = origin;
      ready(origin);
      console.log(`私有入口 ${origin}/`);
      QRCode.toString(`${origin}/`, { type: 'terminal', small: true })
        .then(code => console.log(code), () => console.warn('二维码生成失败，请使用上方网址'));
    }
  };
  proc.stdout.on('data', read);
  proc.stderr.on('data', read);
  proc.on('error', () => console.error('无法启动 devtunnel，请检查安装和登录。'));
  proc.once('close', () => {
    process.off('exit', close);
    ready(null);
    console.error('隧道已关闭。请检查 devtunnel user show；本机入口仍可使用。');
  });
}
