'use strict';
// (v38) Does every number on the site still match the game data? This compares the site's own files with Potservers,
// dinosaur by dinosaur: stats, group slots, nests, subspecies and every ability's text, cost and values. Potservers'
// "stats changed" date misses some changes, so this looks at the values themselves. It only reads: nothing on the
// site changes. /api/check is a page with a button; /api/check?part=1 (to 7) answers one part as plain text.
// (v39) &kinds=1 also compares what kind of number each one is (damage, bleed, a condition...), which decides how the fight
// pages use it. (v41) ?maps=1 looks at the maps: does Potservers have one this site doesn't, and what is on each, with this site's own
// places on the Gondwa TLC and where they lie (?maps=short gives only the first part). (v45) ?pictures=1 has a few map pictures drawn.
// (v46) ?quests=gondwa (or another map) compares where the site says its quests are with the quests' own entries: one quest of every place, or with
// &all=1 (v47) every quest. &list=trophy lists that map's quests with this word in their id, type or name. (v39) ?pages=1 asks the site for a few pages the way a phone and a search engine do, and says who gets which copy.
// The roster is split so one part is under 30 requests, and an answer is kept for four minutes, so this can't be
// used to flood Potservers (it allows 120 requests a minute).
const crypto = require('crypto');
const L = require('./_lib.js');
const B = require('./_bot.js');   // (v45) questWhere
const STORE = require('./_store.js');
const API = 'https://potservers.net/api/v1', PARTS = 7, KEEP = 4 * 60e3;
const mem = new Map();   // part -> { at, val }

// ---------- one Potservers dinosaur, written the way the site's files are ----------
const NOISE = new Set(['Recoveries Tick Rate', 'Depletions Tick Rate', 'Rule Group', 'Groupe Rule']);
const SLOT = { 'front limb': 'front_limb', 'back limb': 'back_limb', passive: 'passives' };
const KIND = { damage: 'damage', bleed: 'bleed', venom: 'venom', toxin: 'toxin', fracture: 'fracture', 'bone break': 'bone_break', cooldown: 'cooldown', 'stamina cost': 'stamina_cost', 'stamina gain': 'stamina_gain', range: 'range', knockback: 'knockback', 'carry weight': 'carry_weight', slow: 'slow', 'full charge': 'full_charge', 'hit ramp': 'hit_ramp', 'no jumping': 'no_jumping' };
const r4 = v => (typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v);
const slot = s => { const k = String(s || 'other').trim().toLowerCase(); return SLOT[k] || k.replace(/ /g, '_'); };
function metrics(ms) {
  const out = [];
  for (const m of ms || []) {
    if (!m || NOISE.has(m.name) || (m.name === 'Critter Damage' && m.value === 100)) continue;
    let kind = m.kind == null ? KIND[String(m.name).trim().toLowerCase()] || null : m.kind;
    if (m.kind == null && kind === 'cooldown' && m.unit !== 's' && m.unit != null) kind = null;
    if (kind === 'knockback' && m.value === 0) continue;
    const row = [m.name, r4(m.value), m.unit == null ? null : m.unit, kind];
    if (m.condition) row.push(m.condition);
    while (row[row.length - 1] == null) row.pop();
    out.push(row);
  }
  return out;
}
const ability = a => [a.id, a.name, slot(a.slot), a.unlock_cost == null ? null : a.unlock_cost, a.unlocked_by_default ? 1 : 0, String(a.description || '').trim(), metrics(a.metrics), (a.sub_abilities || []).map(ability)];
function convert(d) {
  const st = {};
  for (const k in d.stats || {}) { const v = d.stats[k]; st[k] = r4(v && typeof v === 'object' ? v.value : v); }
  const hab = d.flying ? 'flyer' : d.aquatic ? ((st.sprint_speed || 0) < 10 ? 'aquatic' : 'semi') : 'land';
  const hot = d.live_hotfix && Array.isArray(d.live_hotfix.curve_rows) ? d.live_hotfix.curve_rows.length : 0;
  return { h: String(d.id).replace(/_/g, '-').toLowerCase(), d: String(d.diet || '').trim().toLowerCase(), hab, gs: d.group_slots, nest: d.nest_materials || [], chg: String(d.stats_changed_at || '').slice(0, 10), hot, v: d.mod ? d.mod.version : null, st,
    sub: (d.subspecies || []).map(s => [s.name, s.description, s.unlock_cost]), ab: (d.abilities || []).map(ability) };
}

