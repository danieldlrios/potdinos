'use strict';
// (v38) Tells Bing and the other search engines that use IndexNow (Yandex, Naver, Seznam, Yep) which pages changed, so
// they come back for them sooner. Google doesn't take part: it reads sitemap.xml by itself. Nothing is sent unless
// someone opens https://potdinos.com/api/indexnow, and every change goes out once. Only this site's own public page
// addresses are sent. The key is public by design (it is the name of a file on the site): it only proves that the
// addresses come from this site. https://www.indexnow.org/documentation
const crypto = require('crypto');
const L = require('./_lib.js');
const STORE = require('./_store.js');
const KEY = 'a34aef83766b5c01c3dedc4236f86ea5';
const HOST = 'potdinos.com', API = 'https://api.indexnow.org/indexnow';
const SENT = { v: null, at: 0 };   // this copy's own memory, for when no database is connected
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const day = d => { const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(d || ''); return m ? `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m[2] - 1]} ${+m[3]}, ${m[1]}` : ''; };

// the pages in sitemap.xml with the day each one last changed
async function pages() {
  const r = await fetch(L.selfBase() + '/sitemap.xml', { signal: AbortSignal.timeout(6000) });
  if (!r.ok) throw new Error('sitemap ' + r.status);
  const out = [];
  for (const m of (await r.text()).matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const loc = (/<loc>([^<]+)<\/loc>/.exec(m[1]) || [])[1], mod = (/<lastmod>(\d{4}-\d\d-\d\d(?:T[\d:.]+Z)?)</.exec(m[1]) || [])[1] || '';
    if (loc && loc.startsWith(`https://${HOST}/`)) out.push([loc.trim().replace(/&amp;/g, '&'), mod]);
  }
  return out;
}
// what went out last: { d: the newest change in it, h: a fingerprint of the whole list }, so a second update on the same day still counts
const mark = v => { try { const j = JSON.parse(v); return j && /^\d{4}-\d\d-\d\d(?:T[\d:.]+Z)?$/.test(j.d) ? j : null; } catch (e) { return null; } };
const lastSent = async () => { if (STORE.on()) { try { return mark(await STORE.raw(['GET', STORE.key('indexnow', 'last')])) || SENT.v; } catch (e) { /* this copy's own memory, then */ } } return SENT.v; };
async function remember(v) { SENT.v = v; if (STORE.on()) { try { await STORE.raw(['SET', STORE.key('indexnow', 'last'), JSON.stringify(v)]); } catch (e) { /* it would only send the same list again */ } } }
const WHY = { 400: 'it found a mistake in the request', 403: `it couldn't read the key file (https://${HOST}/${KEY}.txt). Check that this file is on the site`, 422: "it didn't accept the addresses", 429: 'it asked to wait. Try again tomorrow' };

async function run() {
  const all = await pages(), newest = all.reduce((a, p) => (p[1] > a ? p[1] : a), '');
  if (!all.length || !newest) return { ok: false, t: "The site's list of pages (sitemap.xml) couldn't be read. Try again in a minute." };
  const last = await lastSent(), h = crypto.createHash('sha1').update(JSON.stringify(all)).digest('hex').slice(0, 16);
  if (last && last.h === h) return { ok: true, t: `Nothing new to send. Bing and the other IndexNow search engines already have every page that changed up to ${day(newest)}.` };
  // (v41) a second update on the same day has a time in the sitemap ("2026-12-25T05:00:00Z"), which sorts after the plain
  // date, so only its pages go out; when nothing is newer than the last time, everything from that day does
  const newer = last ? all.filter(p => p[1] > last.d) : all;
  const list = (newer.length ? newer : all.filter(p => p[1] >= last.d)).map(p => p[0]).slice(0, 10000);
  if (SENT.at && Date.now() - SENT.at < 60e3) return { ok: true, t: 'The list went out a moment ago.' };
  SENT.at = Date.now();
  let st = 0;
  try {
    const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8', 'User-Agent': 'potdinos.com (+https://potdinos.com)' },
      body: JSON.stringify({ host: HOST, key: KEY, keyLocation: `https://${HOST}/${KEY}.txt`, urlList: list }), signal: AbortSignal.timeout(8000) });
    st = r.status;
  } catch (e) { st = 0; }
  if (st === 200 || st === 202) {
    await remember({ d: newest, h });
    return { ok: true, t: `Done. Bing, Yandex, Naver, Seznam and Yep have the ${list.length} page${list.length === 1 ? '' : 's'} ${last ? `that changed since ${day(last.d)}` : 'on the site'}. They decide themselves when to visit and what to show.`, list };
  }
  SENT.at = 0;
  return { ok: false, t: st ? `IndexNow answered ${st}: ${WHY[st] || 'try again later'}.` : "IndexNow didn't answer. Try again in a few minutes." };
}
function html(o) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Tell search engines · potdinos.com</title><style>
:root{--bg:#eef1ec;--surface:#fbfcfa;--ink:#17201b;--ink-2:#4b5952;--line:#ccd6ce;--good:#2c7a4b;--bad:#b3381f;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#0d1411;--surface:#141d19;--ink:#e5ece7;--ink-2:#9db0a6;--line:#2a3832;--good:#6ccf93;--bad:#ff7f63}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:20px 16px 40px}
main{max-width:640px;margin:0 auto}h1{font-size:1.35rem;margin:0}.sub{color:var(--ink-2);margin:2px 0 18px;font-size:.9rem}
.box{background:var(--surface);border:1px solid var(--line);border-left:5px solid var(--${o.ok ? 'good' : 'bad'});border-radius:12px;padding:12px 16px}p{margin:0}
summary{cursor:pointer;margin:18px 0 6px;color:var(--ink-2)}ul{margin:0;padding:0 0 0 18px;font-size:.9rem;overflow-wrap:anywhere}
</style></head><body><main><h1>Tell search engines what changed</h1><p class="sub">potdinos.com/api/indexnow · open it once after each update</p>
<div class="box"><p>${esc(o.t)}</p></div>${o.list ? `<details><summary>The pages (${o.list.length})</summary><ul>${o.list.map(u => `<li>${esc(u.replace(`https://${HOST}`, '') || '/')}</li>`).join('')}</ul></details>` : ''}
</main></body></html>`;
}
module.exports = async (req, res) => {
  const send = (code, body, type) => { res.statusCode = code; res.setHeader('Content-Type', type || 'text/plain; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Robots-Tag', 'noindex'); res.end(body); };
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return send(405, 'Open this address in a browser.'); }
  // only the real site: a preview copy on another address must not send anything
  const host = String((req.headers || {}).host || '').toLowerCase().replace(/:\d+$/, '');
  if (!/^(www\.)?potdinos\.com$/.test(host)) return send(400, 'This only works on potdinos.com.');
  let o;
  try { o = await run(); } catch (e) { o = { ok: false, t: "Something went wrong while reading the site's list of pages. Try again in a minute." }; }
  return send(o.ok ? 200 : 502, html(o), 'text/html; charset=utf-8');
};
