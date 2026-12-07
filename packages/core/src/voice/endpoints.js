'use strict';
// The two public addresses the carrier dials back into.
//
// Plivo fetches the answer XML over https and then opens the audio socket over
// wss. Both are typed in by a human into a hosting dashboard, and both fail
// silently when they are wrong: a scheme-less or mis-schemed address is not
// rejected by the carrier, it simply never connects, and the call ends in
// silence with nothing in any log to say why. So they are normalised here, and
// every shape a dashboard hands out is covered by a test.

const trim = (raw) => (raw || '').trim().replace(/\/+$/, '');

/** Split "https://host/path" into its scheme and the rest. */
function parse(raw) {
  const m = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(raw);
  return m ? { scheme: m[1].toLowerCase(), rest: m[2] } : { scheme: null, rest: raw };
}

/**
 * The https base Plivo fetches the answer XML from.
 * Accepts a bare host ("app.onrender.com"), a host:port, or any full URL —
 * including the wss:// form, which people paste because it is the other value
 * on the same settings page.
 */
function httpsBase(raw, { insecure = false } = {}) {
  const value = trim(raw);
  if (!value) return '';
  const { scheme, rest } = parse(value);
  if (scheme === 'http' || scheme === 'https') return `${scheme}://${rest}`;
  // ws:// and wss:// map to their http equivalents; anything else is treated
  // as part of a host that simply had no scheme.
  if (scheme === 'ws') return `http://${rest}`;
  if (scheme === 'wss') return `https://${rest}`;
  return `${insecure ? 'http' : 'https'}://${value}`;
}

/**
 * The wss address the carrier opens the audio socket to. Always ends in the
 * stream path, because a host pasted without it is the common mistake and the
 * resulting 404 looks identical to a call that was never answered.
 */
function streamUrl(raw, { port = 8080, path = '/stream', insecure = false } = {}) {
  const value = trim(raw);
  if (!value) return `ws${insecure ? '' : 's'}://localhost:${port}${path}`;
  const { scheme, rest } = parse(value);
  let url;
  if (scheme === 'ws' || scheme === 'wss') url = `${scheme}://${rest}`;
  else if (scheme === 'http') url = `ws://${rest}`;
  else if (scheme === 'https') url = `wss://${rest}`;
  else url = `ws${insecure ? '' : 's'}://${value}`;
  return url.endsWith(path) ? url : `${url}${path}`;
}

module.exports = { httpsBase, streamUrl };
