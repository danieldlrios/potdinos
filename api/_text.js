'use strict';
// (v38) The words of a page for crawlers that don't run JavaScript (api/page.js puts them in the page's HTML): the
// same published data the page itself shows. The site removes this block as it starts, so people never see it.
const L = require('./_lib.js');
const SITE = require('./_site.json');
const { Fight, ORIGIN, esc, fmtNum } = L;

const SLOT = { other: 'Generic', head: 'Head', front_limb: 'Front Limb', back_limb: 'Back Limb', legs: 'Legs', tail: 'Tail', hide: 'Hide', senses: 'Senses', voice: 'Voice', metabolism: 'Metabolism', passives: 'Passives' };
const official = () => (L.mem.index || []).filter(e => !e.mod).sort((a, b) => a.n.localeCompare(b.n));
const dinoA = e => `<a href="/dinosaurs/${esc(e.h)}">${esc(e.n)}</a>`;
// [[Name]] in a text -> a link to that dinosaur
const linked = html => String(html || '').replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (m, n, t) => { const e = (L.mem.index || []).find(x => x.n === n && !x.mod) || (L.mem.index || []).find(x => x.n === n); return e ? `<a href="/dinosaurs/${esc(e.h)}">${t || n}</a>` : t || n; });
const words = s => linked(esc(s));
const val = m => fmtNum(m[1]) + (m[2] === 's' ? ' s' : m[2] === '%' ? '%' : m[2] === '%/s' ? '%/s' : m[2] === '/s' ? '/s' : m[2] ? ' ' + m[2] : '');
const day = d => { const t = new Date(d + 'T12:00:00Z'); return isNaN(t) ? d : t.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }); };
const marks = v => (v == null ? 'free' : `${Number(v).toLocaleString('en-US')} Marks`);

