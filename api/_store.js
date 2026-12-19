'use strict';
// (v30) Saved choices for the Discord bot: a server's settings and mod list (/settings, /servermods) and each
// person's main dinosaur (/main). (v34) Also: the channels that get update posts (/alerts), game scores where a
// server turned them on, and the browsers that asked for notifications (api/push.js). Kept in a small Upstash Redis database that Vercel adds from its Marketplace
// (free plan); without one, the bot works as before and these commands say saving isn't switched on.
// Only Discord IDs and the choices themselves are stored: no names, messages or anything else.
// Settings: UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN, or the KV_REST_API_URL + KV_REST_API_TOKEN names the
// Vercel integration also sets.
const ENV = k => String(process.env[k] || '').trim();
function conf() {
  const url = ENV('UPSTASH_REDIS_REST_URL') || ENV('KV_REST_API_URL');
  const token = ENV('UPSTASH_REDIS_REST_TOKEN') || ENV('KV_REST_API_TOKEN');
  return url && token && /^https:\/\/[^\s/]+/.test(url) ? { url: url.replace(/\/+$/, ''), token } : null;
}
const on = () => !!conf();
const PREFIX = 'dinodex:';
const CACHE = new Map();   // key -> { at, v }: a copy of the bot only asks the database again after a minute
const STATE = { err: '', okAt: 0 };
async function command(args, ms) {
  const c = conf();
  if (!c) throw new Error('saving is off');
  const r = await fetch(c.url, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args), signal: AbortSignal.timeout(ms || 1500) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) { STATE.err = j.error ? String(j.error).slice(0, 80) : `the database answered ${r.status}`; throw new Error(STATE.err); }
  STATE.err = ''; STATE.okAt = Date.now();
  return j.result;
}
const keyOf = (kind, id) => PREFIX + kind + ':' + String(id).replace(/[^0-9a-z_-]/gi, '').slice(0, 40);
// a saved object, or null; never throws (a slow or missing database just means "nothing saved")
async function get(kind, id, ms) {
  if (!on() || !id) return null;
  const k = keyOf(kind, id), hit = CACHE.get(k);
  if (hit && Date.now() - hit.at < 60e3) return hit.v;
  try {
    const raw = await command(['GET', k], ms || 800);
    let v = null;
    try { v = raw ? JSON.parse(raw) : null; } catch (e) { v = null; }
    CACHE.set(k, { at: Date.now(), v });
    if (CACHE.size > 5000) CACHE.clear();
    return v;
  } catch (e) { return hit ? hit.v : null; }
}
// saves (or, with null, deletes) and returns true, or false if the database couldn't be reached
async function put(kind, id, v) {
  if (!on() || !id) return false;
  const k = keyOf(kind, id);
  try {
    if (v == null) await command(['DEL', k], 2500);
    else await command(['SET', k, JSON.stringify(v)], 2500);
    CACHE.set(k, { at: Date.now(), v: v == null ? null : v });
    return true;
  } catch (e) { return false; }
}
// for the status page
async function check() {
  if (!on()) return 'off';
  try { await command(['PING'], 2500); return 'ok'; } catch (e) { return 'error: ' + (STATE.err || 'no answer'); }
}
// (v34) any other command, for lists and counts: update-post channels, game scores, notification subscriptions.
// Throws when the database can't be reached, so callers can say so.
async function raw(args, ms) { return command(args, ms || 2500); }
const key = (...parts) => PREFIX + parts.map(x => String(x).replace(/[^0-9a-z_.:-]/gi, '').slice(0, 60)).join(':');
module.exports = { on, get, put, check, raw, key, _clear: () => CACHE.clear() };