// ---------- the differences, one short line each ----------
const same = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= Math.max(1.5e-4, Math.abs(b) * 1e-6) : (a == null ? null : a) === (b == null ? null : b));
const show = v => (v == null ? 'none' : typeof v === 'number' ? String(r4(v)) : JSON.stringify(v));
const chunks = t => String(t).replace(/\s*\n\s*/g, ' / ').match(/.{1,96}(?:\s|$)|.{1,96}/g) || [''];
function compare(c, n, kinds) {
  const out = [];
  if (c.d !== n.d) out.push(`diet ${c.d} -> ${n.d}`);
  if (c.hab !== n.hab) out.push(`habitat ${c.hab} -> ${n.hab}`);
  if (!same(c.gs, n.gs)) out.push(`group slots ${show(c.gs)} -> ${show(n.gs)}`);
  if (JSON.stringify([...(c.nest || [])].sort()) !== JSON.stringify([...n.nest].sort())) out.push(`nest ${(c.nest || []).join(', ')} -> ${n.nest.join(', ')}`);
  for (const k of new Set([...Object.keys(c.st || {}), ...Object.keys(n.st)])) if (!same((c.st || {})[k], n.st[k])) out.push(`${k} ${show((c.st || {})[k])} -> ${show(n.st[k])}`);
  const subs = a => new Map((a || []).map(s => [s[0], s])), so = subs(c.sub), sn = subs(n.sub);
  for (const [k, s] of sn) { const o = so.get(k); if (!o) out.push(`new subspecies ${k}`); else { if (String(o[1] || '').trim() !== String(s[1] || '').trim()) out.push(`subspecies ${k}: "${String(s[1]).slice(0, 80)}"`); if (!same(o[2], s[2])) out.push(`subspecies ${k}: cost ${show(o[2])} -> ${show(s[2])}`); } }
  for (const k of so.keys()) if (!sn.has(k)) out.push(`subspecies ${k} is gone`);
  const walk = (A, B, up) => {
    const o = new Map((A || []).map(a => [a[0], a])), m = new Map((B || []).map(a => [a[0], a]));
    for (const [id, b] of m) {
      const a = o.get(id), at = (up ? up + ' > ' : '') + b[1];
      if (!a) { out.push(`new ability ${at} (${id}, ${b[2]}, ${b[3] == null ? 'free' : b[3] + ' Marks'})`); chunks(b[5]).forEach(t => out.push(`  text: ${t.trim()}`)); for (const x of b[6]) out.push(`  ${x[0]} ${show(x[1])}${x[2] ? ' ' + x[2] : ''}`); continue; }
      if (a[1] !== b[1]) out.push(`${a[1]} is now called ${b[1]}`);
      if (a[2] !== b[2]) out.push(`${at}: slot ${a[2]} -> ${b[2]}`);
      if (!same(a[3], b[3])) out.push(`${at}: cost ${show(a[3])} -> ${show(b[3])}`);
      if (!!a[4] !== !!b[4]) out.push(`${at}: ${b[4] ? 'now' : 'no longer'} a starter`);
      if (String(a[5] || '').trim() !== b[5]) { out.push(`${at}: text changed`); chunks(b[5]).forEach(t => out.push(`  text: ${t.trim()}`)); }
      const mo = new Map((a[6] || []).map(x => [x[0], x])), mn = new Map(b[6].map(x => [x[0], x]));
      const gone = [...mo.values()].filter(x => !mn.has(x[0])), fresh = [...mn.values()].filter(x => !mo.has(x[0]));
      for (const [k, x] of mn) { const y = mo.get(k); if (y && (!same(y[1], x[1]) || !same(y[2], x[2]))) out.push(`${at}: ${k} ${show(y[1])} -> ${show(x[1])}${x[2] ? ' ' + x[2] : ''}`); if (kinds && y && (!same(y[3], x[3]) || !same(y[4], x[4]))) out.push(`${at}: ${k} is ${[y[3], y[4]].filter(Boolean).join(', ') || 'plain'} here, ${[x[3], x[4]].filter(Boolean).join(', ') || 'plain'} on Potservers`); }
      // the same value under another name is a new label, not a new number
      for (const x of fresh.slice()) { const i = gone.findIndex(y => same(y[1], x[1])); if (i >= 0) { out.push(`${at}: label ${gone[i][0]} -> ${x[0]} (${show(x[1])})`); gone.splice(i, 1); fresh.splice(fresh.indexOf(x), 1); } }
      for (const x of fresh) out.push(`${at}: new value ${x[0]} ${show(x[1])}${x[2] ? ' ' + x[2] : ''}`);
      for (const y of gone) out.push(`${at}: ${y[0]} ${show(y[1])} is gone`);
      walk(a[7], b[7], at);
    }
    for (const [id, a] of o) if (!m.has(id)) out.push(`ability ${(up ? up + ' > ' : '') + a[1]} (${id}) is gone`);
  };
  walk(c.ab, n.ab, '');
  return out;
}

