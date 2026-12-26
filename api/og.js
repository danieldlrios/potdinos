// Picture previews: for a fight matchup, comparison (v34), tournament or build link, the same 1200 × 630 picture the site's "Save image"
// makes, so Discord, X and other apps show the result itself. page.js points og:image here:
//   /api/og?path=/matchup/<you>/<them>[/<c>/<d>][?g=<stages>&n=<group sizes>&b=<dinosaur>:<ability ids>&t=<sides>]
//     (v35: and the Fight conditions, k=<hits that land>&z=<head or body>&am=<ambush>)
//   /api/og?path=/tournament/<h1>/.../<hN>[?k=<hits that land>&w=1]   (v35: Hits that land, Wounds carry over)
//   /api/og?path=/build/<h>[?a=<ability ids>&s=<subspecies>]
//   /api/og?path=/dinosaurs/<h>         (v27: the dinosaur, its key stats and its in-game icon; v30: ?u=kmh or mph)
//   /api/og?path=/mods/<pack>           (v27: the pack, its authors and its dinosaurs)
//   /api/og?path=/rankings/<stat>[?d=<dinosaurs>]   (v35: the top 10 for one stat, and where those dinosaurs place)
//   /api/og?path=/maps/<map>[/kinds/<what>[/<region>] or /region/<region>]   (v44: a map with only those things on it, for the bot's /map and
//     for links to the maps; what: item types, all-<group>, landmarks, regions, with commas between them; a JPEG, about 2048 x 2300)
// Anything else, or a busy moment, gets the site's general preview picture instead.
const { createCanvas, GlobalFonts, loadImage } = require('@napi-rs/canvas');
const L = require('./_lib.js');
const D = require('./_draw.js');
const M = require('./_mapdraw.js');
const SITE = require('./_site.json');
const FONTS = require('./_fonts.js');
const { Fight, ORIGIN } = L;

let fontsIn = false;
function fonts() {
  if (fontsIn) return;
  for (const [fam, b64] of Object.entries(FONTS)) GlobalFonts.register(Buffer.from(b64, 'base64'), fam);
  fontsIn = true;
}
// the in-game icon from Potservers, or null (the picture then shows the diet-colored lettered badge, like the site)
const ICON_OK = /^https:\/\/potservers\.net\/[^\s"'<>]+$/;
const IMGS = new Map();
async function icon(c) {
  const url = (await L.icons(2500))[c.id];
  if (!url || !ICON_OK.test(url)) return null;
  if (IMGS.has(url)) return IMGS.get(url);
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(3000), headers: { 'User-Agent': 'potdinos.com (+https://potdinos.com)' } });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > 2e6) return null;
    const im = await loadImage(buf);
    if (IMGS.size > 300) IMGS.clear();
    IMGS.set(url, im);
    return im;
  } catch (e) { return null; }
}
// (v44) Potservers' picture of a map: 2048 pixels wide for the whole map, 4096 to zoom in on a region. A copy of this function keeps the last few
const MAPS = new Map(), MAP_PATH = /^\/maps\/([a-z-]{1,30})(?:\/(kinds|region)\/([^/]{1,500})(?:\/([^/]{1,80}))?)?$/;
async function mapImage(d, big) {
  for (const [size, format] of big ? [[4096, 'webp'], [4096, 'avif'], [2048, 'jpeg']] : [[2048, 'jpeg'], [2048, 'avif'], [4096, 'webp']]) {
    const x = d.images.find(i => i && +i.size === size && i.format === format), url = x && ICON_OK.test(x.url) ? x.url : `https://potservers.net/api/v1/maps/${L.psId(d.id)}/image?size=${size}&format=${format}`;
    if (MAPS.has(url)) return MAPS.get(url);
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(6000), headers: { 'User-Agent': 'potdinos.com (+https://potdinos.com)' } });
      if (!r.ok) continue;
      const buf = Buffer.from(await r.arrayBuffer());
      if (!buf.length || buf.length > 40e6) continue;
      const im = await loadImage(buf);
      if (!(im.width >= 1000 && im.height >= 1000)) continue;
      if (MAPS.size >= 5) MAPS.delete(MAPS.keys().next().value);
      MAPS.set(url, im);
      return im;
    } catch (e) { /* the next size then */ }
  }
  return null;
}
async function mapShot(id, what, first, second, v) {
  if (!L.MAP_IDS.includes(id)) return null;
  let d = await L.mapData(id, 8000);
  // the bot has seen a newer refresh of this map (v) than the copy kept here: read it again, at most once a minute
  if (/^\d{14}$/.test(v || '') && v > d.at.replace(/[^0-9]/g, '').slice(0, 14)) { const kept = L.mem.maps.get(id); if (kept && Date.now() - kept.at > 60e3) { L.mem.maps.delete(id); d = await L.mapData(id, 8000).catch(() => d); } }
  const rid = what === 'region' ? first : second, region = rid ? L.mapRegion(d, rid) : null;
  const want = what === 'kinds' ? L.mapLayers(d, first.split(',').slice(0, 20)) : { list: [], names: true, marks: false };
  if ((rid && !region) || !(want.list.length || want.names || want.marks)) return null;
  const im = await mapImage(d, !!region);
  if (!im) return null;
  fonts();
  return M.drawMap(d, im, want, region).encode('jpeg', 86);
}
// one copy of this function draws at most 40 pictures a minute; the CDN keeps each one for a day
const PACE = [];
function busy() {
  const now = Date.now();
  while (PACE.length && now - PACE[0] > 60e3) PACE.shift();
  if (PACE.length >= 40) return true;
  PACE.push(now);
  return false;
}
const BUILD_SLOTS = ['other', 'head', 'front_limb', 'back_limb', 'legs', 'tail', 'hide', 'senses', 'voice', 'metabolism', 'passives'];
const pick = hs => { const out = []; for (const h of hs) { const e = L.byH(h); if (e && !out.includes(e)) out.push(e); } return out; };

