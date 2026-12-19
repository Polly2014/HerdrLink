#!/usr/bin/env node
import { createRequire } from 'node:module';

const command = process.argv[2] ?? 'start';
if (Number(process.versions.node.split('.')[0]) < 20) {
  console.error('HerdrLink requires Node.js 20 or later.');
  process.exitCode = 1;
} else if (process.argv.length > 3 || !['start', 'doctor', '--help', '--version'].includes(command)) {
  console.error('Usage: herdrlink [start | doctor | --help | --version]');
  process.exitCode = 1;
} else if (command === '--version') {
  console.log(createRequire(import.meta.url)('./package.json').version);
} else if (command === '--help') {
  console.log('herdrlink        启动本机只读工作台\nherdrlink doctor 检查 Herdr 和 Agent 集成');
} else {
  await import('./doctor.js');
  if (command === 'start' && !process.exitCode) {
    const { start } = await import('./server.js');
    start(true);
  }
}
