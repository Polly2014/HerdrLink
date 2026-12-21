// No fetch handler: never cache inbox responses or credentials.
self.addEventListener('push', event => {
  const data = event.data?.json();
  const key = typeof data?.key === 'string' && /^[\w-]{43}$/.test(data.key) ? data.key : '';
  event.waitUntil(self.registration.showNotification('HerdrLink', {
    body: key ? '有 Agent 等你确认，点开查看上下文。' : '测试提醒已送达。',
    icon: '/icons/icon-192.png',
    tag: key || 'herdrlink-test',
    data: { key }
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const key = event.notification.data?.key;
  const target = new URL('/', self.location.origin);
  if (typeof key === 'string' && /^[\w-]{43}$/.test(key)) target.hash = `attention=${key}`;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find(client => new URL(client.url).pathname === '/');
    if (!existing) return self.clients.openWindow(target.href);
    await existing.focus();
    if (target.hash) existing.postMessage({ type: 'attention', key });
  })());
});
