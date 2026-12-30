// Shared helpers for the potdinos.com functions (link previews and the Discord bot). Files starting with "_" in api/
// are not functions themselves. Data comes from the site's own published files, so it always matches the site.
const Fight = require('./_fight.js');

const NAME = 'Path of Titans Dinodex';
const ORIGIN = 'https://potdinos.com';
const mem = { at: 0, html: null, index: null, version: null, c: new Map(), icons: null, iconsAt: 0, curves: new Map(), mods: null, modsAt: 0, hist: null, histAt: 0, maps: new Map() };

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
// (v30) the request's settings, kept for the whole answer: speed units chosen with /settings ('game' = cm/s, the
// site's default, 'kmh', 'mph'), the server's mod list and the person's main dinosaur. Set by discord.js per request.
const { AsyncLocalStorage } = require('async_hooks');
const CTX = new AsyncLocalStorage();
const ctx = () => CTX.getStore() || {};
const UNIT_LABEL = { game: 'cm/s', kmh: 'km/h', mph: 'mph' };
const unitOf = () => (UNIT_LABEL[ctx().units] ? ctx().units : 'game');
const speedUnit = () => UNIT_LABEL[unitOf()];
// the site's speedVal: km/h in the data shown in the chosen unit
function speedVal(kmh) { const u = unitOf(); return u === 'mph' ? kmh * 0.621371 : u === 'game' ? Math.round(kmh / 0.036) : kmh; }
const speedTxt = kmh => (kmh == null ? '–' : `${fmtNum(speedVal(kmh))} ${speedUnit()}`);
// (v35) a stat ranking exactly like the site's Stat rankings pages (dx/tools.js rankRows): every dinosaur with the stat
// (official ones, or official and modded with all), best first, dinosaurs with the same value sharing a rank.
// dir: 1 higher is better, -1 lower is better, 0 most first.
function rankRows(key, dir, all) {
  const list = (mem.index || []).filter(e => (all || !e.mod) && e.st && e.st[key] != null);
  const vals = list.map(e => e.st[key]);
  return list.map(e => {
    const v = e.st[key];
    return { c: e, v, rank: 1 + (dir === -1 ? vals.filter(x => x < v).length : vals.filter(x => x > v).length) };
  }).sort((a, b) => a.rank - b.rank || a.c.n.localeCompare(b.c.n));
}
// a stat the way the site writes it (fmtStat): speeds in the chosen unit, cm/s unless /settings says otherwise
function statTxt(unit, v) {
  if (v == null) return '–';
  if (unit === 'spd') return speedTxt(v);
  return fmtNum(v) + (unit ? (unit === '/s' ? '/s' : ' ' + unit) : '');
}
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
  const u = Fight.unit(c, { mode: o.mode || 'all', scaler, stage, skill: o.skill, zone: o.zone });
  u.want = stage; u.count = o.count >= 1 && o.count <= 10 ? o.count : 1;
  return u;
}
// (v35) Fight conditions on a matchup address, as the site's fight matchup reads them (readQuery in dx/matchup.js):
// k=100,75 (how many of each dinosaur's attacks land, in percent: 100, 75, 67 or 50), z=hb (where each one's hits
// land: h head, b body), am=a4 (a ambush by your side, b by theirs; the target 1 standing, 2 sitting, 4 sleeping)
const SKILL_K = { 100: 1, 75: 0.75, 67: 2 / 3, 50: 0.5 };
const skillCode = v => (Math.abs(v - 2 / 3) < 1e-9 ? '67' : { 1: '100', 0.75: '75', 0.5: '50' }[v] || '100');
const SKILL_WORDS = { 100: 'every attack', 75: '3 of 4 attacks', 67: '2 of 3 attacks', 50: 'half its attacks' };
function conds(q, n) {
  const k = String(q.get('k') || '').split(','), z = String(q.get('z') || ''), am = String(q.get('am') || '');
  const amb = /^[ab][124]$/.test(am) ? { side: am[0], pose: +am[1] } : null;
  return {
    skill: Array.from({ length: n }, (_, i) => SKILL_K[k[i]] || 1),
    zone: Array.from({ length: n }, (_, i) => (z.length === n && z[i] === 'h' ? 'head' : 'body')),
    amb, am: amb ? am : '',
  };
}
// the same conditions written back the way the page writes them (muQuery in dx/matchup.js)
function condQuery(C) {
  const q = [];
  if (C.skill.some(v => v < 1)) q.push('k=' + C.skill.map(skillCode).join(','));
  if (C.zone.some(z => z === 'head')) q.push('z=' + C.zone.map(z => (z === 'head' ? 'h' : 'b')).join(''));
  if (C.amb) q.push('am=' + C.am);
  return q;
}
const condOn = C => C.skill.some(v => v < 1) || C.zone.some(z => z === 'head') || !!C.amb;
// "Allosaurus lands 3 of 4 attacks, on the head; Tyrannosaurus strikes first on a sleeping target (×4)"
function condText(C, names, grp) {
  const bits = names.map((nm, i) => (C.skill[i] < 1 || C.zone[i] === 'head' ? `${nm} lands ${SKILL_WORDS[skillCode(C.skill[i])]}${C.zone[i] === 'head' ? ', on the head' : ''}` : null)).filter(Boolean);
  if (C.amb) {
    const sd = C.amb.side === 'a' ? (grp ? 'Your side' : names[0]) : grp ? 'Their side' : names.length === 2 ? names[1] : 'Each opponent';
    bits.push(`${sd} strikes first${C.amb.pose === 4 ? ' on a sleeping target (×4 damage)' : C.amb.pose === 2 ? ' on a sitting target (×2 damage)' : ''}`);
  }
  return bits.join('; ');
}
const who = (U) => (U.count > 1 ? `${U.count} × ` : '') + (U.stage < 5 ? STAGES[U.stage - 1] + ' ' : '') + U.n;
// (v35) with misses: "Allosaurus wins 64% of 200 replays (Tyrannosaurus wins 36%); typical win in 41 s with 34% health left"
function oddsText(R, sA, sB) {
  const O = R.odds, n = O.n, P = x => Fight.oddsPct(x, n), p = Fight.ofReplays(O[O.top], n);
  const others = [['a', `${sA} ${P(O.a)}`], ['b', `${sB} ${P(O.b)}`], ['even', `both go down in ${P(O.even)}`], ['none', `nobody wins within 10 minutes in ${P(O.none)}`]]
    .filter(([w]) => w !== O.top && O[w]).map(x => x[1]);
  const typ = R.winner === 'a' || R.winner === 'b' ? `; typical win in ${secs(R.end)} with ${pct(R[R.winner].left / R[R.winner].full)} health left` : '';
  const lead = O.top === 'a' ? `${sA} ${p}` : O.top === 'b' ? `${sB} ${p}` : `${O.top === 'even' ? 'Both go down' : 'Nobody wins within 10 minutes'} in ${p}`;
  return `${lead}${others.length ? ` (${others.join(', ')})` : ''}${typ}`;
}
function verdict(R, A, B) {
  if (R.odds) return oddsText(R, `${who(A)} win${A.count > 1 ? '' : 's'}`, `${who(B)} win${B.count > 1 ? '' : 's'}`);
  const pA = R.a.left / (R.a.n * R.a.hp), pB = R.b.left / (R.b.n * R.b.hp);
  if (R.winner === 'a') return `${who(A)} win${A.count > 1 ? '' : 's'} in ${secs(R.end)} with ${pct(pA)} ${A.count > 1 ? "of the group's" : ''} health left`.replace('  ', ' ');
  if (R.winner === 'b') return `${who(B)} win${B.count > 1 ? '' : 's'} in ${secs(R.end)} with ${pct(pB)} ${B.count > 1 ? "of the group's" : ''} health left`.replace('  ', ' ');
  if (R.winner === 'even') return `Dead even: both go down at ${secs(R.end)}`;
  return 'Nobody wins within 10 minutes';
}
// (v34) Two groups on a matchup address (t=1212: one digit per dinosaur, the first always 1, someone on each side),
// as the site's fight matchup reads it (readQuery in dx/matchup.js): { a: [{ c, U, n }], b: [...] }, or null
function groups(F, U, t) {
  t = String(t || '');
  if (F.length < 3 || t.length !== F.length || !/^1[12]+$/.test(t) || !t.includes('2')) return null;
  const G = { a: [], b: [] };
  F.forEach((c, i) => G[t[i] === '1' ? 'a' : 'b'].push({ c, U: U[i], n: U[i].count }));
  return G;
}
const sideWho = list => list.map(g => who(g.U)).join(' + ');
function groupVerdict(R, G) {
  if (R.odds) return oddsText(R, `${sideWho(G.a)} win${R.a.n === 1 ? 's' : ''}`, `${sideWho(G.b)} win${R.b.n === 1 ? 's' : ''}`);
  const won = (S, list) => `${sideWho(list)} win${S.n === 1 ? 's' : ''} in ${secs(R.end)} with ${pct(S.left / S.full)} ${S.n === 1 ? '' : "of the group's "}health left`;
  if (R.winner === 'a') return won(R.a, G.a);
  if (R.winner === 'b') return won(R.b, G.b);
  if (R.winner === 'even') return `Dead even: both sides go down at ${secs(R.end)}`;
  return 'Nobody wins within 10 minutes';
}
const groupSlots = list => list.reduce((n, g) => n + g.n * (g.c.gs || 0), 0);
// ---------- tournaments: 4 to 16 dinosaurs, single elimination, exactly like the site's tournament page ----------
// (v35) the matches themselves are Fight.match and Fight.bracket (dx/fight.js), shared with the page. o.skill: how
// many attacks every dinosaur lands; o.wounds: winners keep their wounds into the next round.
const fightMatch = (a, b, o) => Fight.match(a, b, o);
const playBracket = (F, o) => Fight.bracket(F, o);
const bracket = (F, o) => playBracket(F, o).champ;
// a tournament address's settings (k=75&w=1), as the page reads them, and back
const tourOpts = q => ({ skill: SKILL_K[q.get('k')] || 1, wounds: q.get('w') === '1' });
const tourQuery = o => { const q = []; if (o.skill < 1) q.push('k=' + skillCode(o.skill)); if (o.wounds) q.push('w=1'); return q.length ? '?' + q.join('&') : ''; };
// the site's random field: official dinosaurs that can fight on land (v30: or the pool given, such as the official
// dinosaurs plus a server's own mods)
function randomField(n, taken, from) {
  const pool = (from || (mem.index || []).filter(c => !c.mod)).filter(c => Fight.zonesOf(c).includes('ground') && !(taken || []).includes(c.h));
  const out = [];
  while (out.length < n && pool.length) out.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
  return out;
}

