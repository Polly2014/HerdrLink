import { cli, inbox } from './herdr.js';
import { transportSupport } from './control/transport.js';

const support = transportSupport(true);
console.log(`刷新：${support.ws ? 'WebSocket + HTTP 轮询' : 'HTTP 轮询'} · 终端接管：${support.issue ?? '依赖就绪'}`);
try {
  const [version, integrations, data] = await Promise.all([
    cli(['--version']), cli(['integration', 'status']), inbox()
  ]);
  console.log(`Node ${process.version} · ${version.trim()}`);
  console.log(`${data.sessions} 个运行中会话，${data.panes.length} 个可见终端`);
  for (const name of ['claude', 'copilot', 'codex']) {
    const line = integrations.split(/\r?\n/).find(s => s.startsWith(`${name}:`));
    const current = line?.startsWith(`${name}: current`);
    const panes = data.panes.filter(p => p.agent.toLowerCase().includes(name));
    const reported = panes.filter(p => p.reported).length;
    console.log(`${name} · ${current ? '集成已就绪' : '请检查 herdr integration status'} · ` +
      (panes.length ? `${reported}/${panes.length} 个终端已上报标识` : '暂无运行中的窗格'));
    if (!current || reported < panes.length) {
      console.warn(`  请核对 ${name} 的 SessionStart Hook；已启动的旧窗格可能不会补报。`);
      if (name === 'codex') console.warn('  共享 Daemon 可能缺失终端标识。仅在支持时使用 codex --no-daemon。');
    }
  }
  if (data.errors.length) {
    console.error(`${data.errors.length} 个会话无法读取快照。`);
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error.code === 'ENOENT' ? '找不到 herdr，请检查 PATH。' :
    '诊断失败，请检查 herdr --version、herdr integration status 和 herdr session list --json。');
  process.exitCode = 1;
}