// ---------- one part of the roster ----------
async function ask(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'potdinos.com data check (+https://potdinos.com)', Accept: 'application/json' } });
  if (r.status === 429) { const e = new Error('slow down'); e.wait = Math.min(120, parseInt(r.headers.get('retry-after'), 10) || 60); throw e; }
  if (!r.ok) throw new Error('answered ' + r.status);
  return r.json();
}
function partOf(idx, part) {
  const by = f => idx.filter(f).sort((a, b) => a.h.localeCompare(b.h)), off = by(e => !e.mod), mods = by(e => e.mod);
  if (part <= 2) { const k = Math.ceil(off.length / 2); return off.slice((part - 1) * k, part * k); }
  const k = Math.ceil(mods.length / (PARTS - 2)); return mods.slice((part - 3) * k, (part - 2) * k);
}
async function run(part, kinds) {
  const base = L.selfBase(), S = await L.site(base), list = partOf(S.index, part), t0 = Date.now();
  const lines = [], recs = [], missed = [], live = [];
  let source = '', wait = 0;
  if (part === 1) {
    try {
      const j = await ask(API + '/dinos'), ids = new Set(((j && j.data) || []).map(d => String(d.id))), ours = new Set(S.index.map(e => e.id));
      source = (j.meta && j.meta.updated_at) || '';
      for (const id of ids) if (!ours.has(id)) lines.push(`${id} | new on Potservers, not on the site yet`);
      for (const id of ours) if (!ids.has(id)) lines.push(`${id} | no longer on Potservers`);
    } catch (e) { if (e.wait) wait = e.wait; missed.push('the dinosaur list'); }
  }
  const todo = list.slice();
  const one = async () => {
    while (todo.length && !wait) {
      const e = todo.shift();
      try {
        const [c, j] = await Promise.all([L.full(base, e.h), ask(`${API}/dinos/${encodeURIComponent(e.id)}`)]);
        const n = convert(j.data), d = compare(c, n, kinds);
        if (n.hot && !c.hot) live.push(e.h);
        const v = c.mod && n.v != null && !same(c.mod.v, n.v) ? [`mod version ${show(c.mod.v)} -> ${show(n.v)}`] : [];
        if (d.length || v.length) { for (const x of v.concat(d)) lines.push(`${e.h} | ${x}`); recs.push(Object.assign({ id: e.id, only: d.length ? 'values' : 'version' }, n)); }
      } catch (err) { if (err.wait) { wait = err.wait; todo.unshift(e); } else missed.push(e.h); }
    }
  };
  await Promise.all([one(), one(), one(), one(), one(), one()]);
  for (const e of todo) missed.push(e.h);
  const order = new Map(list.map((e, i) => [e.h, i]));
  lines.sort((a, b) => (order.get(a.split(' | ')[0]) || 0) - (order.get(b.split(' | ')[0]) || 0));
  return { part, parts: PARTS, checked: list.length - missed.filter(x => order.has(x)).length, of: list.length, at: new Date().toISOString().slice(0, 19) + 'Z', ms: Date.now() - t0, source, wait, missed, live: live.sort(), lines, recs };
}
async function result(part, kinds) {
  if (kinds) { const m = mem.get('k' + part); if (m && Date.now() - m.at < KEEP) return Object.assign({ cached: true }, m.val); const val = await run(part, true); if (!val.missed.length) mem.set('k' + part, { at: Date.now(), val }); return val; }
  const m = mem.get(part);
  if (m && Date.now() - m.at < KEEP) return Object.assign({ cached: true }, m.val);
  const key = STORE.on() ? STORE.key('check', part) : '';
  if (key) { try { const v = JSON.parse(await STORE.raw(['GET', key], 1500)); if (v) { mem.set(part, { at: Date.parse(v.at) || Date.now(), val: v }); return Object.assign({ cached: true }, v); } } catch (e) { /* no saved answer */ } }
  const val = await run(part);
  if (!val.missed.length) {
    mem.set(part, { at: Date.now(), val });
    if (key) { const s = JSON.stringify(val); if (s.length < 9e5) { try { await STORE.raw(['SET', key, s, 'EX', String(KEEP / 1000)], 2500); } catch (e) { /* kept in memory only */ } } }
  }
  return val;
}
const text = r => [`Part ${r.part} of ${r.parts}: ${r.checked} of ${r.of} dinosaurs compared with Potservers at ${r.at}.`,
  r.source ? `Potservers data from ${r.source}.` : '',
  r.wait ? `Potservers asked to wait ${r.wait} seconds. Try this part again after that.` : '',
  r.missed.length ? `Not checked: ${r.missed.join(', ')}` : '',
  r.lines.length ? `${r.lines.length} line${r.lines.length === 1 ? '' : 's'} (site -> Potservers):` : r.missed.length ? 'No differences in the ones that were checked.' : 'Everything matches.'].filter(Boolean).concat(r.lines,
  (r.live || []).length ? [`For information, not a difference: Potservers read some of these numbers from the live servers: ${r.live.join(', ')}.`] : []).join('\n') + '\n';