// ---------- mod packs, grouped like the site's /mods page ----------
const modKey = c => (c.mod && (c.mod.pack || c.mod.name)) || '';
function modPacks() {
  const by = new Map();
  for (const c of mem.index || []) {
    const s = c.mod ? modSlug(modKey(c)) : '';
    if (!s) continue;
    if (!by.has(s)) by.set(s, { s, n: modKey(c), one: !c.mod.pack, d: [] });
    by.get(s).d.push(c);
  }
  for (const p of by.values()) {
    p.d.sort((a, b) => a.n.localeCompare(b.n));
    p.chg = p.d.reduce((m, c) => (c.chg || '') > m ? c.chg : m, '');
    p.carn = p.d.filter(c => c.d === 'carnivore').length;
    p.herb = p.d.filter(c => c.d === 'herbivore').length;
  }
  return [...by.values()];
}
// a pack's authors, most dinosaurs first
function packAuthors(p, M) {
  const n = new Map();
  for (const c of p.d) { const a = M && M[c.h] && M[c.h][0]; if (a) n.set(a, (n.get(a) || 0) + 1); }
  return [...n.keys()].sort((a, b) => n.get(b) - n.get(a) || a.localeCompare(b));
}

// ---------- the Patch history page's data ----------
async function history(base) {
  if (!mem.hist || Date.now() - mem.histAt > 5 * 60e3) { mem.hist = await getJSON(base + '/data/history.json'); mem.histAt = Date.now(); }
  return mem.hist;
}