function abilityHTML(a, sub) {
  const nums = (a[6] || []).filter(m => typeof m[1] === 'number').slice(0, 14).map(m => `${esc(m[0])} ${esc(val(m))}`).join(' · ');
  return `<${sub ? 'h4' : 'h3'}>${esc(a[1])}</${sub ? 'h4' : 'h3'}>${sub ? '' : `<p>${esc(SLOT[a[2]] || a[2])} ability, ${marks(a[3])}${a[4] ? ', starter' : ''}.</p>`}${a[5] ? `<p>${esc(a[5]).replace(/\n+/g, '<br>')}</p>` : ''}${nums ? `<p>${nums}</p>` : ''}${(a[7] || []).map(s => abilityHTML(s, true)).join('')}`;
}
// who it beats and loses to, like the page's Fight matchups (adult against adult, one on one, all attacks)
async function fights(base, c) {
  const others = official().filter(o => o.h !== c.h);
  const F = await Promise.all(others.map(o => L.full(base, o.h).catch(() => null)));
  const me = Fight.unit(c), win = [], lose = [], close = [];
  for (const o of F) {
    if (!o || !Fight.meet(c, o).ok) continue;
    const u = Fight.unit(o), r = Fight.sim(me, 1, u, 1), mine = r.a.left / me.hp, theirs = r.b.left / u.hp;
    if (r.winner === 'a' && mine >= 0.15) win.push([o, mine]); else if (r.winner === 'b' && theirs >= 0.15) lose.push([o, theirs]); else close.push([o, 0]);
  }
  const list = (a, up) => a.sort((p, q) => up * (p[1] - q[1])).map(x => dinoA(x[0])).join(', ') || 'none';
  return `<h2>Who ${esc(c.n)} beats and loses to</h2><p>Adult against adult, one on one, every attack, worked out from the current numbers.</p><ul><li>Beats: ${list(win, -1)}</li><li>Close fights: ${list(close, 1)}</li><li>Loses to: ${list(lose, -1)}</li></ul>`;
}
async function dino(base, h) {
  const c = await L.full(base, h), st = c.st || {};
  const rows = (SITE.stats || []).filter(d => st[d[0]] != null).map(d => {
    const rank = SITE.ranks && SITE.ranks[d[0]];
    return `<tr><th scope="row">${rank ? `<a href="/rankings/${esc(rank[0])}">${esc(d[1])}</a>` : esc(d[1])}</th><td>${esc(L.statTxt(d[3], st[d[0]]))}</td></tr>`;
  });
  const pack = c.mod ? c.mod.pack || c.mod.name : '';
  let vs = '';
  if (!c.mod) { try { vs = await fights(base, c); } catch (e) { /* an extra */ } }
  return `<p>${esc(L.dinoDesc(c))}</p>
${c.mod ? `<p>From the <a href="/mods/${esc(L.modSlug(pack))}">${esc(pack)}</a> mod${c.mod.v != null ? `, mod version ${esc(c.mod.v)}` : ''}.</p>` : ''}
<h2>${esc(c.n)} stats</h2><p>Adult stats. Group slots: ${esc(c.gs)}.</p><table>${rows.join('')}</table>
<h2>${esc(c.n)} abilities</h2>${(c.ab || []).map(a => abilityHTML(a)).join('')}
${(c.sub || []).length ? `<h2>${esc(c.n)} subspecies</h2><ul>${c.sub.map(s => `<li>${esc(s[0])}: ${esc(s[1] || 'cosmetic')}${s[2] != null ? ` (${marks(s[2])})` : ''}</li>`).join('')}</ul>` : ''}
${(c.nest || []).length ? `<h2>${esc(c.n)} nest materials</h2><p>${esc(c.nest.map(x => x[0].toUpperCase() + x.slice(1)).join(', '))}. See the <a href="/guides/nesting">nesting guide</a>.</p>` : ''}
${vs}
<p>More: <a href="/build/${esc(c.h)}">plan a ${esc(c.n)} build</a> · <a href="/guides/stats">what the stats mean</a> · <a href="/rankings">stat rankings</a> · <a href="/patch-history">patch history</a></p>`;
}
async function guide(base, slug, meta) {
  const G = L.mem.guides || (L.mem.guides = await L.getJSON(base + '/data/guides.json'));
  const html = G[slug];
  if (!html) return '';
  const say = { damage: 'A damage calculator for any two dinosaurs is on this page.', calls: 'The full list of calls in the game right now is on this page.', nest: "A finder for each dinosaur's nest materials is on this page.", group: 'A group builder that adds up group slots is on this page.' };
  const body = linked(html).replace(/<div data-widget="([a-z]+)">\s*<\/div>/g, (m, w) => (say[w] ? `<p>${say[w]}</p>` : '')).replace(/<(\/?)h4/g, '<$1h3').replace(/<h3/g, '<h2').replace(/<\/h3>/g, '</h2>');
  return `<p>${esc(meta.desc)}</p>${body}<p>More <a href="/guides">Path of Titans guides</a>: ${Object.keys(SITE.guides).filter(k => k !== slug).map(k => `<a href="/guides/${esc(k)}">${esc(SITE.guides[k].t)}</a>`).join(' · ')}</p>`;
}
function home() {
  const packs = L.modPacks().sort((a, b) => b.d.length - a.d.length || a.n.localeCompare(b.n));
  return `<h2>Every Path of Titans dinosaur</h2><ul>${official().map(e => `<li>${dinoA(e)}: ${esc(L.dietName(e.d).toLowerCase())}, ${fmtNum(e.st.health)} health, ${fmtNum(e.st.combat_weight)} combat weight, ${e.gs} group slot${e.gs === 1 ? '' : 's'}</li>`).join('')}</ul>
<h2>Modded dinosaurs by mod pack</h2><ul>${packs.map(p => `<li><a href="/mods/${esc(p.s)}">${esc(p.n)}</a>: ${p.d.map(dinoA).join(', ')}</li>`).join('')}</ul>`;
}
const updatesHTML = () => (SITE.updates || []).map(u => `<h2>${esc(u.t)}${u.sub ? ` (${esc(u.sub)})` : ''}</h2><p>${esc(u.when || (u.day ? day(u.day) : ''))}</p><ul>${(u.pts || []).map(p => `<li>${words(p)}</li>`).join('')}</ul>${u.note ? `<p>${words(u.note)}</p>` : ''}`).join('');
const upcomingHTML = () => (SITE.upcoming || []).map(g => `<h2>${esc(g.g)}</h2>${g.items.map(x => `<h3>${esc(x.t)}</h3><p>${esc(x.st)}</p><p>${words(x.d)}</p>`).join('')}`).join('');
async function historyHTML(base) {
  const H = await L.history(base);
  return H.map(e => `<h2>${esc(e.title)}</h2><p>${esc(day(e.date))}. ${esc(e.note || '')}</p><p>Changed: ${(e.dinos || []).map(d => (L.byH(d.h) ? dinoA(L.byH(d.h)) : esc(d.n))).join(', ')}.</p>`).join('');
}
async function abilitiesHTML(base) {
  const by = new Map();
  for (const r of await L.abilities(base, false)) { if (!by.has(r[2])) by.set(r[2], []); const e = L.byH(r[0]); if (e && !by.get(r[2]).includes(e)) by.get(r[2]).push(e); }
  return `<h2>Every ability, and who has it</h2><ul>${[...by].sort((a, b) => a[0].localeCompare(b[0])).map(([n, es]) => `<li>${esc(n)}: ${es.map(dinoA).join(', ')}</li>`).join('')}</ul>`;
}
async function mapHTML(id) {
  const d = await L.mapData(id, 3500), name = L.MAP_NAMES[id];
  // (v41) a map of our own: every region, Home Cave and Waystone with its place
  if (d.own) {
    const b = d.coords.world_bounds, at = p => esc(L.worldText([b.min_x + p[0] / 500 * (b.max_x - b.min_x), b.min_y + p[1] / 500 * (b.max_y - b.min_y)].map(n => Math.round(n / 1000) * 1000 || 0)));
    // (v42) every spot has a name
    const list = m => `<h2>${esc(m.name)} on the ${name}</h2><ul>${m.pts.map((p, i) => `<li>${esc((m.names || [])[i] || m.name)}: about ${at(p)}${(m.notes || [])[i] ? `. ${esc(m.notes[i])}` : ''}</li>`).join('')}</ul>`;
    const visits = d.quests.filter(q => q.type === 'exploration').map(q => q.name), hunts = d.quests.filter(q => q.type === 'hunting').map(q => q.name), told = d.quests.filter(q => q.type === 'reported');
    return `<p>The ${name} is a rebuilt Gondwa that you can play next to the <a href="/maps/gondwa">original Gondwa</a> since December 24, 2026. This map has its regions, Waystones, Home Caves, lakes and ponds, hot springs, caves, tunnels, land bridges, quests and the quest spots and resources that players have reported. See the <a href="/guides/maps-guide">map guide</a> for where to find fresh water.</p><h2>Regions of the ${name}</h2><ul>${d.regions.slice().sort((p, q) => p.name.localeCompare(q.name)).map(r => `<li>${esc(r.name)}: about ${at(r.c)}${r.also.length ? `. Also reported here, exact spot unknown: ${esc(r.also.join(', '))}` : ''}</li>`).join('')}</ul>${d.landmarks.length ? `<h2>Landmarks on the ${name}</h2><ul>${d.landmarks.map(l => `<li>${esc(l.name)}: about ${at(l.p)}. ${esc(l.note)}</li>`).join('')}</ul>` : ''}${d.markers.map(list).join('')}
<h2>Quests on the ${name}</h2><p>First visits: ${esc(visits.join(', '))}.</p><p>Hunts: ${esc(hunts.join(', '))}.</p>${told.length ? `<p>Quests that players describe in their bug reports:</p><ul>${told.map(q => `<li>${esc(q.name)}: ${esc(q.text)}</li>`).join('')}</ul>` : ''}
<p>The picture, region names, Home Caves, Waystones, lakes and ponds come from screenshots of the in-game map taken on ${esc(d.own.when)}, so positions are good to about 20 meters. Waystone names and quests come from the game servers' own lists, and caves, tunnels, quest spots and single resources from players' reports to Alderon. The full resource data isn't out yet, so players can add spots on the map themselves. <a href="/updates">What Alderon has said about it</a></p>`;
  }
  const names = a => esc([...new Set(a.map(x => x.name).filter(Boolean))].sort((p, q) => p.localeCompare(q)).join(', '));
  return `<h2>Regions of ${name}</h2><p>${names(d.regions)}.</p>${d.landmarks.length ? `<h2>Landmarks on ${name}</h2><p>${names(d.landmarks)}.</p>` : ''}<h2>Resources and items on the map</h2><p>${names(d.markers)}.</p>`;
}
// who can clamp, pounce on or grapple an adult, and what it can take itself (like /grab)
async function grabHTML(base, h) {
  const c = L.byH(h), G = Fight.grabIndex((await L.abilities(base, false)).concat(c.mod ? await L.abilities(base, true) : [])), cw = c.st.combat_weight, n = v => Math.round(v).toLocaleString('en-US');
  const O = official().filter(o => o.h !== h), say = (o, g) => `<li>${dinoA(o)}: ${esc(g.name)}${g.max ? `, up to ${n(g.max)} combat weight${g.boost ? ` (${n(g.max + g.boost.by)} with ${esc(g.boost.name)})` : ''}` : g.min ? `, ${n(g.min)} combat weight and up` : ''}</li>`;
  const all = O.flatMap(o => ['hold', 'latch', 'grapple'].filter(k => G[o.h] && G[o.h][k]).map(k => [o, G[o.h][k]])), yes = all.filter(([, g]) => Fight.grabs(g, cw) !== 'no'), no = all.filter(([, g]) => Fight.grabs(g, cw) === 'no');
  const mine = G[h] || {};
  return `<p>An adult ${esc(c.n)} has ${n(cw)} combat weight.</p><h2>Can grab ${esc(c.n)}</h2><ul>${yes.map(([o, g]) => say(o, g)).join('') || '<li>Nobody</li>'}</ul><h2>Can't grab ${esc(c.n)}</h2><ul>${no.map(([o, g]) => say(o, g)).join('') || '<li>Every grab works on it</li>'}</ul>
${['hold', 'latch', 'grapple'].filter(k => mine[k]).map(k => `<h2>${esc(c.n)}'s ${esc(mine[k].name)}</h2><p>${mine[k].max || mine[k].min ? `Works on: ${O.filter(o => Fight.grabs(mine[k], o.st.combat_weight) !== 'no').map(dinoA).join(', ') || 'no official adult'}.` : 'No weight limit in the game data.'}</p>`).join('')}`;
}
async function grabIndexHTML(base) {
  const G = Fight.grabIndex(await L.abilities(base, false)), n = v => Math.round(v).toLocaleString('en-US');
  return `<ul>${official().filter(o => G[o.h]).map(o => `<li><a href="/grab/${esc(o.h)}">${esc(o.n)}</a>: ${['hold', 'latch', 'grapple'].filter(k => G[o.h][k]).map(k => { const g = G[o.h][k]; return `${esc(g.name)}${g.max ? ` up to ${n(g.max)} combat weight` : g.min ? ` from ${n(g.min)} combat weight up` : ''}`; }).join(', ')}</li>`).join('')}</ul><p>Check any dinosaur: ${official().map(o => `<a href="/grab/${esc(o.h)}">${esc(o.n)}</a>`).join(', ')}.</p>`;
}
// the records that are a plain stat: the top 5 of each
const recordsHTML = () => [['Fastest on land', 'sprint_speed', 'sprint-speed', c => c.hab !== 'aquatic'], ['Fastest swimmers', 'swim_speed', 0, c => c.hab === 'aquatic' || c.hab === 'semi'], ['Fastest flyers', 'fly_speed'], ['Most health', 'health'], ['Heaviest (combat weight)', 'combat_weight'], ['Toughest armor', 'armor'], ['Fastest healers', 'heal_rate']].map(([t, k, , ok]) => {
  const d = (SITE.stats || []).find(x => x[0] === k);
  return d ? `<h2>${esc(t)}</h2><ol>${L.rankRows(k, d[4], false).filter(x => !ok || ok(x.c)).slice(0, 5).map(x => `<li>${dinoA(x.c)}: ${esc(L.statTxt(d[3], x.v))}</li>`).join('')}</ol>` : '';
}).join('');
const botHTML = () => `<h2>Commands</h2><ul>${require('./_bot.js').COMMANDS.filter(c => c.name !== 'postupdate').map(c => `<li>/${esc(c.name)}: ${esc(c.description)}</li>`).join('')}</ul>`;
const toolsHTML = () => `<ul>${[['updates', 'Game updates'], ['upcoming', "What's coming"], ['matchup', 'Fight matchup'], ['tournament', 'Tournament'], ['matchups', 'Matchup chart'], ['build', 'Build planner'], ['grab', 'Who can grab whom'], ['records', 'Records'], ['rankings', 'Stat rankings'], ['abilities', 'Ability finder'], ['patch-history', 'Patch history'], ['mods', 'Mod packs'], ['server-mods', 'Server mod list'], ['discord', 'Discord bot'], ['quiz', 'Which dinosaur should I play?']].filter(x => SITE.pages[x[0]]).map(([k, t]) => `<li><a href="/${k}">${esc(t)}</a>: ${esc(SITE.pages[k])}</li>`).join('')}</ul>`;
function modsHTML() { return `<ul>${L.modPacks().sort((a, b) => a.n.localeCompare(b.n)).map(p => `<li><a href="/mods/${esc(p.s)}">${esc(p.n)}</a>: ${p.d.map(dinoA).join(', ')}</li>`).join('')}</ul>`; }
function packHTML(slug) {
  const p = L.modPacks().find(x => x.s === slug);
  return p ? `<ul>${p.d.map(e => `<li>${dinoA(e)} (${esc(e.mod.name || '')}, mod version ${esc(e.mod.v)}): ${esc(L.dietName(e.d).toLowerCase())}, ${fmtNum(e.st.health)} health, ${fmtNum(e.st.combat_weight)} combat weight, ${e.gs} group slot${e.gs === 1 ? '' : 's'}</li>`).join('')}</ul>` : '';
}
function rankHTML(slug) {
  const R = SITE.ranks || {}, stats = (SITE.stats || []).filter(d => R[d[0]]);
  if (!slug) return `<ul>${stats.map(d => { const lead = L.rankRows(d[0], d[4], false).filter(x => x.rank === 1); return `<li><a href="/rankings/${esc(R[d[0]][0])}">${esc(R[d[0]][1])}</a>${lead.length === 1 ? `: ${esc(lead[0].c.n)}, ${esc(L.statTxt(d[3], lead[0].v))}` : ''}</li>`; }).join('')}</ul>`;
  const def = stats.find(d => R[d[0]][0] === slug);
  return def ? `<ol>${L.rankRows(def[0], def[4], false).map(x => `<li value="${x.rank}">${dinoA(x.c)}: ${esc(L.statTxt(def[3], x.v))}</li>`).join('')}</ol>` : '';
}