// ---------- which copy of a page people and search engines get (v39) ----------
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const SEARCH = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
let pagesMem = null;
async function pagesText() {
  if (pagesMem && Date.now() - pagesMem.at < 60e3) return pagesMem.txt;
  const look = async (path, ua) => {
    try {
      const r = await fetch(L.selfBase() + path, { redirect: 'manual', signal: AbortSignal.timeout(8000), headers: { 'User-Agent': ua, Accept: 'text/html' } }), t = await r.text();
      return `${/<div id="seo">/.test(t) ? 'the search-engine copy' : /id="map-shell"/.test(t) ? 'the site' : 'something else'} (${r.status}, cache ${r.headers.get('x-vercel-cache') || 'unknown'}${r.headers.get('age') ? `, ${r.headers.get('age')} s old` : ''})`;
    } catch (e) { return 'no answer'; }
  };
  const out = [`Which copy of a page do people get? Asked at ${new Date().toISOString().slice(0, 19)}Z.`];
  for (const p of ['/maps/gondwa', '/dinosaurs/allosaurus', '/guides/combat']) {
    out.push(p, `  a phone: ${await look(p, PHONE)}`, `  a search engine: ${await look(p, SEARCH)}`, `  the phone again: ${await look(p, PHONE)}`);
  }
  out.push('A phone should always get the site, and a search engine always its own copy.');
  pagesMem = { at: Date.now(), txt: out.join('\n') + '\n' };
  return pagesMem.txt;
}

// (v45) ?pictures=1: are the map pictures of the bot's /map and of map links drawn? Asks for a few of them and reads their size
let picsMem = null;
function jpegSize(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
    i += m === 0xff ? 1 : 2 + (m >= 0xd0 && m <= 0xd9 ? 0 : b.readUInt16BE(i + 2));
  }
  return null;
}
async function picturesText() {
  if (picsMem && Date.now() - picsMem.at < 60e3) return picsMem.txt;
  const look = async path => {
    const t0 = Date.now();
    try {
      const r = await fetch(`${L.selfBase()}/api/og?path=${encodeURIComponent(path)}`, { redirect: 'manual', signal: AbortSignal.timeout(15000) }), b = Buffer.from(await r.arrayBuffer()), s = r.status === 200 ? jpegSize(b) : null;
      return `${path}: ${s ? `OK, ${s[0]} x ${s[1]} pixels, ${Math.round(b.length / 1024)} KB` : `NOT DRAWN (${r.status}${r.headers.get('location') ? ', the general picture instead' : ''})`}, ${((Date.now() - t0) / 1000).toFixed(1)} s, cache ${r.headers.get('x-vercel-cache') || 'unknown'}`;
    } catch (e) { return `${path}: no answer after ${((Date.now() - t0) / 1000).toFixed(1)} s`; }
  };
  const rows = await Promise.all(['/maps/gondwa-tlc/kinds/albino_critter', '/maps/gondwa-tlc/region/hunters_thicket', '/maps/gondwa', '/maps/panjura', '/maps/riparia'].map(look));
  picsMem = { at: Date.now(), txt: [`Map pictures, asked for at ${new Date().toISOString().slice(0, 19)}Z.`].concat(rows).join('\n') + '\n' };
  return picsMem.txt;
}

