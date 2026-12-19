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