// what to draw for an address: its data, worked out exactly like the page, then the drawing
async function picture(base, path, q) {
  const seg = path.split('/').filter(Boolean);
  if (seg[0] === 'matchup') {
    const es = pick(seg.slice(1)).slice(0, 4);
    if (es.length < 2) return null;
    const F = await Promise.all(es.map(e => L.full(base, e.h)));
    const g = (q.get('g') || '').split(','), n = (q.get('n') || '').split(','), b = q.get('b') || '';
    const bi = b.indexOf(':'), bh = bi > 0 ? b.slice(0, bi) : '', ids = bi > 0 ? b.slice(bi + 1).split(',').filter(Boolean).slice(0, 60) : [];
    const mode = c => (c.h === bh && ids.length ? ids : 'all');
    // (v35) Fight conditions
    const C = L.conds(q, F.length);
    const U = await Promise.all(F.map((c, i) => L.fighter(c, { stage: parseInt(g[i], 10), count: parseInt(n[i], 10), mode: mode(c), skill: C.skill[i], zone: C.zone[i] })));
    const ims = await Promise.all(F.map(icon));
    // the page's own address for it (muPath in dx/matchup.js)
    const qs = [];
    if (U.some(u => u.want !== 5)) qs.push('g=' + U.map(u => u.want).join(','));
    if (U.some(u => u.count !== 1)) qs.push('n=' + U.map(u => u.count).join(','));
    const bf = F.find(c => Array.isArray(mode(c)));
    if (bf) qs.push('b=' + bf.h + ':' + ids.map(encodeURIComponent).join(','));
    // (v34) Two groups
    const G = L.groups(F, U, q.get('t'));
    if (G) qs.push('t=' + q.get('t'));
    qs.push(...L.condQuery(C));
    const link = '/matchup/' + F.map(c => c.h).join('/') + (qs.length ? '?' + qs.join('&') : '');
    const opt = { log: true, ambush: C.amb };
    const res = G ? [{ R: Fight.play(G.a, G.b, opt), G: true, who: G }]
      : F.slice(1).map((O, i) => { const uY = U[0], uO = U[i + 1]; return { R: Fight.playPair(uY, uY.count, uO, uO.count, opt), uY, uO, nY: uY.count, nO: uO.count }; });
    return ctx => {
      Object.assign(D.DS, { stage: {}, count: {}, mode: {}, units: {}, skill: {}, zone: {}, amb: C.am });
      F.forEach((c, i) => { D.DS.stage[c.h] = U[i].want; D.DS.count[c.h] = U[i].count; D.DS.mode[c.h] = mode(c); D.DS.units[c.h] = U[i]; D.DS.skill[c.h] = C.skill[i]; D.DS.zone[c.h] = C.zone[i]; });
      D.MU.res = res;
      D.shFrame(ctx, 'Fight matchup', link);
      D.shDrawMatchup(ctx, F, ims);
    };
  }
  // (v34) a comparison of 2 to 5 dinosaurs
  if (seg[0] === 'compare') {
    const es = pick(seg.slice(1)).slice(0, 5);
    if (es.length < 2) return null;
    const F = await Promise.all(es.map(e => L.full(base, e.h)));
    const ims = await Promise.all(F.map(icon));
    const link = '/compare/' + F.map(c => c.h).join('/');
    return ctx => { Object.assign(D.DS, { stage: {}, count: {}, mode: {}, units: {}, skill: {}, zone: {}, amb: '' }); D.shFrame(ctx, 'Compare', link); D.shDrawCompare(ctx, F, ims); };
  }
  if (seg[0] === 'tournament') {
    const es = pick(seg.slice(1)).slice(0, 16);
    if (es.length < 4) return null;
    const F = await Promise.all(es.map(e => L.full(base, e.h)));
    // (v35) Hits that land (k) and Wounds carry over (w)
    const o = L.tourOpts(q);
    const B = L.playBracket(F, o);
    const ims = await Promise.all(F.map(icon));
    const link = '/tournament/' + F.map(c => c.h).join('/') + L.tourQuery(o);
    return ctx => { D.shFrame(ctx, 'Tournament', link); D.shDrawTournament(ctx, F, B, ims); };
  }
  if (seg[0] === 'build') {
    const e = seg[1] && L.byH(seg[1]);
    if (!e) return null;
    const c = await L.full(base, e.h);
    // the build planner's reading of a link (buildState and buildIds in dx/tools.js)
    const want = (q.get('a') || '').split(',').filter(Boolean);
    const sn = parseInt(q.get('s'), 10), subN = sn >= 1 && sn <= (c.sub || []).length ? sn : 0;
    const bySlot = {};
    for (const a of c.ab || []) (bySlot[a[2]] = bySlot[a[2]] || []).push(a);
    const ids = [];
    for (const sl of BUILD_SLOTS) {
      const list = bySlot[sl] || [];
      if (!list.length) continue;
      if (sl === 'other') { ids.push(...list.filter(a => a[4] || want.includes(a[0])).map(a => a[0])); continue; }
      const chosen = list.find(a => want.includes(a[0])), starter = list.find(a => a[4]);
      const v = chosen ? chosen[0] : want.length ? '' : starter ? starter[0] : '';
      if (v) ids.push(v);
    }
    const all = new Map((c.ab || []).map(a => [a[0], a]));
    const used = ids.map(id => all.get(id)).filter(Boolean);
    let marks = 0;
    for (const a of used) if (!a[4] && a[3] != null) marks += Number(a[3]);
    const s = subN ? c.sub[subN - 1] : null;
    if (s && s[2] != null) marks += Number(s[2]);
    const u = Fight.unit(c, { mode: ids });
    const dummy = { h: 'dummy', hp: 1e12, cw: u.cw, armor: 1, stam: 0, rec: 0, atk: [], zones: ['ground'] };
    const dps = u.atk.length ? (1e12 - Fight.sim(u, 1, dummy, 1, { limit: 60 }).b.left) / 60 : 0;
    const qs = [];
    if (ids.length) qs.push('a=' + ids.map(encodeURIComponent).join(','));
    if (subN) qs.push('s=' + subN);
    const link = '/build/' + c.h + (qs.length ? '?' + qs.join('&') : '');
    const im = await icon(c);
    return ctx => { D.shFrame(ctx, 'Build', link); D.shDrawBuild(ctx, { c, used, s, marks, dps }, im); };
  }
  if (seg[0] === 'dinosaurs') {
    const e = seg[1] && L.byH(seg[1]);
    if (!e || seg.length > 2) return null;
    const c = await L.full(base, e.h);
    const im = await icon(c);
    // (v30) u=kmh or u=mph: the speed in a Discord server's units (/settings); the site's own pictures use cm/s
    const unit = ['kmh', 'mph'].includes(q.get('u')) ? q.get('u') : 'game';
    return ctx => { D.shFrame(ctx, c.mod ? 'Modded dinosaur' : 'Dinosaur', '/dinosaurs/' + c.h); D.shDrawDino(ctx, c, im, unit); };
  }
  // (v35) a stat ranking, worked out like the Stat rankings page: official dinosaurs, or official and modded when one
  // of the picked-out dinosaurs is modded; the top 10, or the top 9 and the picked-out dinosaur's own place; cm/s
  if (seg[0] === 'rankings') {
    const R = SITE.ranks || {};
    const key = seg.length === 2 ? Object.keys(R).find(k => R[k][0] === seg[1]) : null;
    const def = key && (SITE.stats || []).find(d => d[0] === key);
    if (!def) return null;
    const hs = pick(String(q.get('d') || '').split(',').filter(Boolean)).slice(0, 5);
    const all = hs.some(e => e.mod);
    const rows = L.rankRows(key, def[4], all);
    if (!rows.length) return null;
    const top = Math.max(...rows.map(x => x.v));
    const P = { title: R[key][1], sub: D.rankPicSub(all, def[4], rows.length),
      rows: D.rankPicRows(rows.map(x => ({ c: x.c, rank: x.rank, t: L.statTxt(def[3], x.v), p: top > 0 ? x.v / top : 0 })), hs) };
    const ims = await Promise.all(P.rows.map(x => icon(x.c)));
    const link = '/rankings/' + seg[1] + (hs.length ? '?d=' + hs.map(e => e.h).join(',') : '');
    return ctx => { D.shFrame(ctx, 'Stat ranking', link); D.shDrawRanking(ctx, P, ims); };
  }
  if (seg[0] === 'mods') {
    const p = seg[1] && seg.length === 2 && L.modPacks().find(x => x.s === seg[1]);
    if (!p) return null;
    let M = null;
    try { M = await L.mods(base); } catch (e) { /* the authors are an extra */ }
    const au = L.packAuthors(p, M);
    const ims = await Promise.all(p.d.slice(0, 12).map(icon));
    return ctx => { D.shFrame(ctx, p.one ? 'Mod' : 'Mod pack', '/mods/' + p.s); D.shDrawPack(ctx, p, au, ims); };
  }
  return null;
}