// ---------- the maps (v41) ----------
// The site reads Potservers' maps live, so a refresh shows by itself; a new map doesn't, and needs a site update.
let mapsMem = null;
async function mapsRead() {
  if (mapsMem && Date.now() - mapsMem.at < KEEP) return mapsMem.val;
  const got = await Promise.all(L.MAP_IDS.map(id => Promise.all([ask(`${API}/maps/${L.psId(id)}`), L.mapExtra(id)]).then(([j, x]) => ({ id, raw: j.data, x, d: L.normalizeMap(id, L.addExtras(j.data, x)) }), () => ({ id }))));
  let quests = null;
  try { quests = (await ask(API + '/quests')).data; } catch (e) { /* the maps themselves still get checked */ }
  let offered = null;
  try {
    // the ids that the map address takes, from Potservers' own description of its API
    const t = JSON.stringify(await ask(API + '/openapi.json'));
    offered = [...new Set((t.match(/\[(?:"[a-z0-9_-]+",)*"gondwa"(?:,"[a-z0-9_-]+")*\]/g) || []).flatMap(x => JSON.parse(x)))];
  } catch (e) { /* the maps themselves still get checked */ }
  const n = v => v.toLocaleString('en-US'), names = a => [...new Set(a.map(x => x.name))].sort((p, q) => p.localeCompare(q));
  const top = [`Potservers' maps, read at ${new Date().toISOString().slice(0, 19)}Z.`], more = [];
  const extra = (offered || []).filter(x => !L.fromPs(x));
  if (extra.length) top.push(`NEW ON POTSERVERS: ${extra.join(', ')}. Time for a site update.`);
  else if (offered && offered.length) top.push(`No new map: it has ${offered.join(', ')}.`);
  else top.push("Its list of maps couldn't be read. Try again in a minute.");
  for (const m of got) {
    if (!m.d || !m.d.markers.length) { top.push(`${L.MAP_NAMES[m.id]}: no answer. Try again in a minute.`); continue; }
    // this site's own places are listed after Potservers' data
    const d = { ...m.d, markers: m.d.markers.filter(x => !x.rough), landmarks: m.d.landmarks.filter(l => !l.rough), regions: m.d.regions.filter(r => !r.rough) }, c = d.coords || {}, b = c.world_bounds, img = /[?&]v=([\w-]+)/.exec(((m.raw.images || [])[0] || {}).url || '');
    top.push(`${d.name}: fine, last refreshed ${String(m.raw.updated_at || 'at an unknown time').slice(0, 10)}.`);
    more.push('', `${d.name}: refreshed ${m.raw.updated_at || 'at an unknown time'}${b ? `, ${((b.max_x - b.min_x) / 1e5).toFixed(2)} x ${((b.max_y - b.min_y) / 1e5).toFixed(2)} km` : ''}${img ? `, picture ${img[1]}` : ''}.`,
      `${n(d.regions.length)} regions, ${n(d.landmarks.length)} landmarks, ${n(d.markers.length)} item types, ${n(d.markers.reduce((s, x) => s + x.pts.length, 0))} spots, ${n((m.raw.flight_paths || []).length)} flight routes.`,
      `Regions (middle, in map units of 500): ${d.regions.slice().sort((p, q) => p.name.localeCompare(q.name)).map(r => `${r.name} ${Math.round(r.c[0])},${Math.round(r.c[1])}`).join('; ')}`,
      `Landmarks: ${names(d.landmarks).join('; ')}`,
      `Items: ${d.markers.slice().sort((p, q) => p.name.localeCompare(q.name)).map(x => `${x.name} ${x.pts.length}`).join('; ')}`);
    const listed = Array.isArray(quests) ? quests.filter(q => q && q.map === L.psId(m.id)) : [], mine = listed.filter(q => !L.modQuest(q)), mods = listed.filter(L.modQuest), types = [...new Set(mine.map(q => q.type))].sort();
    if (mine.length) more.push(`Quests: ${n(mine.length)} (${types.map(t => `${t} ${mine.filter(q => q.type === t).length}`).join(', ')}).`);
    if (mods.length) more.push(`Quests of community maps (mods) that Potservers lists here and the site leaves out: ${mods.length} (${mods.slice(0, 60).map(questId).join('; ')}${mods.length > 60 ? '; and more' : ''}).`);
    // (v45) quests whose region can't be read from their id (questWhere): a name to add to QUEST_OLD
    const by = new Map(m.d.regions.flatMap(r => [[B.plainPlace(r.id), r], [B.plainPlace(r.name), r]])), lost = mine.filter(q => { const w = /_(?:gather|deliver|mosquito)_/.test(q.id) && B.questWhere(q, m.id, k => by.get(k)); return w && !w.r && !w.spot; }).map(questId);
    if (mine.length) more.push(`Gathering and delivering quests without a known region: ${lost.length}${lost.length ? ` (${lost.slice(0, 60).join('; ')}${lost.length > 60 ? '; and more' : ''})` : ''}.`);
    if (L.EXTRA_MAPS.includes(m.id)) {
      if (!m.x) { more.push("This site's own places couldn't be read."); continue; }
      const all = m.d, where = p => { const r = L.regionAt(all, p); return r ? r.name : 'no region'; }, own = all.markers.filter(k => k.rough), ourR = all.regions.filter(r => r.rough), out = (m.x.markers || []).filter(k => !own.some(o => o.name === k.name)).map(k => k.name);
      more.push(`Regions with an outline: ${all.regions.filter(r => r.poly.length > 2).length} of ${all.regions.length}; with a name for commands: ${all.regions.filter(r => r.tp).length}.${ourR.length ? ` Only ours: ${ourR.map(r => r.name).join(', ')}.` : ''}`,
        `Added by this site: ${own.map(k => `${k.name} ${k.pts.length}`).join('; ')}${out.length ? `. Left out, because Potservers has them: ${out.join(', ')}` : ''}. Landmarks: ${all.landmarks.filter(l => l.rough).map(l => l.name).join(', ') || 'none'}.`);
      for (const k of all.markers.filter(k => k.names)) more.push(`${k.name}, by name: ${k.names.map((s, i) => `${s} [${where(k.pts[i])}]`).join('; ')}`);
    }
  }
  const any = Array.isArray(quests) ? quests.filter(q => q && !q.map) : [];
  if (any.length) more.push('', `Quests without a map: ${any.length}, ${any.filter(L.modQuest).length} of them from mods.`);
  const val = { top, more };
  if (got.every(m => m.d) && offered) mapsMem = { at: Date.now(), val };
  return val;
}

