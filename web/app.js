const $ = selector => document.querySelector(selector);
const sky = $('.sky select');
const reading = $('#reading');
const output = $('#output');
const chat = $('#chat');
const activity = $('#activity');
const historyButton = $('#history');
const search = $('#search');
const bookmarks = new Map();
const activityLabels = { requested: '已请求', started: '已启动', completed: '已返回', error: '失败' };
let previousActivity;
let preferChat = true;
const earlier = $('#earlier');
let historyPage = 1;
let hasEarlier = false;
let previousMessages = [];
let previousSkipped = 0;
let previousAgent;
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

function renderList() {
  const list = $('#tasks');
  const previous = document.activeElement.dataset.key;
  const query = search.value.trim().toLowerCase();
  const signature = JSON.stringify([panes, filter, query, selected, disconnected]);
  if (signature === lastList) return;
  lastList = signature;
  list.replaceChildren();
  const matches = panes.filter(p => [p.workspace, p.session, p.agent, p.label, p.id]
    .some(value => String(value).toLowerCase().includes(query)));
  for (const [status, label] of Object.entries(labels)) {
    if (filter !== 'all' && filter !== status) continue;
    const group = matches.filter(p => p.status === status);
    if (!group.length) continue;
    const heading = element('h2', `${label}　${group.length}`);
    heading.className = status;
    list.append(heading);
    for (const pane of group) {
      const item = document.createElement('button');
      item.className = 'task';
      item.dataset.key = pane.key;
      item.setAttribute('aria-current', String(selected === pane.key));
      const agent = element('span', pane.agent);
      agent.className = status;
      item.append(element('b', pane.workspace), agent,
        element('small', `${pane.session} / ${pane.label} · ${pane.id}`));
      if (pane.reported === false && /claude|copilot/i.test(pane.agent)) {
        const note = element('small', '仅终端 · 未上报会话标识');
        note.className = 'unreported';
        item.append(note);
      }
      item.onclick = () => {
        if (selected === pane.key) {
          document.body.classList.add('opened');
          return;
        }
        rememberPosition();
        selected = pane.key;
        historyPage = bookmarks.get(selected)?.page ?? 1;
        preferChat = bookmarks.get(selected)?.preferChat ?? true;
        document.body.classList.add('opened');
        showEmpty('正在读取终端…');
        renderList();
        refresh();
      };
      list.append(item);
      if (previous === pane.key) item.focus({ preventScroll: true });
    }
  }
  if (!disconnected && !list.childElementCount) {
    list.append(element('p', panes.length ? '没有符合筛选条件的终端。' : '在 Herdr 中打开工作区后，这里会自动更新。'));
  }
}

function showEmpty(message) {
  renderActivity([]);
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
  historyButton.textContent = `记录 ${calls.length}${failures ? ` · ${failures} 失败` : ''}`;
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

function showOutput(text, conversation) {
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
  $('#route').textContent = `${pane.session} / ${pane.workspace} / ${pane.id} · ${pane.agent} · ${labels[pane.status]}`;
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
  if (text !== output.textContent) output.textContent = text;
  $('#updated').textContent = `${messages.length} 条消息 · 终端最近 120 行 · ${new Date().toLocaleTimeString()} 更新`;
  const changed = switchView();
  if (!changed && anchor?.isConnected) reading.scrollTop += anchor.getBoundingClientRect().top - top;
  if (!changed && follow) reading.scrollTop = reading.scrollHeight;
  $('#latest').hidden = nearBottom();
}

async function refresh() {
  clearTimeout(timer);
  pending?.abort();
  if (document.hidden) return;
  const request = new AbortController();
  pending = request;
  try {
    const response = await fetch('/api/inbox', {
      headers: { 'X-HerdrLink': 'read', 'X-Terminal': selected, 'X-History-Page': String(historyPage) },
      signal: request.signal
    });
    const data = await response.json();
    if (request.signal.aborted) return;
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    if (disconnected) showEmpty('连接已恢复，请选择终端。');
    disconnected = false;
    panes = data.panes;
    const active = new Set(panes.map(p => p.key));
    for (const key of bookmarks.keys()) {
      if (!active.has(key)) bookmarks.delete(key);
    }
    const blocked = panes.filter(p => p.status === 'blocked').length;
    $('#count').textContent = `INBOX / ${data.sessions} SESSIONS · ${panes.length} PANES`;
    $('h1').textContent = blocked ? `有 ${blocked} 件事等你。`
      : data.errors.length ? '部分数据不可用' : data.sessions ? '暂无待回复任务' : '暂无运行中会话';
    $('#warning').textContent = data.errors.join(' · ');
    $('#warning').hidden = data.errors.length === 0;
    if (selected) showOutput(data.output, data.chat);
    renderList();
  } catch (error) {
    if (request.signal.aborted) return;
    disconnected = true;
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
    if (!request.signal.aborted) timer = setTimeout(refresh, selected ? 1500 : 3000);
  }
}

search.oninput = renderList;
document.querySelectorAll('nav button').forEach(button => {
  button.onclick = () => {
    filter = button.dataset.filter;
    for (const other of document.querySelectorAll('nav button')) {
      other.setAttribute('aria-pressed', String(other === button));
    }
    renderList();
  };
});
$('#focus').onclick = () => {
  const active = document.body.classList.toggle('focus');
  $('#focus').setAttribute('aria-pressed', String(active));
  $('#focus').textContent = active ? '退出专注' : '专注';
};
$('#back').onclick = () => {
  rememberPosition();
  if (document.body.classList.contains('focus')) $('#focus').click();
  document.body.classList.remove('opened');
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
refresh();
