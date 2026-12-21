const $ = selector => document.querySelector(selector);
const controlModule = await import('./controls.js').catch(error => {
  console.error('控制模块不可用', error);
  $('#notice').hidden = false;
  $('#notice').textContent = '控制模块未加载，仅提供只读视图。请重启 HerdrLink 服务后刷新。';
});
const controller = controlModule?.controls(refresh, () => {
  if (!pending) refresh();
});
const sky = $('.sky select');
const reading = $('#reading');
const output = $('#output');
const chat = $('#chat');
const activity = $('#activity');
const historyButton = $('#history');
const stepsButton = $('#showSteps');
const search = $('#search');
const bookmarks = new Map();
const archived = new Set();
const summaries = new Map();
let recent = false;
const mobile = await import('./mobile.js').catch(error => {
  console.error('会话工具未加载', error);
  $('#notice').hidden = false;
  $('#notice').textContent = '会话工具未加载，请构建新版并重启 HerdrLink。';
});
const overlays = mobile?.mobileUI(controller?.manage, archivePane, key => {
  const target = panes.find(p => p.key === key);
  if (!target || archived.has(key)) return;
  search.value = '';
  $('[data-filter="all"]').click();
  const item = [...document.querySelectorAll('.task')].find(button => button.dataset.key === key);
  item?.click();
  item?.scrollIntoView({ block: 'nearest' });
});
const activityLabels = { requested: '已请求', started: '已启动', completed: '已返回', error: '失败' };
let previousActivity;
let preferChat = true;
const earlier = $('#earlier');
let historyPage = 1;
let hasEarlier = false;
let previousMessages = [];
let previousSkipped = 0;
let previousAgent;
let renderedQuestion;
const labels = {
  blocked: '等你回复', working: '进行中', done: '已完成', idle: '空闲', unknown: '状态未知'
};
let panes = [];
let selected = '';
let filter = 'all';
let pending;
let timer;
let lastList;
let disconnected = false;
let attention;

function receiveAttention(key) {
  if (typeof key !== 'string' || !/^[\w-]{43}$/.test(key)) return;
  attention = key;
  selected = '';
  showEmpty('正在核对提醒…');
  refresh();
}

navigator.serviceWorker?.addEventListener('message', event => {
  if (event.source?.scriptURL === `${location.origin}/sw.js` && event.data?.type === 'attention') {
    receiveAttention(event.data.key);
  }
});

function updateSky() {
  const hour = new Date().getHours();
  const auto = sky.value === 'auto';
  const index = auto ? (hour < 5 || hour >= 20 ? 3 : hour < 8 ? 0 : hour < 17 ? 1 : 2) : Number(sky.value);
  document.querySelectorAll('.sky img').forEach((image, i) => image.classList.toggle('current', i === index));
  $('#phase').textContent = sky.options[index + 1].textContent + (auto ? ' · 自动' : ' · 预览');
}

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function archivePane(key) {
  const pane = panes.find(p => p.key === key);
  if (!pane) return;
  archived.add(key);
  sessionStorage.setItem(`hl-archive:${key}`, pane.status);
  if (selected === key) $('#back').click();
  else renderList();
}

$('#switcher').onclick = () => {
  const visible = panes.filter(p => !archived.has(p.key));
  overlays?.switcher(visible.sort(mobile.byRecent), selected);
};
document.addEventListener('keydown', event => {
  if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k' || event.isComposing ||
      document.querySelector('dialog[open]') || !overlays || !panes.length) return;
  event.preventDefault();
  $('#switcher').click();
});
$('#recent').onclick = () => {
  recent = !recent;
  $('#recent').setAttribute('aria-pressed', String(recent));
  $('#recent').textContent = recent ? '按状态分组' : '最近活动 ↓';
  renderList();
};

