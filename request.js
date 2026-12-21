export function acceptsLocalRequest(headers, origin) {
  const expected = new URL(origin);
  if (headers.host !== expected.host) return false;
  const site = headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  if (headers.origin === undefined || headers.origin === origin) return true;

  // Only tolerate a stripped port when both browser signals identify our own page.
  return headers.origin === `${expected.protocol}//${expected.hostname}` &&
    site === 'same-origin' && headers.referer === expected.href;
}

export function matchesTunnelHost(host, remote) {
  if (!remote || !host) return false;
  const authority = host.toLowerCase();
  const expected = new URL(remote);
  return authority === expected.host ||
    (expected.protocol === 'https:' && !expected.port && authority === `${expected.hostname}:443`);
}

export function loopbackHost(host, port) {
  const match = /^(localhost|127\.0\.0\.1)(?::(\d+))?$/i.exec(host);
  return Boolean(match && (!match[2] || match[2] === String(port)));
}

// Some tunnel clients rewrite both Host and Origin to loopback. Only the
// active fixed site's Referer and browser metadata can corroborate that rewrite.
export function fixedTunnelHeaders(headers, port, remote, method, path, staticAsset = false) {
  if (!remote || !loopbackHost(headers.host, port)) return headers;
  const host = new URL(remote).host;
  if (headers.origin === remote) return { ...headers, host };
  const ref = headers.referer;
  const page = ref === `${remote}/` || ref?.startsWith(`${remote}/?`);
  const inbox = method === 'GET' && path === '/api/inbox' && page;
  if ((inbox || staticAsset) && headers.origin === undefined) return { ...headers, host };

  const source = /^https?:\/\/([^/]+)$/.exec(headers.origin)?.[1];
  if (!loopbackHost(source, port) || headers['sec-fetch-site'] !== 'same-origin') return headers;
  const script = staticAsset && path.endsWith('.js') &&
    ['script', 'serviceworker'].includes(headers['sec-fetch-dest']) &&
    (page || ref === `${remote}/app.js` || ref === `${remote}/controls.js`);
  const write = method === 'POST' && page && headers['x-herdrlink'] === 'write' &&
    ['cors', 'same-origin'].includes(headers['sec-fetch-mode']);
  if (!script && !inbox && !write) return headers;
  return { ...headers, host, origin: remote };
}

export function acceptsPairedRequest(headers, origin, remote, method, path) {
  const local = new URL(origin);
  if (headers.host === local.host) {
    if (acceptsLocalRequest(headers, origin)) return true;
    // Nested imports use the importing module, not the document, as Referer.
    if (method !== 'GET' || headers['sec-fetch-dest'] !== 'script' ||
        headers['sec-fetch-site'] !== 'same-origin' ||
        headers.origin !== `${local.protocol}//${local.hostname}`) return false;
    if (path === '/controls.js' || path === '/mobile.js') return headers.referer === `${origin}/app.js`;
    return (path === '/term.js' || path === '/fit.js') && headers.referer === `${origin}/controls.js`;
  }
  if (!matchesTunnelHost(headers.host, remote)) return false;
  if (headers.origin !== undefined && headers.origin !== remote) return false;
  const site = headers['sec-fetch-site'];
  return !site || site === 'same-origin' || site === 'none' ||
    (headers['sec-fetch-mode'] === 'navigate' && !headers.origin);
}
