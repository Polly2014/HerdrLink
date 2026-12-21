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
  if (!remote || headers.host !== new URL(remote).host) return false;
  if (headers.origin !== undefined && headers.origin !== remote) return false;
  const site = headers['sec-fetch-site'];
  return !site || site === 'same-origin' || site === 'none' ||
    (headers['sec-fetch-mode'] === 'navigate' && !headers.origin);
}