function renderList() {
  const list = $('#tasks');
  overlays?.reconcile(panes);
  $('#listTools').hidden = !overlays || !panes.length;
  const previous = document.activeElement.dataset.key;
  const query = search.value.trim().toLowerCase();
  const signature = JSON.stringify([panes, filter, query, selected, disconnected, [...archived], recent, Math.floor(Date.now()/60000)]);
  if (signature === lastList) return;
  lastList = signature;
  list.replaceChildren();
  const hidden = panes.filter(p => archived.has(p.key));
  $('#archive').hidden = !hidden.length;
  $('#archive summary').textContent = `已归档 ${hidden.length} · 当前标签页，不停止任务`;
  $('#archived').replaceChildren(...hidden.map(p => {
    const restore = element('button', `移回列表 · ${p.workspace} / ${p.session} / ${p.id}`);
    restore.onclick = () => {
      archived.delete(p.key);
      sessionStorage.removeItem(`hl-archive:${p.key}`);
      search.value = '';
      $('[data-filter="all"]').click();
    };
    return restore;
  }));
  const matches = panes.filter(p => !archived.has(p.key) && [p.workspace, p.session, p.agent, p.label, p.id, p.preview ?? '']
    .some(value => String(value).toLowerCase().includes(query)));
  for (const button of document.querySelectorAll('[data-filter]')) {
    const state = button.dataset.filter;
    const count = state === 'all' ? matches.length : matches.filter(p => p.status === state).length;
    button.replaceChildren(labels[state] ?? '全部', element('span', count));
  }
  const groups = recent ? [[filter, '最近活动']] : Object.entries(labels);
  for (const [status, label] of groups) {
    if (filter !== 'all' && filter !== status) continue;
    const group = matches.filter(p => status === 'all' || p.status === status);
    if (mobile) group.sort(mobile.byRecent);
    if (!group.length) continue;
    const heading = element('h2', `${label}　${group.length}`);
    heading.className = status;
    list.append(heading);
    for (const pane of group) {
      const item = document.createElement('button');
      item.className = 'task';
      item.dataset.key = pane.key;
      item.setAttribute('aria-current', String(selected === pane.key));
      const dot = element('span', '');
      dot.className = `dot ${pane.status}`;
      const title = String(pane.label ?? '').trim();
      const descriptive = title && !/^\d+$/.test(title) &&
        ![pane.workspace, pane.agent, pane.id].some(v => v.toLowerCase() === title.toLowerCase());
      const time = mobile?.formatRelativeTime(pane.activity);
      item.append(dot, element('b', pane.workspace), element('small', time || pane.id));
      if (descriptive || pane.preview) item.append(element('p', pane.preview || title));
      const meta = element('small', `${pane.session}　/　${pane.agent}${time ? ` · ${pane.id}` : ''}${descriptive && pane.preview ? ` · ${title}` : ''}`);
      meta.className = 'meta';
      item.append(meta);
      if (pane.reported === false && /claude|copilot/i.test(pane.agent)) {
        const note = element('small', '仅终端 · 未上报会话标识');
        note.className = 'unreported';
        item.append(note);
      }
      item.onclick = () => openPane(pane.key);
      const row = element('div', '');
      row.className = 'taskRow';
      const manage = Boolean(overlays && controller && pane.interactive);
      const action = element('button', manage ? '•••' : '');
      action.className = manage ? 'managePane' : 'archivePane';
      action.title = manage ? '会话操作' : '归档到列表底部，不终止进程';
      action.setAttribute('aria-label', `${manage ? '管理' : '归档'} ${pane.session} / ${pane.id}`);
      action.onclick = manage ? () => overlays.actions(pane) : () => archivePane(pane.key);
      if (manage) mobile.longPress(item, action.onclick);
      row.append(item, action);
      list.append(row);
      if (previous === pane.key) item.focus({ preventScroll: true });
    }
  }
  if (!disconnected && !list.childElementCount) {
    list.append(element('p', hidden.length && hidden.length === panes.length ? '所有窗格均已归档。' :
      panes.length ? '没有符合筛选条件的终端。' : '在 Herdr 中打开工作区后，这里会自动更新。'));
  }
}

function openPane(key) {
  if (selected === key) {
    document.body.classList.add('opened');
    return;
  }
  rememberPosition();
  selected = key;
  historyPage = bookmarks.get(selected)?.page ?? 1;
  preferChat = bookmarks.get(selected)?.preferChat ?? true;
  document.body.classList.add('opened');
  showEmpty('正在读取终端…');
  renderList();
  refresh();
}

function showEmpty(message) {
  if (!selected) {
    document.body.classList.remove('opened');
    if (document.body.classList.contains('focus')) $('#focus').click();
  }
  controller?.clear();
  renderActivity([]);
  $('#contextActions').hidden = true;
  $('#decision').hidden = true;
  $('#answers').replaceChildren();
  renderedQuestion = undefined;
  $('#reason').textContent = '';
  $('#destination').textContent = '';
  $('#views').hidden = true;
  chat.hidden = true;
  chat.replaceChildren();
  previousMessages = [];
  previousSkipped = 0;
  earlier.hidden = true;
  earlier.disabled = false;
  output.hidden = true;
  output.textContent = '';
  $('#empty').hidden = false;
  $('#empty').textContent = message;
  $('#route').textContent = '终端预览';
  $('#updated').textContent = '本机只读';
  $('#latest').hidden = true;
}