// ---------- where the quests are (v46) ----------
// The site reads a quest's place from its id (questWhere). Every quest's own entry on Potservers has the place too, but that is one request
// for each, so this looks at one quest of every place, 40 places at a time (&page=2 for the next 40).
const questId = q => String(q.id).replace(/^blueprints_quests_|^path_of_titans_mods_/, ''), questsMem = new Map();
let questsBusy = false;
async function questsText(id, page, every) {
  const key = id + '|' + page + (every ? '|all' : ''), hit = questsMem.get(key);
  if (hit && Date.now() - hit.at < KEEP) return hit.txt;
  if (questsBusy) return 'Another check is running. Try again in a few seconds.\n';
  questsBusy = true;
  try {
    const [d, j] = await Promise.all([L.mapData(id, 8000), ask(API + '/quests')]);
    const by = new Map(d.regions.flatMap(r => [[B.plainPlace(r.id), r], [B.plainPlace(r.name), r]])), places = new Map();
    for (const q of (j && j.data) || []) {
      if (!q || q.map !== L.psId(id) || L.modQuest(q)) continue;
      if (every) { places.set(questId(q), { q, w: B.questWhere(q, id, k => by.get(k)) }); continue; }
      const bits = [/_bp_quest_(\w+?)_(?:gather|deliver|mosquito)_/, /_(?:group_any|local_world)_(\w+?)_bp_quest_/].map(re => (re.exec(q.id) || [])[1] || '');
      if (bits.join('') && !places.has(bits.join(', in '))) places.set(bits.join(', in '), { q, w: B.questWhere(q, id, k => by.get(k)) });
    }
    const all = [...places.keys()].sort(), list = all.slice((page - 1) * 40, page * 40), todo = list.slice(), lines = [], missed = [];
    let wait = 0;
    const one = async () => {
      while (todo.length && !wait) {
        const k = todo.shift(), { q, w } = places.get(k);
        try {
          const e = (await ask(`${API}/quests/${encodeURIComponent(q.id)}`)).data || {}, at = e.location || null, r = at && (d.regions.find(x => x.id === String(at.region_id)) || by.get(B.plainPlace(at.name))) || null;
          const ours = w.r ? w.r.name : w.spot || 'no place', theirs = r ? r.name : (at && at.name) || 'no place';
          if (B.plainPlace(ours) !== B.plainPlace(theirs)) lines.push(`${every ? q.name : k}: the site says ${ours}, the quest says ${theirs} (${questId(q)})`);
        } catch (err) { if (err.wait) { wait = err.wait; todo.unshift(k); } else missed.push(k); }
      }
    };
    await Promise.all([one(), one(), one(), one(), one(), one()]);
    const left = missed.concat(todo), n = list.length - left.length;
    const txt = [`Quests on ${L.theMap(id)}: ${every ? 'every quest' : 'one quest of every place'}, its region on the site against the quest's own entry on Potservers, at ${new Date().toISOString().slice(0, 19)}Z.`,
      list.length ? `${every ? 'Quests' : 'Places'} ${(page - 1) * 40 + 1} to ${(page - 1) * 40 + list.length} of ${all.length}${page * 40 < all.length ? ` (&page=${page + 1} for the next)` : ''}, ${n} compared.` : `There are ${all.length} ${every ? 'quests' : 'places'}, so this page is empty.`,
      wait ? `Potservers asked to wait ${wait} seconds. Try again after that.` : '', left.length ? `Not checked: ${left.join('; ')}` : '',
      lines.length ? `${lines.length} ${lines.length === 1 ? 'is' : 'are'} different:` : n ? 'Everything matches.' : ''].filter(Boolean).concat(lines.sort()).join('\n') + '\n';
    if (!left.length) questsMem.set(key, { at: Date.now(), txt });
    return txt;
  } finally { questsBusy = false; }
}

