'use strict';
// (v43) Spots that players add on the Gondwa TLC map ("Add a spot"). Potservers doesn't have that map yet, so its items are
// collected here: POST saves what is there and its position, nothing about the sender. GET lists them as plain text, so that
// they can be checked and put on the map for everyone with the next update. Nothing here shows on the site by itself.
// Kept in the bot's small database (_store.js); without one, spots stay in the browser that added them.
const STORE = require('./_store.js');
const L = require('./_lib.js');
const KINDS = require('./_site.json').spotKinds || [];   // the names that the page offers
const MAX_SPOTS = 5000, MAX_DAY = 1500, PER_SEND = 25;
const CELL = 1000;   // the same thing within about 10 meters counts as the same spot, sent once more
const HITS = new Map();   // a few sends a minute per address is plenty (kept in memory only)
function tooFast(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || '').split(',')[0].trim() || 'x';
  const now = Date.now(), list = (HITS.get(ip) || []).filter(t => now - t < 60e3);
  list.push(now); HITS.set(ip, list);
  if (HITS.size > 5000) HITS.clear();
  return list.length > 40;
}
const send = (res, code, obj) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(obj)); };
const text = (res, code, s) => { res.statusCode = code; res.setHeader('Content-Type', 'text/plain; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Robots-Tag', 'noindex'); res.end(s); };
async function body(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch (e) { return null; } }
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > 8192) return null; chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { return null; }
}
const key = (map, what) => STORE.key('spots', map, what);
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
// what may be sent: a name from the site's own list, a position on the map, and whether it came from the game (/mapbug) or from a
// tap on the map; nothing else
function clean(list, b) {
  if (!b || !Array.isArray(list) || !list.length || list.length > PER_SEND) return null;
  const out = [];
  for (const s of list) {
    if (!Array.isArray(s) || !KINDS.includes(s[0])) return null;
    const x = Math.round(Number(s[1])), y = Math.round(Number(s[2]));
    if (!(x > b.min_x && x < b.max_x && y > b.min_y && y < b.max_y)) return null;
    out.push({ k: s[0], x, y, e: s[3] === 1 ? 1 : 0, f: `${slug(s[0])}.${Math.round(x / CELL)}.${Math.round(y / CELL)}${s[3] === 1 ? '' : '.t'}` });
  }
  return out;
}
// the region whose name is closest, as a help for whoever checks the list
const nearest = (d, s) => { let best = null, m = Infinity; for (const r of d.regions) if (r.w) { const q = Math.hypot(r.w[0] - s.x, r.w[1] - s.y); if (q < m) { m = q; best = r; } } return best ? 'near ' + best.name : ''; };
const pairs = a => { const o = {}; if (Array.isArray(a)) for (let i = 0; i + 1 < a.length; i += 2) o[a[i]] = a[i + 1]; else if (a && typeof a === 'object') Object.assign(o, a); return o; };
module.exports = async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return send(res, 405, { error: 'method' }); }
  if (!STORE.on()) return req.method === 'POST' ? send(res, 503, { error: 'off' }) : text(res, 503, 'Saving is off: no database is connected, so players can only add spots on their own device.\n');
  try {
    if (req.method === 'POST') {
      const origin = String(req.headers.origin || '');   // only the site's own pages may send (a browser always says so on a POST)
      if (!/^https:\/\/(www\.)?potdinos\.com$/.test(origin) && !(process.env.PREVIEW_BASE && origin === process.env.PREVIEW_BASE.replace(/\/$/, ''))) return send(res, 403, { error: 'origin' });
      if (tooFast(req)) return send(res, 429, { error: 'slow down' });
      const b = await body(req);
      if (!b || !L.OWN_MAPS.includes(b.map)) return send(res, 400, { error: 'map' });
      const d = await L.mapData(b.map, 4000), list = clean(b.spots, d.coords.world_bounds);
      if (!list) return send(res, 400, { error: 'spots' });
      const day = new Date().toISOString().slice(0, 10), dayKey = key(b.map, 'day-' + day);
      const today = Number(await STORE.raw(['INCRBY', dayKey, String(list.length)]));
      if (today <= list.length) await STORE.raw(['EXPIRE', dayKey, '172800']);
      if (today > MAX_DAY || Number(await STORE.raw(['HLEN', key(b.map, 'list')])) >= MAX_SPOTS) return send(res, 429, { error: 'full' });
      const at = [], n = key(b.map, 'count');
      for (const s of list) at.push(s.f, JSON.stringify({ k: s.k, x: s.x, y: s.y, e: s.e, t: day }));
      await STORE.raw(['HSET', key(b.map, 'list'), ...at]);
      await Promise.all(list.map(s => STORE.raw(['HINCRBY', n, s.f, '1'])));
      return send(res, 200, { ok: true, spots: list.length });
    }
    const url = new URL(req.url, 'https://x'), map = L.OWN_MAPS.includes(url.searchParams.get('map')) ? url.searchParams.get('map') : L.OWN_MAPS[0];
    if (!map) return text(res, 200, 'Every map comes from Potservers now, so nothing is collected here.\n');
    const d = await L.mapData(map, 4000), all = pairs(await STORE.raw(['HGETALL', key(map, 'list')])), count = pairs(await STORE.raw(['HGETALL', key(map, 'count')]));
    const rows = [], no = new Set((d.own && d.own.declined) || []);   // the map's file can list sent spots that turned out wrong
    for (const f of Object.keys(all).sort((a, b) => a.endsWith('.t') - b.endsWith('.t'))) {   // the ones from the game first: a tap next to one adds to its count
      let s; try { s = JSON.parse(all[f]); } catch (e) { continue; }
      if (!s || no.has(f) || !KINDS.includes(s.k) || !isFinite(s.x) || !isFinite(s.y)) continue;
      const twin = rows.find(r => r.k === s.k && Math.hypot(r.x - s.x, r.y - s.y) < (s.e ? 1500 : 4000)), n = Number(count[f]) || 1;
      if (twin) { twin.n += n; if (s.t > twin.t) twin.t = s.t; } else rows.push({ ...s, f, n });
    }
    // spots that are on the map by now
    const same = (a, b) => slug(a).replace(/s$/, '') === slug(b).replace(/s$/, '');
    const isOn = s => d.markers.some(m => (same(m.name, s.k) || same(m.one || '', s.k)) && (m.w || []).some(w => Math.hypot(w[0] - s.x, w[1] - s.y) < 1500));
    const fresh = rows.filter(s => !isOn(s)).sort((a, b) => a.k.localeCompare(b.k) || a.y - b.y || a.x - b.x), page = Math.max(1, Number(url.searchParams.get('page')) || 1), PER = 1000, part = fresh.slice((page - 1) * PER, page * PER);
    return text(res, 200, [`Spots that players sent for the ${d.name} map, ${new Date().toISOString().slice(0, 16)}Z`, '',
      fresh.length ? `NEW: ${fresh.length} spot${fresh.length === 1 ? '' : 's'} to check${fresh.length > PER ? ` (page ${page} of ${Math.ceil(fresh.length / PER)}, add ?page=2)` : ''}. ${rows.length - fresh.length} more ${rows.length - fresh.length === 1 ? 'is' : 'are'} on the map already.` : rows.length ? `Nothing new: all ${rows.length} spots that were sent are on the map already.` : 'Nothing yet. Players add spots with the pin button on the map.', '',
      ...part.map(s => { const r = nearest(d, s); return `${s.k} | ${s.x}, ${s.y} | sent ${s.n} time${s.n === 1 ? '' : 's'}, last on ${s.t} | ${s.e ? 'from /mapbug' : 'tapped on the map, so only about right'}${r ? ' | ' + r : ''} | ${s.f}`; }), ''].join('\n'));
  } catch (e) { return req.method === 'POST' ? send(res, 503, { error: 'unavailable' }) : text(res, 503, `The database or the map didn't answer just now. Try again in a minute.\n`); }
};