function nearBottom() {
  return reading.scrollHeight - reading.scrollTop - reading.clientHeight < 32;
}

// Store offsets only, never message bodies or terminal text.
function rememberPosition() {
  if (!selected || !$('#empty').hidden) return;
  const saved = bookmarks.get(selected) ?? {};
  saved.preferChat = preferChat;
  saved.page = historyPage;
  saved[chat.hidden ? 'terminal' : 'chat'] = {
    top: nearBottom() ? null : reading.scrollTop,
    left: reading.scrollLeft
  };
  bookmarks.set(selected, saved);
}

function inline(node, text) {
  // Only create known elements. Keep HTML, links and image URLs as inert text.
  let offset = 0;
  for (const match of text.matchAll(/`([^`\n]+)`|\*\*([^*\n]+)\*\*/g)) {
    node.append(text.slice(offset, match.index));
    node.append(element(match[1] ? 'code' : 'strong', match[1] ?? match[2]));
    offset = match.index + match[0].length;
  }
  node.append(text.slice(offset));
}

function cells(line) {
  const parts = line.trim().replace(/^\|/, '').split(/(?<!\\)\|/);
  if (!parts.at(-1)) parts.pop();
  return parts.map(part => part.trim().replace(/\\\|/g, '|'));
}

function renderTable(section, lines, start) {
  const headers = cells(lines[start]);
  const rules = cells(lines[start + 1]);
  if (!headers.length || headers.length !== rules.length ||
      !rules.every(rule => /^:?-+:?$/.test(rule))) return start;
  const scroll = element('div', '');
  scroll.className = 'table-scroll';
  scroll.tabIndex = 0;
  const table = document.createElement('table');
  const head = table.createTHead();
  const body = table.createTBody();
  function addRow(parent, values) {
    const row = parent.insertRow();
    values.forEach((value, column) => {
      const cell = document.createElement(parent === head ? 'th' : 'td');
      const rule = rules[column];
      if (rule.endsWith(':')) cell.className = rule.startsWith(':') ? 'align-center' : 'align-right';
      inline(cell, value);
      row.append(cell);
    });
  }
  addRow(head, headers);
  let last = start + 1;
  while (lines[last + 1]?.includes('|')) {
    const values = cells(lines[last + 1]);
    if (values.length !== headers.length) break;
    addRow(body, values);
    last++;
  }
  scroll.append(table);
  section.append(scroll);
  return last;
}

function renderBlocks(section, text, formatted) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let group;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^ {0,3}(`{3,}|~{3,})([^`]*)$/.exec(line);
    if (fence) {
      const marker = fence[1];
      const start = ++i;
      while (i < lines.length) {
        const end = lines[i].trim();
        if (end.startsWith(marker) && [...end].every(c => c === marker[0])) break;
        i++;
      }
      const pre = document.createElement('pre');
      pre.append(element('code', lines.slice(start, i).join('\n')));
      section.append(pre);
      group = null;
      continue;
    }
    if (!line.trim()) {
      group = null;
      continue;
    }
    if (!formatted) {
      if (!group) {
        group = document.createElement('p');
        section.append(group);
      }
      if (group.hasChildNodes()) group.append('\n');
      group.append(line);
      continue;
    }
    if (line.includes('|') && lines[i + 1]?.includes('|') && /^[\s|:-]+$/.test(lines[i + 1])) {
      const end = renderTable(section, lines, i);
      if (end !== i) {
        i = end;
        group = null;
        continue;
      }
    }
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    const item = /^ {0,3}(?:[-+*]|(\d{1,9})[.)])\s+(.+)$/.exec(line);
    const quote = /^> ?(.*)$/.exec(line);
    const tag = heading ? 'h3' : item ? (item[1] ? 'ol' : 'ul') : quote ? 'blockquote' : 'p';
    if (heading || group?.localName !== tag) {
      group = document.createElement(tag);
      if (tag === 'ol') group.start = Number(item[1]);
      section.append(group);
    }
    if (item) {
      const li = document.createElement('li');
      inline(li, item[2]);
      group.append(li);
    } else {
      if (group.hasChildNodes()) group.append('\n');
      inline(group, heading?.[1] ?? quote?.[1] ?? line);
    }
  }
}

function messageSection({ role, text }, agent) {
  const section = document.createElement('section');
  section.className = role;
  const title = element('div', '');
  title.className = 'speaker';
  title.append(element('small', role === 'user' ? '你' : agent));
  section.append(title);
  if (role === 'assistant') {
    const copy = element('button', '复制原文');
    copy.type = 'button';
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(text);
        copy.textContent = '已复制';
      } catch {
        copy.textContent = '复制失败，请手动选择';
      }
    };
    title.append(copy);
  }
  renderBlocks(section, text, role === 'assistant');
  return section;
}

function renderMessages(messages, agent, skipped) {
  const old = previousAgent === agent ? previousMessages : [];
  const same = (a, b) => a.role === b.role && a.text === b.text;
  // Reuse the overlapping window on append, prepend and rolling history updates.
  let from = Math.min(old.length, Math.max(0, skipped - previousSkipped));
  let to = Math.min(messages.length, Math.max(0, previousSkipped - skipped));
  if (old.length && messages.length && !from && !to && !same(old[0], messages[0])) {
    to = Math.max(0, messages.findIndex(m => same(m, old[0])));
    if (!to) from = Math.max(0, old.findIndex(m => same(m, messages[0])));
  }
  let keep = 0;
  while (old[from + keep] && messages[to + keep] &&
         same(old[from + keep], messages[to + keep])) keep++;
  if (keep === messages.length && keep === old.length && chat.childElementCount === keep) return;
  while (chat.childElementCount > from + keep) chat.lastElementChild.remove();
  for (let i = 0; i < from; i++) chat.firstElementChild.remove();
  const prefix = document.createDocumentFragment();
  for (let i = 0; i < to; i++) prefix.append(messageSection(messages[i], agent));
  chat.prepend(prefix);
  for (let i = to + keep; i < messages.length; i++) {
    chat.append(messageSection(messages[i], agent));
  }
  previousAgent = agent;
  previousMessages = messages;
  previousSkipped = skipped;
}

function renderActivity(calls) {
  const signature = JSON.stringify(calls);
  if (signature === previousActivity) return;
  previousActivity = signature;
  historyButton.hidden = !calls.length;
  if (!calls.length && activity.open) activity.close();
  const failures = calls.filter(call => call.status === 'error').length;
  $('#history span').textContent = failures ? `记录 · ${failures} 失败` : '记录';
  stepsButton.hidden = !calls.length;
  stepsButton.textContent = `${calls.length} 条执行记录${failures ? ` · ${failures} 失败` : ''}　›`;
  historyButton.classList.toggle('blocked', failures > 0);
  const steps = calls.map(({ name, status }) => {
    const row = document.createElement('li');
    const state = element('span', activityLabels[status]);
    state.className = status;
    row.append(element('code', name), state);
    return row;
  });
  $('#steps').replaceChildren(...steps);
}

function switchView() {
  const showChat = preferChat && !$('#chatView').disabled;
  const changed = showChat ? chat.hidden : output.hidden;
  chat.hidden = !showChat;
  $('#contextActions').hidden = !showChat || (stepsButton.hidden && $('#decision').hidden);
  earlier.hidden = !showChat || !hasEarlier;
  output.hidden = showChat;
  $('#chatView').setAttribute('aria-pressed', String(showChat));
  $('#terminalView').setAttribute('aria-pressed', String(!showChat));
  if (changed) {
    const position = bookmarks.get(selected)?.[showChat ? 'chat' : 'terminal'];
    reading.scrollTop = position?.top ?? reading.scrollHeight;
    reading.scrollLeft = position?.left ?? 0;
  }
  $('#latest').hidden = nearBottom();
  return changed;
}

function renderTerminal(text, pane, question) {
  if (!question) {
    if (renderedQuestion || output.textContent !== text) output.textContent = text;
    $('#answers').replaceChildren();
    renderedQuestion = undefined;
    return;
  }
  if (question.challenge === renderedQuestion) return;
  renderedQuestion = question.challenge;
  const lines = text.split('\n');
  const answers = $('#answers');
  answers.replaceChildren();
  output.replaceChildren();
  let start = 0;
  question.options.forEach((option, index) => {
    if (option.line > start) output.append(lines.slice(start, option.line).join('\n') + '\n');
    const activate = () => controller.choose(pane.key, question, index);
    const button = element('button', lines.slice(option.line, option.end).join('\n'));
    button.className = 'askOption';
    button.onclick = activate;
    output.append(button);
    const answer = element('button', `${option.number}. ${option.label}`);
    answer.className = 'askOption';
    answer.onclick = activate;
    answers.append(answer);
    start = option.end;
  });
  output.append(lines.slice(start).join('\n'));
}

function showOutput(text, conversation, question) {
  const pane = panes.find(p => p.key === selected);
  if (!pane) {
    selected = '';
    showEmpty('终端已关闭、不可用或身份已变化，请重新选择。');
    return;
  }
  if (text === null) {
    showEmpty('读取失败，正在重试…');
    return;
  }
  const state = element('span', labels[pane.status]);
  state.className = pane.status;
  $('#route').replaceChildren(element('b', pane.workspace), ' ',
    element('small', `${pane.session} / ${pane.agent} · ${pane.id}`), ' ', state);
  $('#destination').textContent = `${pane.session} / ${pane.agent} · ${pane.id}`;
  $('#decision').hidden = pane.status !== 'blocked';
  $('#decisionText').textContent = question?.title ?? `请核对 ${pane.agent} 的提示。等待确认时不能直接发送文字。`;
  $('#activityRoute').textContent = $('#route').textContent;
  renderActivity(conversation?.activity ?? []);
  const follow = !earlier.disabled && nearBottom();
  const anchor = !follow && !chat.hidden
    ? Array.from(chat.children).find(el => el.getBoundingClientRect().bottom > reading.getBoundingClientRect().top)
    : null;
  const top = anchor?.getBoundingClientRect().top;
  $('#empty').hidden = true;
  $('#views').hidden = false;
  const messages = conversation?.messages || [];
  hasEarlier = Boolean(conversation?.earlier);
  earlier.disabled = false;
  $('#chatView').disabled = !messages.length;
  $('#reason').textContent = conversation?.reason ||
    (conversation?.limited ? '仅显示最近部分对话' : '') ||
    (!conversation ? '请重启 HerdrLink 以启用对话' : '');
  renderMessages(messages, pane.agent, conversation?.skipped ?? 0);
  renderTerminal(text, pane, question);
  $('#updated').textContent = `${messages.length} 条消息 · 终端最近 120 行 · ${new Date().toLocaleTimeString()} 更新`;
  const changed = switchView();
  if (!changed && anchor?.isConnected) reading.scrollTop += anchor.getBoundingClientRect().top - top;
  if (!changed && follow) reading.scrollTop = reading.scrollHeight;
  $('#latest').hidden = nearBottom();
}

async function refresh() {
  clearTimeout(timer);
  pending?.abort();
  if (document.hidden) {
    pending = null;
    return;
  }
  const request = new AbortController();
  pending = request;
  try {
    const response = await fetch('/api/inbox', {
      headers: { 'X-HerdrLink': 'read', 'X-Terminal': selected, 'X-History-Page': String(historyPage), ...controller?.headers() },
      signal: request.signal
    });
    const data = await response.json();
    if (request.signal.aborted) return;
    if (response.status === 401 && data.pair) {
      archived.clear();
      summaries.clear();
      panes = [];
      selected = '';
      bookmarks.clear();
      $('#count').textContent = 'INBOX';
      $('h1').textContent = '等待设备配对';
      $('#warning').hidden = true;
      showEmpty('需要设备配对');
      renderList();
      if (data.remember) await controller?.restore();
      else controller?.pair();
      return;
    }
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    if (disconnected) showEmpty('连接已恢复，请选择终端。');
    disconnected = false;
    panes = data.panes;
    const active = new Set(panes.map(p => p.key));
    for (const key of summaries.keys()) if (!active.has(key)) summaries.delete(key);
    const last = data.chat?.messages?.at(-1);
    if (selected && active.has(selected)) {
      if (last) summaries.set(selected, { activity: last.time, preview: last.text.trim().slice(0, 100).replace(/\s+/g, ' ') });
      else summaries.delete(selected);
    }
    for (const pane of panes) {
      Object.assign(pane, summaries.get(pane.key));
      const storageKey = `hl-archive:${pane.key}`;
      const previous = sessionStorage.getItem(storageKey);
      if (previous === null) continue;
      if (pane.status === 'blocked' && previous !== 'blocked') {
        archived.delete(pane.key);
        sessionStorage.removeItem(storageKey);
      } else {
        archived.add(pane.key);
        if (previous !== pane.status) sessionStorage.setItem(storageKey, pane.status);
      }
    }
    for (const key of archived) if (!active.has(key)) archived.delete(key);
    for (const key of bookmarks.keys()) {
      if (!active.has(key)) bookmarks.delete(key);
    }
    const blocked = panes.filter(p => !archived.has(p.key) && p.status === 'blocked').length;
    $('#count').textContent = `INBOX / ${data.sessions} SESSIONS · ${panes.length} PANES`;
    if (blocked) $('h1').replaceChildren('有 ', element('em', blocked), ' 件事等你。');
    else $('h1').textContent = data.errors.length ? '部分数据不可用' : data.sessions ? '暂时不用操心。' : '暂无运行中会话';
    $('#warning').textContent = data.errors.join(' · ');
    $('#warning').hidden = data.errors.length === 0;
    if (selected) showOutput(data.output, data.chat, controller && data.question);
    controller?.update(data, selected);
    renderList();
    if (attention && (!data.errors.length || active.has(attention))) {
      const key = attention;
      attention = null;
      if (!panes.some(p => p.key === key && p.status === 'blocked' && p.reported)) {
        $('#notice').textContent = '这条提醒已处理或会话已变更，请从收件箱重新选择。';
        $('#notice').hidden = false;
        return;
      }
      archived.delete(key);
      sessionStorage.removeItem(`hl-archive:${key}`);
      bookmarks.delete(key);
      search.value = '';
      $('[data-filter="all"]').click();
      openPane(key);
    }
  } catch (error) {
    if (request.signal.aborted) return;
    disconnected = true;
    summaries.clear();
    bookmarks.clear();
    panes = [];
    selected = '';
    $('#warning').textContent = `连接失败：${error.message} 正在重试…`;
    $('#warning').hidden = false;
    $('#count').textContent = 'INBOX / OFFLINE';
    $('h1').textContent = '连接中断';
    showEmpty('等候 Herdr 恢复连接。');
    renderList();
  } finally {
    if (pending === request) pending = null;
    if (!request.signal.aborted && !$('#pair').open) timer = setTimeout(refresh, selected ? 1500 : 3000);
  }
}

search.oninput = renderList;
$('#find').onclick = () => {
  search.hidden = !search.hidden;
  $('#find').setAttribute('aria-expanded', String(!search.hidden));
  if (!search.hidden) search.focus();
  else {
    search.value = '';
    renderList();
  }
};
search.onkeydown = event => {
  if (event.key === 'Escape') {
    event.preventDefault();
    $('#find').click();
    $('#find').focus();
  }
};
document.querySelectorAll('[data-filter]').forEach(button => {
  button.onclick = () => {
    filter = button.dataset.filter;
    for (const other of document.querySelectorAll('[data-filter]')) {
      other.setAttribute('aria-pressed', String(other === button));
    }
    renderList();
  };
});
$('#focus').onclick = () => {
  const active = document.body.classList.toggle('focus');
  $('#focus').setAttribute('aria-pressed', String(active));
  $('#focus span').textContent = active ? '退出专注' : '专注';
  $('#focus').setAttribute('aria-label', active ? '退出专注' : '专注阅读');
};
$('#back').onclick = () => {
  rememberPosition();
  selected = '';
  showEmpty('选择一个终端，查看对话或最近 120 行输出。');
  renderList();
  refresh();
};
$('#chatView').onclick = () => { rememberPosition(); preferChat = true; switchView(); };
earlier.onclick = () => {
  if (historyPage >= 5) return;
  earlier.disabled = true;
  historyPage++;
  refresh();
};
historyButton.onclick = () => activity.showModal();
stepsButton.onclick = () => activity.showModal();
$('#review').onclick = () => $('#terminalView').click();
$('#closeHistory').onclick = () => activity.close();
$('#terminalView').onclick = () => { rememberPosition(); preferChat = false; switchView(); };
reading.onscroll = () => { $('#latest').hidden = !$('#empty').hidden || nearBottom(); };
$('#latest').onclick = () => { reading.scrollTop = reading.scrollHeight; };
$('#refresh').onclick = refresh;
sky.onchange = updateSky;
document.addEventListener('visibilitychange', () => {
  updateSky();
  refresh();
});
setInterval(updateSky, 60000);
updateSky();
function openLocation() {
  const match = /^#attention=([\w-]{43})$/.exec(location.hash);
  if (!match) return refresh();
  history.replaceState(null, '', location.pathname);
  receiveAttention(match[1]);
}
window.addEventListener('hashchange', openLocation);
openLocation();