// (v38) the newest game update in it: an entry marked "fix" only corrects numbers the site had wrong
const latestUpdate = H => (Array.isArray(H) ? H.find(x => !x.fix) || H[0] : null);

// ---------- maps from Potservers (regions, landmarks, resource spots), the way the site's maps read them ----------
const MAP_IDS = ['gondwa', 'gondwa-tlc', 'panjura', 'riparia'];
const MAP_NAMES = { gondwa: 'Gondwa', 'gondwa-tlc': 'Gondwa TLC', panjura: 'Panjura', riparia: 'Riparia' };
// (v44) the map's id on Potservers, where it is another one, and the maps with places of this site's own (data/<id>-extra.json)
const PS_ID = { 'gondwa-tlc': 'gondwa_tlc' }, EXTRA_MAPS = ['gondwa-tlc'];
const psId = id => PS_ID[id] || id, fromPs = id => MAP_IDS.find(x => psId(x) === id) || '';
// (v47) What the spots on the maps are for, from Alderon's posts and players' reports: shown when you tap one, and by the bot's /map.
// The keys are the items' names in small letters without spaces. The same list is in index.html and api/_lib.js.
const KIND_ABOUT = {
  lookoutpoint: 'Interact here to take in the view. It pays a reward, then it has a cooldown.',
  stirringden: 'A den full of critters. Take the quest, break the den and finish off what comes out.',
  markingtree: 'Scratch this tree for a quest. Your marks stay for a long time and alert other players.',
  decayingtree: 'An old tree to knock over for a quest. After that you can walk on it like a bridge.',
  npcnest: 'An abandoned nest. Some quests have you break it for its rotten eggs or egg shells.',
  questnpc: 'An animal that gives out quests. Walk up and interact.',
  albinocritterquest: 'A rare albino critter can turn up here. Hunt it down before the time is up, for Marks and growth.',
  burrow: 'Dig here to flush out a critter.',
  hotaircolumn: 'Rising warm air that lifts flyers.',
  waterrestorepoint: 'Quests here bring the water quality back up.',
  deliverypoint: 'Delivery quests want their items brought here.',
  waystone: 'Interact here to invite a friend, who can then teleport to you.',
  homecave: 'An entrance to your Home Cave.',
  glowmushrooms: 'Bring them to a Waystone that is recharging to speed it up.',
  krillfeedingarea: 'Clouds of krill, the only food of Leedsichthys.',
  mud: 'Used to build nests.', reeds: 'Used to build nests.', rock: 'Used to build nests.', roots: 'Used to build nests, and food for foragers.', branches: 'Used to build nests.',
  bones: 'Used to build some nests.', kelp: 'Used to build some nests.',
};
const kindAbout = name => KIND_ABOUT[String(name).toLowerCase().replace(/[^a-z0-9]/g, '')] || '';
// (v46) a quest of a community map (a mod): Potservers lists it under the official map it was made from, but it only comes up on servers with that mod
const modQuest = q => /^path_of_titans_mods_/.test(String(q && q.id));
const mapExtra = (id, ms) => (EXTRA_MAPS.includes(id) ? getJSON(`${selfBase()}/data/${id}-extra.json`, ms || 6000).catch(() => null) : Promise.resolve(null));
// (v45) Potservers names a few places after the game's files ("Hunters Thicket", "Coastal Swamp"). These are the names that players see:
// from the game's own quests, the in-game map and the game servers' lists. The same code is in index.html and api/_lib.js.
const GAME_NAMES = { huntersthicket: "Hunter's Thicket", titanspass: "Titan's Pass", talonspoint: "Talon's Point", travelersbasin: "Traveler's Basin", tyrantsgorge: "Tyrant's Gorge",
  twobrothershollow: "Two Brother's Hollow", worldsedgefalls: "World's Edge Falls", coastalswamp: 'Coastland Swamp', craggbluffs: 'Crag Bluffs' };
