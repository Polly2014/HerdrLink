const $ = s => document.querySelector(s);
const roles = { read: '只读', agent: 'Agent', terminal: '终端授权' };
const keys = { Esc: '\x1b', Tab: '\t', '↑': '\x1b[A', '↓': '\x1b[B', '←': '\x1b[D', '→': '\x1b[C', Enter: '\r' };

export function controls(refresh, onChange) {
  let token = sessionStorage.getItem('hl-device');
  let pane, challenge, watcher, terminal, busy = false;
  let attemptedChoice;
  let retryAfter = 0;
  const drafts = new Map();
  const attempts = new Map();
  const draft = $('#draft');
  const coarse = matchMedia('(pointer: coarse)');
  let composing = false;
  let mode = 'existing';
  let workspaces = [];
  function showKeys() {
    $('#keyboardHint').textContent = coarse.matches ? '回车换行 · 点箭头发送' : 'Enter 发送 · Shift + Enter 换行';
  }
  showKeys();
  coarse.addEventListener('change', showKeys);
  draft.addEventListener('compositionstart', () => { composing = true; });
  draft.addEventListener('compositionend', () => { composing = false; });
  draft.onkeydown = event => {
    if (event.key !== 'Enter' || composing || event.isComposing || event.keyCode === 229) return;
    if (event.shiftKey || event.altKey || (coarse.matches && !event.metaKey && !event.ctrlKey)) return;
    event.preventDefault();
    if (!event.repeat && !$('#send').disabled) $('#reply').requestSubmit();
  };
  function syncSend() {
    $('#send').disabled = busy || !pane?.reported || !['idle', 'done'].includes(pane.status) || !$('#draft').value.trim();
  }
  function fitDraft() {
    const draft = $('#draft');
    draft.style.height = 'auto';
    draft.style.height = `${draft.scrollHeight}px`;
  }
  const headers = () => token ? { 'X-Device': token } : {};
  const settings = $('#alertSettings');
  const toggle = $('#toggleAlerts');
  const testAlert = $('#testAlert');
  const alertState = $('#alertState');
  let alerts;
  let changingAlerts = false;
  const supportsPush = window.isSecureContext && 'serviceWorker' in navigator &&
    'PushManager' in window && 'Notification' in window;
  function showAlerts(current) {
    alerts = current;
    $('#alerts').hidden = !alerts;
    $('#alerts').setAttribute('aria-pressed', String(Boolean(alerts?.enabled)));
    if (!alerts) return settings.close();
    toggle.textContent = alerts.enabled ? '关闭提醒' : '开启提醒';
    testAlert.hidden = !alerts.enabled;
    toggle.disabled = !supportsPush && !alerts.enabled;
    alertState.textContent = !supportsPush
      ? '请用 HTTPS 打开。iPhone 需 iOS 16.4+，在 Safari 添加至主屏幕后从图标进入。'
      : alerts.enabled ? '已开启 · 点击通知后仍需手动确认操作' : '未开启 · 不补发已有等待事项';
  }
  $('#alerts').onclick = () => {
    showAlerts(alerts);
    settings.showModal();
  };
  $('#closeAlerts').onclick = () => settings.close();
  async function changeAlerts(action) {
    const session = token;
    const current = alerts;
    changingAlerts = true;
    toggle.disabled = testAlert.disabled = true;
    try {
      let subscription;
      if (action === 'enable') {
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') throw new Error('通知权限未开启，请在系统设置中允许通知。');
        await navigator.serviceWorker.register('/sw.js');
        const registration = await Promise.race([
          navigator.serviceWorker.ready,
          new Promise((_, reject) => setTimeout(() => reject(new Error('通知服务未就绪，请检查登录状态。')), 15000))
        ]);
        if (session !== token) return;
        const previous = await registration.pushManager.getSubscription();
        if (previous && !await previous.unsubscribe()) throw new Error('无法更新旧订阅，请稍后再试。');
        const bytes = atob(current.publicKey.replace(/-/g, '+').replace(/_/g, '/'));
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true, applicationServerKey: Uint8Array.from(bytes, c => c.charCodeAt(0))
        });
      }
      if (session !== token) return;
      const result = await post('push', { action, subscription });
      if (session !== token) return;
      showAlerts({ ...current, enabled: result.enabled });
      if (action === 'test') alertState.textContent = '推送服务已接收，请检查设备通知。';
      if (action === 'disable' && supportsPush) {
        const registration = await navigator.serviceWorker.getRegistration('/');
        const previous = await registration?.pushManager.getSubscription();
        if (previous) await previous.unsubscribe();
      }
    } catch (error) {
      if (session === token) alertState.textContent = `提醒操作未完成：${error.message}`;
    } finally {
      changingAlerts = false;
      toggle.disabled = testAlert.disabled = false;
      refresh();
    }
  }
  toggle.onclick = () => changeAlerts(alerts.enabled ? 'disable' : 'enable');
  testAlert.onclick = () => changeAlerts('test');
  function notice(text) {
    $('#notice').textContent = text;
    $('#notice').hidden = !text;
  }
  async function post(path, data) {
    const response = await fetch(`/api/${path}`, {
      method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json', 'X-HerdrLink': 'write' },
      body: JSON.stringify(data), signal: AbortSignal.timeout(50000)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    return result;
  }
  function lock() {
    if (!terminal) return;
    const old = terminal;
    terminal = null;
    old.socket?.close();
    old.resize?.disconnect();
    old.term?.dispose();
    $('#raw').close();
    $('#screen').replaceChildren();
  }
  function clear() {
    lock();
    composing = false;
    pane = null;
    $('#draft').value = '';
    $('#composer').hidden = true;
  }
  function reset() {
    showAlerts(null);
    clear();
    watcher?.close();
    token = null;
    sessionStorage.removeItem('hl-device');
    drafts.clear();
    attempts.clear();
    $('#launch').close();
    $('#create').hidden = true;
    $('#leave').hidden = true;
    $('#host').textContent = '未配对';
  }
  function pair(remember = false) {
    reset();
    $('#rememberRow').hidden = !remember;
    $('#remember').checked = false;
    if (!$('#pair').open) $('#pair').showModal();
  }
  function acceptSession(value) {
    token = value;
    sessionStorage.setItem('hl-device', token);
    $('#pair small').textContent = '';
    $('#pair').close();
    refresh();
  }
  let restoring;
  async function restore() {
    if (restoring) return restoring;
    reset();
    restoring = post('restore', {}).then(result => {
      if (result.token) acceptSession(result.token);
      else pair(true);
    }).finally(() => { restoring = null; });
    return restoring;
  }
  $('#pair').oncancel = e => e.preventDefault();
  $('#pair form').onsubmit = async e => {
    e.preventDefault();
    const field = $('#pair input');
    const code = field.value;
    field.value = '';
    try {
      const result = await post('pair', { code, remember: $('#remember').checked });
      acceptSession(result.token);
    } catch (error) {
      $('#pair small').textContent = error.message;
    }
  };
  $('#leave').onclick = async () => {
    lock();
    try {
      await post('leave', {});
    } catch {
      notice('无法确认主机撤销，请在主机检查设备列表。');
      return;
    }
    reset();
    refresh();
  };
  function connect(init, onText, onClose) {
    const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/live`);
    let last = Date.now();
    socket.onopen = () => socket.send(JSON.stringify({ token, ...init }));
    socket.onmessage = event => {
      last = Date.now();
      if (typeof event.data === 'string') onText(event.data);
    };
    const beat = setInterval(() => {
      if (Date.now() - last > 14000) socket.close();
      else if (socket.readyState === WebSocket.OPEN) socket.send('{"type":"ping"}');
    }, 4000);
    socket.onclose = () => {
      clearInterval(beat);
      onClose(socket);
    };
    return socket;
  }
  function update(data, key) {
    const host = data.host;
    if (!changingAlerts && (host?.push?.publicKey !== alerts?.publicKey || host?.push?.enabled !== alerts?.enabled)) {
      showAlerts(host?.push);
    }
    if (!host) {
      if (token) {
        reset();
        $('#host').textContent = '本机只读';
      }
      return;
    }
    $('#host').textContent = `${host.name} · ${roles[host.role]} #${host.id}${host.watch === false ? ' · 轮询' : ''}`;
    $('#leave').textContent = host.remembered ? '忘记设备' : '解绑';
    $('#alertLifetime').textContent = host.remembered
      ? '已记住此设备。主机以相同配置重启后恢复提醒，忘记设备后停止。'
      : '仅本次配对有效。消息由浏览器推送服务转发，退出配对后停止。';
    $('#leave').hidden = false;
    if (host.watch !== false && !watcher && Date.now() > retryAfter) {
      watcher = connect({ type: 'watch' }, () => {
        if (!document.hidden) onChange();
      }, () => { watcher = null; retryAfter = Date.now() + 5000; });
    }
    if (host.role === 'read') return;
    $('#create').hidden = false;
    if (!$('#launch').open) {
      const session = $('#session');
      session.replaceChildren(...host.sessions.map(s => new Option(s, s)));
      workspaces = data.panes.filter(p => p.workspaceId);
      $('#project').replaceChildren(...(data.projects ?? []).map((p, i) =>
        new Option(`${i + 1} · ${p.label}`, p.id)));
      $('#resumeThread').replaceChildren(...data.resume.map(item =>
        new Option(`${item.session} · ${item.kind} · ${item.id.slice(0, 6)}`, item.id)));
    }
    for (const id of drafts.keys()) {
      if (!data.panes.some(p => p.key === id)) {
        drafts.delete(id);
        attempts.delete(id);
      }
    }
    const next = data.panes.find(p => p.key === key);
    if (!next || data.output === null || !next.interactive) return clear();
    const changed = pane?.key !== key;
    if (changed) {
      lock();
      $('#draft').value = drafts.get(key) ?? '';
    }
    pane = next;
    challenge = data.challenge;
    $('#composer').hidden = false;
    if (changed) fitDraft();
    $('#choices').hidden = !challenge || !pane.reported;
    $('#unlock').hidden = host.role !== 'terminal';
    $('#interrupt').disabled = busy || pane.status !== 'working' || !pane.reported;
    syncSend();
    $('#draft').placeholder = !pane.reported ? '会话标识缺失，禁止发送' :
      pane.status === 'blocked' ? '等待确认，可先写下草稿…' : '写下下一步…';
  }
  async function act(action, extra = {}) {
    if (busy) return;
    const key = pane?.key;
    if (action === 'reply' && attempts.get(key) === extra.text &&
        !confirm('上一条相同消息的结果未确认。请先核对原会话，仍要作为新消息发送吗？')) return;
    if (action === 'reply') attempts.set(key, extra.text);
    busy = true;
    $('#send').disabled = true;
    notice(action === 'create' || action === 'resume' ? '正在等待 Shell 和 Agent 就绪…' : '正在提交…');
    try {
      const result = await post('action', { action, id: crypto.randomUUID(), key, ...extra });
      if (action === 'reply') attempts.delete(key);
      if (action === 'reply' && drafts.get(key) === extra.text) {
        drafts.delete(key);
        if (pane?.key === key) {
          $('#draft').value = '';
          fitDraft();
        }
      }
      notice(result.message);
    } catch (error) {
      notice(error.message.startsWith('已创建 ') ? error.message : `请核对原会话，不要自动重试。${error.message}`);
    } finally {
      busy = false;
      refresh();
    }
  }
  $('#draft').oninput = e => {
    if (pane) drafts.set(pane.key, e.target.value);
    fitDraft();
    syncSend();
  };
  $('#reply').onsubmit = e => {
    e.preventDefault();
    if (pane && !$('#send').disabled && $('#draft').value.trim()) act('reply', { text: $('#draft').value });
  };
  function confirmTarget(text) {
    return pane && confirm(`${text}\n${$('#route').textContent}`);
  }
  function choose(key, question, index) {
    if (busy || terminal || pane?.key !== key || pane.status !== 'blocked' || !pane.reported) {
      return notice('当前无法选择，请刷新并核对会话。');
    }
    if (attemptedChoice === question.challenge) return notice('已尝试提交，请先核对原会话。');
    const option = question.options[index];
    const source = question.fromScreen ? '根据当前终端识别，请核对：\n' : '';
    if (!confirmTarget(`${source}${question.title}\n\n确认选择 ${option.number}. ${option.label}？`)) return;
    attemptedChoice = question.challenge;
    act('choose', { confirm: key, challenge: question.challenge, index });
  }
  for (const [selector, action, label] of [
    ['#closePane', 'close', '将终止此窗格内的进程。确认关闭？'],
    ['#interrupt', 'interrupt', '向正在工作的 Agent 发送 Esc？'],
    ['#approve', 'approve', '确认允许终端中当前显示的操作？'],
    ['#deny', 'deny', '拒绝终端中当前显示的操作？']
  ]) {
    $(selector).onclick = () => {
      if (['approve', 'deny'].includes(action) && $('#output').hidden) {
        $('#terminalView').click();
        notice('已切换到终端，请核对完整操作后再次选择。');
        return;
      }
      if (confirmTarget(label)) act(action, { confirm: pane.key, challenge });
    };
  }
  function selectMode(next) {
    mode = next;
    for (const button of document.querySelectorAll('[data-mode]')) {
      button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    }
    $('#sessionLabel').hidden = mode !== 'existing';
    $('#resumeLabel').hidden = mode !== 'resume';
    $('#newLabel').hidden = mode !== 'new';
    $('#newName').disabled = mode !== 'new';
    $('#newName').required = mode === 'new';
    $('#kindLabel').hidden = mode === 'resume';
    $('#projectLabel').hidden = mode === 'resume' || !$('#project').options.length;
    $('#titleLabel').hidden = mode === 'resume';
    updatePlacement();
    const empty = mode === 'resume' && !$('#resumeThread').value;
    $('#launchSubmit').disabled = empty;
    $('#launchSubmit').textContent = { existing: '添加 Agent', new: '创建并启动', resume: '恢复线程' }[mode];
    $('#launchHint').textContent = empty ? '本次服务还没有可恢复的线程。' : {
      existing: '选择新工作区，或在现有工作区中添加 Tab。',
      new: '新建独立 Herdr 会话，名称可用英文字母、数字、短横线和下划线。',
      resume: '在原会话的新工作区中恢复已关闭的 Agent 线程。'
    }[mode];
    if (mode === 'new') $('#newName').focus();
  }
  function updatePlacement() {
    const select = $('#placement');
    select.replaceChildren(new Option('新工作区', ''));
    const seen = new Set();
    for (const p of workspaces) {
      if (p.session !== $('#session').value || seen.has(p.workspaceId)) continue;
      seen.add(p.workspaceId);
      select.add(new Option(`新 Tab · ${p.workspace} (${p.workspaceId})`, p.key));
    }
    $('#placementLabel').hidden = mode !== 'existing' || !seen.size;
  }
  $('#session').onchange = updatePlacement;
  $('#create').onclick = () => {
    if (pane) $('#session').value = pane.session;
    $('#newName').value = '';
    $('#launchTitle').value = '';
    selectMode('existing');
    $('#launch').showModal();
  };
  for (const button of document.querySelectorAll('[data-mode]')) {
    button.onclick = () => selectMode(button.dataset.mode);
  }
  $('#cancel').onclick = () => $('#launch').close();
  $('#launch form').onsubmit = e => {
    e.preventDefault();
    const session = $('#session').value;
    const fresh = mode === 'new';
    if (busy || $('#launchSubmit').disabled) return;
    $('#launch').close();
    if (mode === 'resume') act('resume', { key: $('#resumeThread').value });
    else act('create', {
      session: fresh ? $('#newName').value : session, fresh, kind: $('#kind').value,
      project: $('#project').value || undefined, label: $('#launchTitle').value.trim(),
      tabTarget: fresh ? undefined : $('#placement').value || undefined
    });
  };
  $('#unlock').onclick = async () => {
    if (terminal || !confirmTarget('接管后，键盘输入将直接发往主机，可能执行命令。确认独占此终端？')) return;
    const key = pane.key;
    const active = {};
    terminal = active;
    try {
      const [{ Terminal }, { FitAddon }] = await Promise.all([import('/term.js'), import('/fit.js')]);
      if (terminal !== active) return;
      $('#target').textContent = `已解锁 · ${$('#route').textContent}`;
      $('#raw').showModal();
      const term = active.term = new Terminal({ fontSize: 14, theme: { background: '#101314' }, allowProposedApi: false });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open($('#screen'));
      const socket = active.socket = connect({ type: 'unlock', key, confirm: key }, data => term.write(data), () => {
        if (terminal === active) {
          lock();
          notice('终端已锁定。连接中断、目标变化或其他设备正在使用。');
        }
      });
      const send = msg => {
        if (terminal === active && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
      };
      const resize = () => {
        fit.fit();
        send({ type: 'size', cols: term.cols, rows: term.rows });
      };
      active.resize = new ResizeObserver(resize);
      active.resize.observe($('#screen'));
      socket.addEventListener('open', resize);
      term.onData(data => send({ type: 'input', data }));
      $('#keys').onclick = e => {
        if (e.target.tagName === 'BUTTON') send({ type: 'input', data: keys[e.target.textContent] });
        term.focus();
      };
      term.focus();
    } catch {
      lock();
      notice('无法加载交互终端，请检查安装。');
    }
  };
  $('#screen').addEventListener('paste', e => {
    if (!confirm('将剪贴板内容直接粘贴到主机终端？多行文本可能立即执行。')) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }, true);
  $('#lock').onclick = lock;
  $('#raw').oncancel = lock;
  window.addEventListener('blur', lock);
  window.addEventListener('pagehide', lock);
  document.addEventListener('visibilitychange', () => { if (document.hidden) lock(); });
  async function manage(action, key, label) {
    if (busy || terminal) throw new Error('请先结束当前操作');
    busy = true;
    syncSend();
    try {
      const result = await post('action', { id: crypto.randomUUID(), action, key, label,
        confirm: action === 'close' ? key : undefined });
      notice(result.message);
    } finally {
      busy = false;
      refresh();
    }
  }
  return { headers, pair, restore, update, clear, manage, choose };
}
