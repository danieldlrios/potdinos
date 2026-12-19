'use strict';
// (v34) potdinos.com notifications: the page asks for the site's public key, then saves or removes its browser's
// push address here (api/_push.js keeps them; /postupdate in the Discord bot sends). Same site only.
const PUSH = require('./_push.js');
const STORE = require('./_store.js');
const HITS = new Map();   // a few saves a minute per address is plenty
function tooFast(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || '').split(',')[0].trim() || 'x';
  const now = Date.now(), list = (HITS.get(ip) || []).filter(t => now - t < 60e3);
  list.push(now); HITS.set(ip, list);
  if (HITS.size > 5000) HITS.clear();
  return list.length > 12;
}
const send = (res, code, obj) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(obj)); };
async function body(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch (e) { return null; } }
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > 8192) return null; chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { return null; }
}
module.exports = async (req, res) => {
  if (!STORE.on()) return send(res, 503, { error: 'off' });
  if (req.method === 'GET') {
    try { const k = await PUSH.keys(); return send(res, 200, { key: k.pub }); } catch (e) { return send(res, 503, { error: 'unavailable' }); }
  }
  if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return send(res, 405, { error: 'method' }); }
  // only the site's own pages may save (a browser always sends Origin on a POST)
  const origin = String(req.headers.origin || '');
  if (origin && !/^https:\/\/(www\.)?potdinos\.com$/.test(origin) && !(process.env.PREVIEW_BASE && origin === process.env.PREVIEW_BASE.replace(/\/$/, ''))) return send(res, 403, { error: 'origin' });
  if (tooFast(req)) return send(res, 429, { error: 'slow down' });
  const b = await body(req);
  const sub = b && PUSH.cleanSub(b.sub);
  if (!sub) return send(res, 400, { error: 'subscription' });
  try {
    if (b.off) { await PUSH.drop(PUSH.subId(sub.e)); return send(res, 200, { ok: true, off: true }); }
    const favs = Array.isArray(b.favs) ? b.favs.filter(h => typeof h === 'string' && /^[a-z0-9-]{1,60}$/.test(h)).slice(0, 60) : [];
    await PUSH.save(sub, { patch: b.patch !== false, favs: b.favsOn === false ? [] : favs });
    return send(res, 200, { ok: true });
  } catch (e) { return send(res, 503, { error: 'unavailable' }); }
};