module.exports = async (req, res) => {
  const fallback = () => {
    res.statusCode = 302;
    res.setHeader('Location', ORIGIN + '/og-image.png');
    res.setHeader('Cache-Control', 'public, s-maxage=300');
    return res.end();
  };
  try {
    const u = new URL(req.url, 'http://x');
    const raw = String(u.searchParams.get('path') || '');
    if (!raw || raw.length > 800) return fallback();
    const i = raw.indexOf('?');
    let path = (i >= 0 ? raw.slice(0, i) : raw).replace(/\/+$/, '');
    try { path = decodeURIComponent(path); } catch (e) { return fallback(); }
    const mp = MAP_PATH.exec(path);
    if (!mp && !/^\/(matchup|tournament|build|dinosaurs|mods|compare|rankings)\/[a-z0-9/_-]+$/.test(path)) return fallback();
    if (busy()) { res.setHeader('Retry-After', '60'); return fallback(); }
    if (mp) {
      const jpg = await mapShot(mp[1], mp[2], mp[3], mp[4], u.searchParams.get('v'));
      if (!jpg) return fallback();
      res.statusCode = 200;
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800');
      return res.end(jpg);
    }
    const base = L.selfBase();
    await L.site(base, false);
    const draw = await picture(base, path, new URLSearchParams(i >= 0 ? raw.slice(i + 1) : ''));
    if (!draw) return fallback();
    fonts();
    const cv = createCanvas(D.SH.W, D.SH.H);
    draw(cv.getContext('2d'));
    const png = await cv.encode('png');
    res.statusCode = 200;
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800');
    return res.end(png);
  } catch (e) {
    console.error(e);
    return fallback();
  }
};
module.exports.picture = picture;
module.exports.mapShot = mapShot;