const crumb = list => ({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: list.map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: ORIGIN + path })) });
const GAME = { '@type': 'VideoGame', name: 'Path of Titans', url: 'https://pathoftitans.com/' };
const SITE_LD = { '@type': 'WebSite', name: 'Path of Titans Dinodex', url: ORIGIN + '/' };
// what page.js adds for one address: { body, h1, ld }
async function forPath(base, path, m) {
  const seg = path.split('/').filter(Boolean), top = seg[0] || '';
  const upd = (L.mem.version && L.mem.version.updated) || undefined;
  const pageLd = (type, name, extra) => Object.assign({ '@context': 'https://schema.org', '@type': type, name, description: m.desc, url: ORIGIN + (m.canonical || m.path), inLanguage: 'en', isPartOf: SITE_LD, about: GAME, dateModified: upd }, extra);
  const up = (label, href) => `<p><a href="/">Path of Titans Dinodex</a>${label ? ` › <a href="${href}">${esc(label)}</a>` : ''}</p>`;
  if (!top || (top === 'dinosaurs' && !seg[1])) return { body: `<p>${esc(m.desc)}</p>${home()}` };
  if (top === 'dinosaurs' || top === 'creatures') {
    const e = L.byH(seg[1]);
    return { h1: `${e.n} stats and abilities`, body: up('Dinosaurs', '/dinosaurs') + await dino(base, e.h), ld: [crumb([['Dinodex', '/'], ['Dinosaurs', '/dinosaurs'], [e.n, '/dinosaurs/' + e.h]]), pageLd('WebPage', m.title, { primaryImageOfPage: m.image })] };
  }
  if (top === 'guides' && seg[1]) {
    const t = SITE.guides[seg[1]].t;
    return { h1: t, body: up('Guides', '/guides') + await guide(base, seg[1], m), ld: [crumb([['Dinodex', '/'], ['Guides', '/guides'], [t, '/guides/' + seg[1]]]), pageLd('Article', t, { headline: t, author: { '@type': 'Organization', name: 'Path of Titans Dinodex', url: ORIGIN + '/' }, image: ORIGIN + '/og-image.png' })] };
  }
  if (top === 'maps') {
    const id = seg[1] || 'gondwa', name = L.MAP_NAMES[id];
    let body = '';
    try { body = await mapHTML(id); } catch (e) { /* Potservers is slow or down: the page still has its description */ }
    return { h1: `${name} interactive map`, body: `${up('', '')}<p>${esc(m.desc)}</p>${body}<p>Other maps: ${L.MAP_IDS.filter(x => x !== id).map(x => `<a href="/maps/${x}">${L.MAP_NAMES[x]}</a>`).join(' · ')} · <a href="/guides/maps-guide">Maps guide</a></p>`, ld: [crumb([['Dinodex', '/'], [name + ' map', '/maps/' + id]])] };
  }
  if (top === 'mods' && seg[1]) { const p = L.modPacks().find(x => x.s === seg[1]); return { h1: p.n, body: `${up('Mod packs', '/mods')}<p>${esc(m.desc)}</p>${packHTML(seg[1])}`, ld: [crumb([['Dinodex', '/'], ['Mod packs', '/mods'], [p.n, '/mods/' + p.s]])] }; }
  if (top === 'rankings' && seg[1]) { const t = m.title.split(' · ')[0]; return { h1: t, body: `${up('Stat rankings', '/rankings')}<p>${esc(m.desc)}</p>${rankHTML(seg[1])}`, ld: [crumb([['Dinodex', '/'], ['Stat rankings', '/rankings'], [m.crumb || t, '/rankings/' + seg[1]]])] }; }
  if (top === 'grab' && seg[1]) { const e = L.byH(seg[1]); return { h1: `Who can grab ${e.n}?`, body: `${up('Who can grab whom', '/grab')}<p>${esc(m.desc)}</p>${await grabHTML(base, e.h)}`, ld: [crumb([['Dinodex', '/'], ['Who can grab whom', '/grab'], [e.n, '/grab/' + e.h]])] }; }
  const t = m.title.split(' · ')[0], body = { guides: () => `<ul>${Object.keys(SITE.guides).map(k => `<li><a href="/guides/${esc(k)}">${esc(SITE.guides[k].t)}</a>: ${esc(SITE.guides[k].s)}</li>`).join('')}</ul>`,
    updates: updatesHTML, upcoming: upcomingHTML, 'patch-history': () => historyHTML(base), abilities: () => abilitiesHTML(base), tools: toolsHTML, mods: modsHTML, rankings: () => rankHTML(''), records: recordsHTML, grab: () => grabIndexHTML(base), discord: botHTML }[top];
  let text = '';
  if (body) { try { text = await body(); } catch (e) { /* the description is enough */ } }
  return { h1: t, body: `${up('', '')}<p>${esc(m.desc)}</p>${text}`, ld: [crumb([['Dinodex', '/'], [m.crumb || t, '/' + top]])] };
}
module.exports = { forPath };
