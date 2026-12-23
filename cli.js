#!/usr/bin/env node
import { createRequire } from 'node:module';

const command = process.argv[2] ?? 'start';
if (Number(process.versions.node.split('.')[0]) < 20) {
  console.error('HerdrLink requires Node.js 20 or later.');
  process.exitCode = 1;
} else if (!['start', 'doctor', '--help', '--version', 'serve'].includes(command) ||
           (command !== 'serve' && process.argv.length > 3)) {
  console.error('Usage: herdrlink [start | serve | doctor | --help | --version]');
  process.exitCode = 1;
} else if (command === '--version') {
  console.log(createRequire(import.meta.url)('./package.json').version);
} else if (command === '--help') {
  console.log(`herdrlink        本机只读
herdrlink doctor 检查集成及可选依赖
herdrlink serve SESSION [--control] [--terminal] [--push] [--tunnel [NAME]] [--remember]
--terminal 需要 --control、ws 和 @lydell/node-pty。无 ws 时普通会话使用 HTTP 轮询。
--remember 仅可用于 --tunnel NAME，允许手机自行选择记住 30 天，不保存终端权限。
--push 需要 HERDRLINK_PUSH_CONTACT=mailto:联系邮箱。仅从可信项目目录启动。终端控制等同于以本机用户执行命令。`);
} else if (command === 'serve') {
  const [name, ...options] = process.argv.slice(3);
  const index = options.indexOf('--tunnel');
  const tunnelName = index >= 0 && !options[index + 1]?.startsWith('--') ? options[index + 1] : undefined;
  if (tunnelName) options.splice(index + 1, 1);
  const remember = options.includes('--remember');
  if (remember && !tunnelName) {
    console.error('--remember 需要预先配置的专用私有入口：--tunnel NAME');
    process.exitCode = 1;
  } else if (!name || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(name) ||
      options.some(s => !['--control', '--terminal', '--tunnel', '--push', '--remember'].includes(s)) ||
      (options.includes('--terminal') && !options.includes('--control')) || !process.stdin.isTTY) {
    console.error('请在交互终端执行 herdrlink serve SESSION [--control] [--terminal] [--push] [--tunnel [NAME]] [--remember]');
    process.exitCode = 1;
  } else {
    const { start } = await import('./server.js');
    start(false, { name, tunnelName, remember, tunnel: index >= 0, push: options.includes('--push'), control: options.includes('--control'), terminal: options.includes('--terminal') });
  }
} else {
  await import('./doctor.js');
  if (command === 'start' && !process.exitCode) {
    const { start } = await import('./server.js');
    start(true);
  }
}
