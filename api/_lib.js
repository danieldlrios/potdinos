// Shared helpers for the potdinos.com functions (link previews and the Discord bot). Files starting with "_" in api/
// are not functions themselves. Data comes from the site's own published files, so it always matches the site.
const Fight = require('./_fight.js');

const NAME = 'Path of Titans Dinodex';
const ORIGIN = 'https://potdinos.com';
const mem = { at: 0, html: null, index: null, version: null, c: new Map(), icons: null, iconsAt: 0, curves: new Map(), mods: null, modsAt: 0 };

// Where the functions read the site's own files: always the real site (PREVIEW_BASE overrides it for local tests).
// Never taken from the request's Host or X-Forwarded-Host header: a visitor could fake those to make a function load
// its page and data from somewhere else, and the link-preview answers are cached for everyone.
function selfBase() {
  return process.env.PREVIEW_BASE ? process.env.PREVIEW_BASE.replace(/\/$/, '') : ORIGIN;
}
async function getText(url, ms) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms || 4000), headers: { 'User-Agent': 'potdinos.com (+https://potdinos.com)' } });
  if (!r.ok) throw new Error(url + ' answered ' + r.status);
  return r.text();
}
const getJSON = async (url, ms) => JSON.parse(await getText(url, ms));

// index.json, version.json and index.html, kept for five minutes while the function stays warm
async function site(base, withHtml) {
  if (!mem.index || Date.now() - mem.at > 5 * 60e3) {
    const [index, version] = await Promise.all([getJSON(base + '/data/index.json'), getJSON(base + '/data/version.json').catch(() => ({}))]);
    Object.assign(mem, { index, version, at: Date.now(), html: null, c: new Map() });
  }
  if (withHtml && !mem.html) mem.html = await getText(base + '/index.html');
  return mem;
}
const byH = h => mem.index && mem.index.find(e => e.h === h);
// mod packs: the same addresses as the site (/mods/<slug>, see dx/mods.js) and mods.json ({ h: [author, mod ID] })
const modSlug = t => String(t || '').toLowerCase().replace(/&/g, ' and ').replace(/['\u2019]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
// the ability finder's files: abilities.json (official) and abilities-mods.json, kept like index.json
async function abilities(base, modded) {
  const k = modded ? 'abMod' : 'abOff';
  if (!mem[k] || Date.now() - mem[k + 'At'] > 5 * 60e3) { mem[k] = await getJSON(base + '/data/' + (modded ? 'abilities-mods' : 'abilities') + '.json', 6000); mem[k + 'At'] = Date.now(); }
  return mem[k];
}
async function mods(base) {
  if (!mem.mods || Date.now() - mem.modsAt > 5 * 60e3) { mem.mods = await getJSON(base + '/data/mods.json'); mem.modsAt = Date.now(); }
  return mem.mods;
}
// a dinosaur's full data file, merged with its index entry (like the site does)
function full(base, h) {
  if (!mem.c.has(h)) mem.c.set(h, getJSON(`${base}/data/c/${h}.json`).then(d => Object.assign({}, byH(h), d, { n: byH(h).n })).catch(e => { mem.c.delete(h); throw e; }));
  return mem.c.get(h);
}
// in-game character icons from Potservers (hotlinking is allowed); empty if Potservers is slow or down
async function icons(ms) {
  if (mem.icons && Date.now() - mem.iconsAt < 6 * 3600e3) return mem.icons;
  try {
    const j = await getJSON('https://potservers.net/api/v1/dinos', ms || 2500);
    const m = {};
    for (const d of (j && j.data) || []) if (d && d.id && d.icon_url) m[d.id] = d.icon_url;
    mem.icons = m; mem.iconsAt = Date.now();
  } catch (e) { mem.icons = mem.icons || {}; }
  return mem.icons;
}
// growth curves for younger stages, from Potservers like the site's growth table
async function curves(id, ms) {
  if (mem.curves.has(id)) return mem.curves.get(id);
  try {
    const j = await getJSON('https://potservers.net/api/v1/dinos/' + encodeURIComponent(id), ms || 2500);
    const cv = j && j.data && Array.isArray(j.data.curves) ? j.data.curves : null;
    if (cv) mem.curves.set(id, cv);
    return cv;
  } catch (e) { return null; }
}

// ---------- words and numbers, the way the site writes them ----------
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
function fmtNum(v) {
  if (v == null || Number.isNaN(v)) return '–';
  const a = Math.abs(v);
  if (a >= 1000) return Math.round(v).toLocaleString('en-US');
  const d = a >= 100 ? 0 : a >= 10 ? 1 : a >= 1 ? 2 : 3;
  let s = v.toFixed(d);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s;
}
const pct = x => { const p = x * 100; return (p >= 10 || p === 0 ? Math.round(p) : Math.round(p * 10) / 10) + '%'; };
function secs(t) {
  if (t <= 0) return 'the first hit';
  if (t < 60) return fmtNum(Math.round(t * 10) / 10) + ' s';
  const m = Math.floor(t / 60), s = Math.round(t - m * 60);
  return s ? `${m} min ${s} s` : `${m} min`;
}
const HAB = { land: 'land', semi: 'semi-aquatic', aquatic: 'aquatic', flyer: 'flying' };
const dietName = d => d ? d[0].toUpperCase() + d.slice(1) : 'Unknown';
const STAGES = ['Hatchling', 'Juvenile', 'Adolescent', 'Sub-Adult', 'Adult'];
const and = a => a.length > 1 ? a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1] : a[0] || '';
function topSpeed(c) {
  const st = c.st || {};
  const k = c.hab === 'flyer' && st.fly_speed ? 'fly_speed' : c.hab === 'aquatic' || (c.hab === 'semi' && (st.swim_speed || 0) > (st.sprint_speed || 0)) ? 'swim_speed' : 'sprint_speed';
  return { k, label: { fly_speed: 'flight', swim_speed: 'sprint swim', sprint_speed: 'sprint' }[k], v: st[k] };
}
const gameSpeed = kmh => Math.round(kmh / 0.036);   // km/h in the data -> game units (cm/s), the site's default
function abilityCount(c) { let n = 0; for (const a of c.ab || []) { n++; n += (a[7] || []).length; } return n || c.na || 0; }
function dinoDesc(c) {
  const st = c.st || {}, sp = topSpeed(c), nums = [];
  if (st.health != null) nums.push(`${fmtNum(st.health)} health`);
  if (st.combat_weight != null) nums.push(`${fmtNum(st.combat_weight)} combat weight`);
  if (sp.v != null) nums.push(`${fmtNum(gameSpeed(sp.v))} ${sp.label} speed (cm/s)`);
  return `${c.n} in Path of Titans: ${dietName(c.d).toLowerCase()}, ${HAB[c.hab] || c.hab}${c.mod ? `, from the ${c.mod.pack || c.mod.name} mod` : ''}. ${nums.join(', ')}. ${abilityCount(c)} abilities with exact numbers, group slots ${c.gs}, subspecies and growth stats.`;
}

// ---------- fights, worked out exactly like the site's fight matchup ----------
// opts: stage (1-5), count (1-10), mode ('all' or ability ids); curves are fetched for younger stages
async function fighter(c, o) {
  o = o || {};
  const stage = o.stage >= 1 && o.stage <= 5 ? o.stage : 5;
  let scaler = null;
  if (stage < 5) { const cv = await curves(c.id || c.h.replace(/-/g, '_')); scaler = cv ? Fight.stageScaler(cv, stage) : null; }
  const u = Fight.unit(c, { mode: o.mode || 'all', scaler, stage });
  u.want = stage; u.count = o.count >= 1 && o.count <= 10 ? o.count : 1;
  return u;
}
const who = (U) => (U.count > 1 ? `${U.count} × ` : '') + (U.stage < 5 ? STAGES[U.stage - 1] + ' ' : '') + U.n;
function verdict(R, A, B) {
  const pA = R.a.left / (R.a.n * R.a.hp), pB = R.b.left / (R.b.n * R.b.hp);
  if (R.winner === 'a') return `${who(A)} win${A.count > 1 ? '' : 's'} in ${secs(R.end)} with ${pct(pA)} ${A.count > 1 ? "of the group's" : ''} health left`.replace('  ', ' ');
  if (R.winner === 'b') return `${who(B)} win${B.count > 1 ? '' : 's'} in ${secs(R.end)} with ${pct(pB)} ${B.count > 1 ? "of the group's" : ''} health left`.replace('  ', ' ');
  if (R.winner === 'even') return `Dead even: both go down at ${secs(R.end)}`;
  return 'Nobody wins within 10 minutes';
}
// single elimination with byes, like the site's tournament page
function bracket(F) {
  const units = new Map(F.map(c => [c.h, Fight.unit(c)]));
  const match = (a, b) => {
    const ua = units.get(a.h), ub = units.get(b.h), r = Fight.sim(ua, 1, ub, 1);
    if (r.winner === 'a') return a;
    if (r.winner === 'b') return b;
    const fa = r.a.left / ua.hp, fb = r.b.left / ub.hp;
    return Math.abs(fa - fb) > 1e-9 ? (fa > fb ? a : b) : ua.cw !== ub.cw ? (ua.cw > ub.cw ? a : b) : a;
  };
  let size = 1; while (size < F.length) size *= 2;
  const byes = size - F.length;
  let cur = F.slice();
  if (byes) {
    const sat = F.slice(0, byes), rest = F.slice(byes), wins = [];
    for (let i = 0; i < rest.length; i += 2) wins.push(match(rest[i], rest[i + 1]));
    cur = [];
    for (let i = 0; i < Math.max(sat.length, wins.length); i++) { if (i < sat.length) cur.push(sat[i]); if (i < wins.length) cur.push(wins[i]); }
  }
  while (cur.length > 1) { const nx = []; for (let i = 0; i < cur.length; i += 2) nx.push(match(cur[i], cur[i + 1])); cur = nx; }
  return cur[0];
}

module.exports = { Fight, NAME, ORIGIN, mem, selfBase, getText, getJSON, site, byH, modSlug, mods, abilities, full, icons, curves, esc, fmtNum, pct, secs, HAB, dietName, STAGES, and, topSpeed, gameSpeed, abilityCount, dinoDesc, fighter, who, verdict, bracket };