// (v47) the quests of a map with one word in their id, type or name: what a new kind of quest is called in the game's files
async function questList(id, word) {
  const j = await ask(API + '/quests'), w = String(word || '').toLowerCase().slice(0, 60);
  const mine = ((j && j.data) || []).filter(q => q && q.map === L.psId(id) && !L.modQuest(q)), hit = mine.filter(q => `${q.id} ${q.type} ${q.name}`.toLowerCase().includes(w)).sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return `Quests on ${L.theMap(id)}: ${hit.length} of ${mine.length}${w ? ` have "${w.replace(/[^\x20-\x7e]/g, '')}" in their id, type or name` : ''}.\n` + hit.slice(0, 600).map(q => `${questId(q)} | ${q.name} | ${q.type}`).join('\n') + '\n';
}

// ---------- the page ----------
function pageHTML(nonce) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Data check · Path of Titans Dinodex</title>
<style nonce="${nonce}">:root{color-scheme:light dark;--bg:#eef1ec;--card:#fff;--ink:#16211b;--ink2:#55645b;--line:#cfd8d0;--accent:#9a5b12}@media(prefers-color-scheme:dark){:root{--bg:#0d1411;--card:#15201a;--ink:#e8efe9;--ink2:#a5b5aa;--line:#2b3a31;--accent:#e2a75a}}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,sans-serif}main{max-width:820px;margin:0 auto;padding:24px 16px 60px}h1{margin:0 0 6px;font-size:28px}p{margin:0 0 12px}.n{color:var(--ink2);font-size:14px}
button{font:600 15px system-ui,sans-serif;min-height:42px;padding:8px 16px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink);cursor:pointer}button.p{background:var(--accent);border-color:var(--accent);color:var(--bg)}button:disabled{opacity:.55;cursor:default}
.b{display:flex;flex-wrap:wrap;gap:10px;margin:14px 0}progress{accent-color:var(--accent);width:100%;height:10px}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px;font:13.5px/1.5 ui-monospace,Menlo,Consolas,monospace;min-height:60px}#s{font-weight:600}</style></head>
<body><main><h1>Data check</h1><p>Compares every number and ability text on potdinos.com with the current game data on Potservers. It only reads; nothing on the site changes. A full check takes about two minutes, because Potservers limits how fast it can be asked. <b>Check the maps</b> says whether Potservers has a new map, and when each one was last refreshed.</p>
<div class="b"><button class="p" id="go">Check every dinosaur</button><button id="off">Official ones only</button><button id="maps">Check the maps</button><button id="copy" disabled>Copy report</button><button id="save" disabled>Save full report</button></div>
<p id="s" role="status">Not started.</p><progress id="pr" max="1" value="0"></progress><pre id="o" tabindex="0" aria-label="Report"></pre>
<p class="n">Each line reads: what the site has -&gt; what Potservers has. If something changed, copy the report or save the file and send it to whoever updates the site. <a href="/">Back to the site</a></p></main>
<script nonce="${nonce}">(function(){var N=${PARTS},$=function(i){return document.getElementById(i)},all=[],busy=false;
function wait(ms){return new Promise(function(r){setTimeout(r,ms)})}
function say(t){$('s').textContent=t}
function report(){return all.map(function(r){return r.lines.join('\\n')}).filter(Boolean).join('\\n')}
async function part(i){for(var t=0;t<4;t++){try{var r=await fetch('/api/check?part='+i+'&format=json',{cache:'no-store'});var j=await r.json();if(j.wait){say('Potservers asked to wait '+j.wait+' seconds...');await wait(j.wait*1000+500);continue}if(j.missed&&j.missed.length&&t<2){await wait(4000);continue}return j}catch(e){await wait(3000)}}return null}
async function maps(){if(busy)return;busy=true;$('go').disabled=$('off').disabled=$('maps').disabled=$('copy').disabled=$('save').disabled=true;all=[];$('o').textContent='';say('Looking at the maps...');
try{var r=await fetch('/api/check?maps=short',{cache:'no-store'});if(!r.ok)throw 0;$('o').textContent=(await r.text()).trim();say('Maps checked.');$('copy').disabled=false}catch(e){say("The maps couldn\\'t be read. Try again in a minute.")}$('go').disabled=$('off').disabled=$('maps').disabled=false;busy=false}
async function run(n){if(busy)return;busy=true;all=[];$('o').textContent='';$('go').disabled=$('off').disabled=$('maps').disabled=$('copy').disabled=$('save').disabled=true;$('pr').max=n;$('pr').value=0;var bad=0,done=0;
for(var i=1;i<=n;i++){say('Checking part '+i+' of '+n+'...');var t0=Date.now(),j=await part(i);if(j){all.push(j);done+=j.checked;if(j.missed.length)bad+=j.missed.length;if(j.lines.length)$('o').textContent=report()}else bad++;$('pr').value=i;if(i<n&&j&&!j.cached){var left=15500-(Date.now()-t0);if(left>0)await wait(left)}}
var L=all.reduce(function(s,r){return s+r.lines.filter(function(x){return !/\\| mod version /.test(x)}).length},0),V=all.reduce(function(s,r){return s+r.lines.length},0)-L;
say(!done?"Nothing could be checked: Potservers isn\\'t answering right now. Try again in a few minutes.":done+' dinosaurs checked. '+(L?L+' line'+(L===1?'':'s')+' to look at':'Every number matches')+(V?', '+V+' new mod version'+(V===1?'':'s'):'')+'.'+(bad?' '+bad+' could not be checked: try again in a minute.':''));
if(!report())$('o').textContent=bad?'No differences in the ones that were checked.':'Everything matches.';$('copy').disabled=$('save').disabled=false;$('go').disabled=$('off').disabled=$('maps').disabled=false;busy=false}
$('maps').onclick=maps;$('go').onclick=function(){run(N)};$('off').onclick=function(){run(2)};
$('copy').onclick=function(){navigator.clipboard.writeText($('s').textContent+'\\n'+$('o').textContent).then(function(){say('Report copied.')},function(){say('Copying was blocked: select the text below and copy it.')})};
$('save').onclick=function(){var b=new Blob([JSON.stringify({site:'potdinos.com',at:new Date().toISOString(),parts:all},null,1)],{type:'application/json'}),a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='dinodex-data-check.json';a.click();setTimeout(function(){URL.revokeObjectURL(a.href)},5000)};
})();</script></body></html>`;
}

module.exports = async (req, res) => {
  const u = new URL(req.url, 'http://x');
  res.setHeader('X-Robots-Tag', 'noindex');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.statusCode = 405; res.setHeader('Allow', 'GET'); return res.end('Method not allowed'); }
  if (u.searchParams.has('pages')) { res.setHeader('Content-Type', 'text/plain; charset=utf-8'); return res.end(await pagesText()); }
  if (u.searchParams.has('pictures')) { res.setHeader('Content-Type', 'text/plain; charset=utf-8'); return res.end(await picturesText()); }
  if (u.searchParams.has('maps')) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    try { const m = await mapsRead(); return res.end(m.top.concat(u.searchParams.get('maps') === 'short' ? [] : m.more).join('\n') + '\n'); }
    catch (e) { res.statusCode = 502; return res.end("The maps couldn't be read just now. Try again in a minute.\n"); }
  }
  if (u.searchParams.has('quests')) {
    const id = u.searchParams.get('quests'), page = Math.max(1, parseInt(u.searchParams.get('page'), 10) || 1);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    if (!L.MAP_IDS.includes(id)) { res.statusCode = 400; return res.end(`quests is one of ${L.MAP_IDS.join(', ')}.\n`); }
    try { return res.end(u.searchParams.has('list') ? await questList(id, u.searchParams.get('list')) : await questsText(id, page, u.searchParams.has('all'))); } catch (e) { res.statusCode = 502; return res.end("The quests couldn't be read just now. Try again in a minute.\n"); }
  }
  if (!u.searchParams.has('part')) {
    const nonce = crypto.randomBytes(16).toString('base64');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
    return res.end(pageHTML(nonce));
  }
  const part = parseInt(u.searchParams.get('part'), 10);
  if (!(part >= 1 && part <= PARTS)) { res.statusCode = 400; res.setHeader('Content-Type', 'text/plain; charset=utf-8'); return res.end(`part goes from 1 to ${PARTS}.`); }
  try {
    const r = await result(part, u.searchParams.get('kinds') === '1'), json = u.searchParams.get('format') === 'json';
    res.setHeader('Content-Type', json ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8');
    return res.end(json ? JSON.stringify(r) : text(r));
  } catch (e) {
    res.statusCode = 502; res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.end("The check couldn't run just now. Try again in a minute.");
  }
};
module.exports.convert = convert;
module.exports.compare = compare;