function gameNames(d) {
  if (!d || typeof d !== 'object') return d;
  const own = p => p && GAME_NAMES[String(p.name || '').toLowerCase().replace(/[^a-z0-9]/g, '')], fix = l => (Array.isArray(l) ? l.map(p => (own(p) ? Object.assign({}, p, { name: own(p) }) : p)) : l);
  return Object.assign({}, d, { regions: fix(d.regions), landmarks: fix(d.landmarks) });
}
// (v44) What this site adds to one of Potservers' maps (data/<map>-extra.json): filters for lakes, caves, land bridges and so on,
// names for the Waystones and Home Caves, and the regions' names in commands. Should Potservers not have the Waystones, Home Caves,
// a region or a landmark, ours fill in. The same code is in index.html and api/_lib.js.
function addExtras(d, x) {
  d = gameNames(d);
  const c = (d && d.coordinates) || {}, b = c.world_bounds;
  if (!x || !b || !Array.isArray(d.markers)) return d;
  const size = +c.size || 500, kx = size / (b.max_x - b.min_x), ky = size / (b.max_y - b.min_y);
  const unit = w => [(w[0] - b.min_x) * kx, (w[1] - b.min_y) * ky], pt = p => (Array.isArray(p) ? [+p[0], +p[1]] : p && typeof p === 'object' && 'x' in p ? [+p.x, +p.y] : null);
  const meters = (p, q) => Math.hypot((p[0] - q[0]) / kx, (p[1] - q[1]) / ky) / 100, flat = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/s$/, '');
  const compass = (p, q) => ['east', 'southeast', 'south', 'southwest', 'west', 'northwest', 'north', 'northeast'][Math.round(Math.atan2(q[1] - p[1], q[0] - p[0]) / Math.PI * 4 + 8) % 8];
  const mine = new Map((x.regions || []).map(r => [flat(r[0]), r])), theirR = d.regions || [], haveR = new Set(theirR.map(r => flat(r.name)));
  const regions = theirR.map(r => { const m = mine.get(flat(r.name)); return m && m[3] ? Object.assign({}, r, { server_name: m[3] }) : r; }).concat((x.regions || []).filter(r => r[1] != null && !haveR.has(flat(r[0])))
    .map(r => ({ id: r[0].toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '_'), name: r[0], center: unit([r[1], r[2]]), world_center: [r[1], r[2]], polygon: [], server_name: r[3], rough: true })));
  const R = regions.map(r => {
    const poly = (r.polygon || []).map(pt).filter(Boolean), xs = poly.map(p => p[0]), ys = poly.map(p => p[1]);
    let a = 0; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += (poly[j][0] + poly[i][0]) * (poly[j][1] - poly[i][1]);
    const box = poly.length > 2 ? [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] : null;
    return { name: String(r.name || r.id), poly, a: Math.abs(a / 2), box, c: pt(r.center) || (box && [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2]) };
  }).filter(r => r.c);
  const inside = (p, r) => { let n = false; for (let i = 0, j = r.poly.length - 1; i < r.poly.length; j = i++) { const v = r.poly[i], w = r.poly[j]; if ((v[1] > p[1]) !== (w[1] > p[1]) && p[0] < (w[0] - v[0]) * (p[1] - v[1]) / (w[1] - v[1]) + v[0]) n = !n; } return n; };
  const regionOf = p => R.filter(r => r.box && inside(p, r)).sort((q, r) => q.a - r.a)[0] || null;
  // the closest pairs of two lists of places first, each place once: for every place of the first list the number of its partner, or -1
  const pairUp = (A, B, max) => {
    const all = [], of = A.map(() => -1), taken = new Set();
    A.forEach((p, i) => { if (p) B.forEach((q, j) => { const m = q ? meters(p, q) : Infinity; if (m <= max) all.push([m, i, j]); }); });
    for (const [, i, j] of all.sort((p, q) => p[0] - q[0])) if (of[i] < 0 && !taken.has(j)) { of[i] = j; taken.add(j); }
    return of;
  };
  const used = new Set(), free = n => { let k = 2, m = n; while (used.has(m)) m = `${n} ${k++}`; used.add(m); return m; };
  // a name from the region: "Triad Falls, north pond", or "Pond north of Triad Falls" outside of every region
  const nameAt = (p, what) => {
    const r = regionOf(p);
    if (r) return free(Math.hypot(p[0] - r.c[0], p[1] - r.c[1]) > 0.15 * Math.max(r.box[2] - r.box[0], r.box[3] - r.box[1]) ? `${r.name}, ${compass(r.c, p)} ${what}` : `${r.name} ${what}`);
    const q = R.slice().sort((s, t) => meters(s.c, p) - meters(t.c, p))[0], N = what.charAt(0).toUpperCase() + what.slice(1);
    return free(q ? `${N} ${compass(q.c, p)} of ${q.name}` : N);
  };
  const theirs = new Set(d.markers.map(m => flat(m.name))), ids = new Set(d.markers.map(m => String(m.id)));
  // Potservers' Waystones and Home Caves are exact; ours are read off the in-game map, so the closest one gets the name
  const markers = d.markers.map(m => {
    const t = (x.places || []).find(q => flat(q.name) === flat(m.name));
    if (!t) return m;
    const pts = (m.points || []).map(pt), of = pairUp(pts, t.spots.map(unit), t.within), s = of.map(j => (j < 0 ? null : t.spots[j]));
    const names = pts.map((p, i) => (s[i] && s[i][2] ? free(s[i][2]) : ''));
    pts.forEach((p, i) => { if (p && !names[i]) names[i] = nameAt(p, s[i] ? s[i][3] : t.spots[0][3]); });
    return Object.assign({}, m, { names, notes: s.map(v => (v && v[4]) || ''), one: m.name, within: t.within });
  });
  const kind = (k, pts, names, note) => ({ id: ids.has(k.id) ? 'own-' + k.id : k.id, name: k.name, one: k.one || k.name, category: k.category, category_name: k.category_name, icon_url: k.icon_url, words: k.words || '', about: k.about || '',
    count: pts.length, points: pts, world_points: k.spots.map(s => [s[0], s[1]]), names, notes: k.spots.map(s => s[note] || ''), rough: true, sign: true });
  const places = d.landmarks || [], own = (x.markers || []).filter(k => !k.not.concat(k.name).some(n => theirs.has(flat(n)))).map(k => {
    const pts = k.spots.map(unit), like = new RegExp(k.named, 'i'), L = places.filter(l => like.test(l.name)), of = pairUp(pts, L.map(l => pt(l.position)), 120);
    // a landmark of the game right there lends its name; then our own names, where they fit the region; then names from the region
    const names = of.map(j => (j < 0 ? '' : free(String(L[j].name))));
    k.spots.forEach((s, i) => { const r = !names[i] && s[3] ? regionOf(pts[i]) : null; if (!names[i] && (!r || flat(r.name) === flat(s[3]))) names[i] = free(s[2]); });
    k.spots.forEach((s, i) => { if (!names[i]) names[i] = nameAt(pts[i], s[4]); });
    return kind(k, pts, names, 5);
  });
  const spare = (x.places || []).filter(t => !theirs.has(flat(t.name))).map(t => { const pts = t.spots.map(unit); return kind(t, pts, t.spots.map((s, i) => (s[2] ? free(s[2]) : nameAt(pts[i], s[3]))), 4); });
  const known = new Set(places.concat(theirR).map(p => flat(p.name)));
  return Object.assign({}, d, {
    markers: spare.concat(own, markers), regions,
    landmarks: places.concat((x.landmarks || []).filter(l => !known.has(flat(l.name))).map(l => ({ id: l.id, name: l.name, position: unit(l.at), radius: 0, world_position: l.at, note: l.note, rough: true }))),
    extra: { old: x.old || null },
  });
}
function mapPoint(p) {
  if (!p) return null;
  if (Array.isArray(p) && p.length >= 2) return [+p[0], +p[1]];
  if (typeof p === 'object' && 'x' in p) return [+p.x, +p.y];
  return null;
}
function polyArea(poly) { let a = 0; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += (poly[j][0] + poly[i][0]) * (poly[j][1] - poly[i][1]); return Math.abs(a / 2); }
function normalizeMap(id, d) {
  if (!d || typeof d !== 'object') return null;
  const size = (d.coordinates && +d.coordinates.size) || 500;
  const k = 500 / size;
  const sc = p => { const q = mapPoint(p); return q && isFinite(q[0]) && isFinite(q[1]) ? [q[0] * k, q[1] * k] : null; };
  const str = v => String(v == null ? '' : v);
  const markers = (Array.isArray(d.markers) ? d.markers : []).map(m => {
    const pts = (Array.isArray(m.points) ? m.points : []).map(sc).filter(Boolean);
    // (v42) spots with a name of their own; rough: read off the in-game map, good to about 20 meters (v44)
    const named = Array.isArray(m.names) && m.names.length === pts.length && Array.isArray(m.world_points) && m.world_points.length === pts.length;
    return { id: str(m.id), name: str(m.name || m.id), cat: str(m.category || 'other'), catName: str(m.category_name || m.category || 'Other'), pts, w: Array.isArray(m.world_points) && m.world_points.length === pts.length ? m.world_points : null,
      ...(named ? { names: m.names.map(str), one: str(m.one || m.name), notes: m.notes || [], about: str(m.about), rough: !!m.rough, within: +m.within || 2 } : {}) };
  }).filter(m => m.id && m.pts.length);
  const regions = (Array.isArray(d.regions) ? d.regions : []).map(r => {
    const poly = (Array.isArray(r.polygon) ? r.polygon : []).map(sc).filter(Boolean);
    let c = sc(r.center);
    if (!c && poly.length) { const xs = poly.map(p => p[0]), ys = poly.map(p => p[1]); c = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]; }
    return { id: str(r.id), name: str(r.name || r.id), c, poly, a: poly.length > 2 ? polyArea(poly) : 0, w: Array.isArray(r.world_center) ? r.world_center : null, tp: str(r.server_name), rough: !!r.rough };
  }).filter(r => r.id && r.c);
  const landmarks = (Array.isArray(d.landmarks) ? d.landmarks : []).map(l => ({ id: str(l.id), name: str(l.name || l.id), p: sc(l.position), w: Array.isArray(l.world_position) ? l.world_position : null, note: str(l.note), rough: !!l.rough }))
    .filter(l => l.id && l.p);
  return { id, name: MAP_NAMES[id] || str(d.name), coords: d.coordinates || {}, markers, regions, landmarks, at: str(d.updated_at), images: Array.isArray(d.images) ? d.images : [] };   // (v30) the site's own map names
}
function mapData(id, ms) {
  if (!MAP_IDS.includes(id)) return Promise.reject(new Error('unknown map'));
  const old = mem.maps.get(id);
  if (old && (old.loading || Date.now() - old.at < 3600e3)) return old.p;
  const p = Promise.all([getJSON('https://potservers.net/api/v1/maps/' + psId(id), ms || 6000), mapExtra(id, ms)]).then(([j, x]) => {
    const d = normalizeMap(id, addExtras(j && j.data, x));
    if (!d) throw new Error('no map data');
    mem.maps.set(id, { p: Promise.resolve(d), at: Date.now() - (x || !EXTRA_MAPS.includes(id) ? 0 : 3000e3), d });   // (v44) without our own places: again in 10 minutes
    return d;
  }, e => {
    if (old && old.d) { mem.maps.set(id, { p: Promise.resolve(old.d), at: Date.now() - 3000e3, d: old.d }); return old.d; }   // keep the last copy, try again in 10 minutes
    mem.maps.delete(id);
    throw e;
  });
  mem.maps.set(id, { p, at: Date.now(), loading: true, d: old && old.d });
  p.then(() => {}, () => {});
  return p;
}
// (v44) "the Gondwa TLC", but "Panjura"
const theMap = id => (id === 'gondwa-tlc' ? 'the ' : '') + MAP_NAMES[id];
// metres between two points on the map, like the site's ruler
function mapMetres(d, a, b) {
  const c = d.coords || {}, size = +c.size || 500, k = 500 / size;
  if (c.meters_per_unit) return Math.hypot((b[0] - a[0]) / k * c.meters_per_unit, (b[1] - a[1]) / k * (c.meters_per_unit_y || c.meters_per_unit));
  const wb = c.world_bounds;
  if (!wb) return null;
  const w = p => [wb.min_x + (p[0] / 500) * (wb.max_x - wb.min_x), wb.min_y + (p[1] / 500) * (wb.max_y - wb.min_y)];
  const A = w(a), B = w(b);
  return Math.hypot(B[0] - A[0], B[1] - A[1]) / (c.world_unit === 'm' ? 1 : 100);
}
function inPoly(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
// the smallest region whose outline holds the point
function regionAt(d, p) {
  let best = null;
  for (const r of d.regions) if (r.poly.length > 2 && inPoly(p, r.poly) && (!best || r.a < best.a)) best = r;
  return best;
}
// (v44) What a map picture shows (the bot's /map, links to the maps): item types by id or name ("albino_critter"), a whole group of them
// ("all-mushrooms"), "landmarks", and "regions" for the region names. Up to five things, each with its own color.
const MAP_LAYERS = 5;
function mapLayers(d, ids) {
  const f = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''), one = s => f(s).replace(/s$/, ''), list = [], seen = new Set();
  let names = false, marks = false;
  for (const raw of ids) {
    const t = f(raw), c = t.replace(/^all/, '');
    if (!t) continue;
    const m = d.markers.find(x => f(x.id) === t) || d.markers.find(x => one(x.name) === one(raw));
    if (m) { if (!seen.has(m.id)) { seen.add(m.id); list.push({ id: m.id, name: m.name, pts: m.pts, rough: !!m.rough, kinds: 1 }); } continue; }
    if (t === 'regions') { names = true; continue; }
    if (t === 'landmarks') { marks = true; continue; }
    const g = d.markers.filter(x => f(x.cat) === c || f(x.catName) === c);
    if (g.length && !seen.has('all-' + g[0].cat)) { seen.add('all-' + g[0].cat); list.push({ id: 'all-' + g[0].cat, name: g[0].catName, pts: g.flatMap(x => x.pts), rough: g.every(x => x.rough), kinds: g.length }); }
  }
  return { list: list.slice(0, MAP_LAYERS), more: Math.max(0, list.length - MAP_LAYERS), names, marks };
}
function mapRegion(d, id) { const f = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''), t = f(id); return (t && (d.regions.find(r => f(r.id) === t) || d.regions.find(r => f(r.name) === t))) || null; }
// the spots that lie in a region; all of them without a region, or when nobody knows its outline
const spotsWithin = (d, r, pts) => (r && r.poly.length > 2 ? pts.filter(p => regionAt(d, p) === r) : pts);
// the address of a map's picture: path is the map page's own address; at: when Potservers last refreshed the map, so that a refresh draws a new one
const mapPicture = (path, at) => { const v = String(at || '').replace(/[^0-9]/g, '').slice(0, 14); return `${ORIGIN}/api/og?path=${encodeURIComponent(path)}${v ? '&v=' + v : ''}`; };
// (v30) the picture the site draws for a page (api/og.js), at the address the link previews use; v= changes with the data
function picture(path) {
  const v = String((mem.version && (mem.version.source_updated || mem.version.updated)) || '').replace(/[^0-9]/g, '').slice(0, 14);
  return `${ORIGIN}/api/og?path=${encodeURIComponent(path)}${v ? '&v=' + v : ''}`;
}
// coordinates written like the site's map popups, and the form /teleport takes
function worldText(w) {
  if (!w) return '';
  const n = x => Math.round(x).toLocaleString('en-US');
  return `X ${n(w[0])} · Y ${n(w[1])}${w.length > 2 && w[2] != null ? ' · Z ' + n(w[2]) : ''}`;
}
function teleportText(w) {
  if (!w) return '';
  const r = x => Math.round(x);
  return `(X=${r(w[0])},Y=${r(w[1])}${w.length > 2 && w[2] != null ? `,Z=${r(w[2])}` : ''})`;
}

module.exports = { Fight, NAME, ORIGIN, mem, selfBase, getText, getJSON, site, byH, modSlug, mods, abilities, full, icons, curves, esc, fmtNum, pct, secs, HAB, dietName, STAGES, and, topSpeed, gameSpeed, abilityCount, dinoDesc, fighter, who, verdict, groups, sideWho, groupVerdict, groupSlots,
  fightMatch, playBracket, bracket, randomField, modKey, modPacks, packAuthors, history, latestUpdate, MAP_IDS, MAP_NAMES, EXTRA_MAPS, psId, fromPs, theMap, modQuest, kindAbout, mapExtra, addExtras, mapData, normalizeMap, mapMetres, regionAt, MAP_LAYERS, mapLayers, mapRegion, spotsWithin, mapPicture, worldText, teleportText,
  CTX, ctx, speedUnit, speedVal, speedTxt, picture, rankRows, statTxt, conds, condQuery, condOn, condText, oddsText, SKILL_K, skillCode, tourOpts, tourQuery };
