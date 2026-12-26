// Link previews and search engines. vercel.json sends link-preview bots (Discord, X, Facebook, Slack, WhatsApp...)
// and search crawlers here; people get the static page as usual. This serves the same index.html with the page's own
// title, description, preview image and address, plus the page's own text (api/_text.js) for crawlers that don't run
// JavaScript: a dinosaur's stats and abilities, a guide, the game updates. The site removes that block as it starts.
// A fight matchup link previews its result. Unknown addresses answer 404.
// (v39) This copy is only for them, at the same address people use, so no shared cache may keep it: Vercel's would file it
// under the address alone and could hand it to a person. If one gets it anyway, the site turns it back into the normal
// page as it starts (boot() in index.html), so tell boot() about anything new that is changed here.
const L = require('./_lib.js');
const SITE = require('./_site.json');
const T = require('./_text.js');
const { Fight, NAME, ORIGIN, esc, fmtNum } = L;

function setTag(html, re, tag) { return re.test(html) ? html.replace(re, () => tag) : html; }
function inject(html, m) {
  const url = ORIGIN + m.path;
  let s = html;
  s = setTag(s, /<title>[^<]*<\/title>/, `<title>${esc(m.title)}</title>`);
  s = setTag(s, /<meta name="description" content="[^"]*">/, `<meta name="description" content="${esc(m.desc)}">`);
  s = setTag(s, /<meta property="og:title" content="[^"]*">/, `<meta property="og:title" content="${esc(m.ogTitle || m.title)}">`);
  s = setTag(s, /<meta property="og:description" content="[^"]*">/, `<meta property="og:description" content="${esc(m.desc)}">`);
  s = setTag(s, /<meta property="og:url" content="[^"]*">/, `<meta property="og:url" content="${esc(url)}">`);
  if (m.image) {
    s = setTag(s, /<meta property="og:image" content="[^"]*">/, `<meta property="og:image" content="${esc(m.image)}">`);
    s = setTag(s, /<meta property="og:image:alt" content="[^"]*">/, `<meta property="og:image:alt" content="${esc(m.imageAlt || m.title)}">`);
    // a result picture (api/og.js) keeps the page's 1200 x 630 size and the large card; an icon is a small square
    // (v44) a map's picture is as wide as it is high, and more
    if (!m.wide || m.tall) {
      s = s.replace(/<meta property="og:image:width" content="[^"]*">\n?/, '').replace(/<meta property="og:image:height" content="[^"]*">\n?/, '');
      if (!m.wide) s = setTag(s, /<meta name="twitter:card" content="[^"]*">/, '<meta name="twitter:card" content="summary">');
    }
  }
  const extra = [`<link rel="canonical" href="${esc(ORIGIN + (m.canonical || m.path))}">`,
    `<meta name="twitter:title" content="${esc(m.ogTitle || m.title)}">`, `<meta name="twitter:description" content="${esc(m.desc)}">`];
  if (m.noindex) extra.push('<meta name="robots" content="noindex, follow">');
  if (m.ld && m.ld.length) extra.push(`<script type="application/ld+json">${JSON.stringify(m.ld.length > 1 ? m.ld : m.ld[0]).replace(/</g, '\\u003c')}</script>`);
  s = s.replace('</head>', () => extra.join('\n') + '\n</head>');
  // (v38) the text goes at the top of <main>, under the page's own heading
  if (m.body) {
    if (m.h1) {
      s = s.replace('<h1>Path of Titans <span class="accent">Dinodex</span></h1>', '<p id="hero-name"><b>Path of Titans Dinodex</b></p>');
      s = s.replace('<h1 id="page-h1" class="sr-only" hidden></h1>', () => `<h1 id="page-h1">${esc(m.h1)}</h1>`);
      s = s.replace('<section id="roster-view">', '<section id="roster-view" hidden>');
      s = s.replace('<header class="hero" id="hero">', '<header class="hero" id="hero" hidden>');
    }
    s = s.replace('<section id="roster-view"', () => `<div id="seo">${m.body}</div>\n  <section id="roster-view"`);
  }
  return s;
}

const parsePath = raw => {
  let p = String(raw || '/');
  if (!p.startsWith('/')) p = '/' + p;
  const [path, q] = p.split('?');
  let clean = path.replace(/\/+$/, '') || '/';
  try { clean = decodeURIComponent(clean); } catch (e) { /* keep it */ }
  return { path: clean, q: new URLSearchParams(q || '') };
};

async function metaFor(base, path, q) {
  const S = await L.site(base, true);
  const seg = path.split('/').filter(Boolean);
  const top = seg[0] || '';
  const home = { title: `${NAME} · Dinosaur stats, abilities, maps and guides`, desc: SITE.homeDesc, path: '/' };
  const iconOf = async c => { const m = await L.icons(); return m[c.id] || null; };
  // the result picture for this exact address (api/og.js); v= changes with the data, so an update draws a new one
  const v = String((S.version && (S.version.source_updated || S.version.updated)) || '').replace(/[^0-9]/g, '').slice(0, 14);
  const picture = p => `${ORIGIN}/api/og?path=${encodeURIComponent(p)}${v ? '&v=' + v : ''}`;
  // the query as the site writes it (commas and colons left plain), for the picture's address
  const plainQ = () => { const t = [...q.entries()].map(([k, x]) => encodeURIComponent(k) + '=' + encodeURIComponent(x).replace(/%2C/gi, ',').replace(/%3A/gi, ':')).join('&'); return t ? '?' + t : ''; };
  if (!top) return home;
  if (top === 'dinosaurs' || top === 'creatures') {
    if (!seg[1]) return Object.assign({}, home, { path: '/dinosaurs', canonical: '/' });
    const e = L.byH(seg[1]);
    if (!e) return null;
    const c = await L.full(base, e.h);
    return {
      title: `${c.n} stats and abilities · ${NAME}`, ogTitle: `${c.n} · Path of Titans`, desc: L.dinoDesc(c), path: '/dinosaurs/' + c.h,
      // (v27) the large picture: the dinosaur with its key stats (api/og.js)
      image: picture('/dinosaurs/' + c.h), wide: true, imageAlt: `${c.n} in Path of Titans: in-game icon and key stats`,
    };
  }
  if (top === 'matchup') {
    const hs = []; for (const h of seg.slice(1)) { const e = L.byH(h); if (e && !hs.includes(e)) hs.push(e); }
    if (!hs.length) return { title: `Fight matchup · ${NAME}`, desc: SITE.pages.matchup, path: '/matchup', noindex: true };
    const F = await Promise.all(hs.slice(0, 4).map(e => L.full(base, e.h)));
    const g = (q.get('g') || '').split(','), n = (q.get('n') || '').split(','), b = q.get('b') || '';
    const bi = b.indexOf(':'), bh = bi > 0 ? b.slice(0, bi) : '', ids = bi > 0 ? b.slice(bi + 1).split(',').filter(Boolean) : [];
    // (v35) Fight conditions: k (hits that land), z (head hits), am (an ambush)
    const C = L.conds(q, F.length);
    const U = await Promise.all(F.map((c, i) => L.fighter(c, { stage: parseInt(g[i], 10), count: parseInt(n[i], 10), mode: c.h === bh && ids.length ? ids : 'all', skill: C.skill[i], zone: C.zone[i] })));
    const names = F.map(c => c.n);
    let desc = `Path of Titans fight matchup: ${L.and(names)}.`;
    const how = L.condOn(C) ? `Fight conditions: ${L.condText(C, names, false)}. ` : '';
    // (v34) Two groups
    const G = L.groups(F, U, q.get('t'));
    if (G) {
      const R = Fight.play(G.a, G.b, { ambush: C.amb });
      desc = `${L.groupVerdict(R, G)}. ${L.condOn(C) ? `Fight conditions: ${L.condText(C, names, true)}. ` : ''}Two groups worked out from current game data with every attack; open it for the fight log and to watch the fight hit by hit.`;
      const title = `${L.sideWho(G.a)} vs ${L.sideWho(G.b)} · Fight matchup`;
      return { title, desc, path: path + (q.toString() ? '?' + q.toString() : ''), canonical: path, noindex: true, image: picture(path + plainQ()), wide: true, imageAlt: desc };
    }
    if (U.length > 1) {
      const R = Fight.playPair(U[0], U[0].count, U[1], U[1].count, { ambush: C.amb });
      desc = `${L.verdict(R, U[0], U[1])}${U.length > 2 ? `, and ${U.length - 2} more in this matchup` : ''}. ${how}Worked out from current game data with every attack; open it for the fight log, group fights and who gets away if one runs.`;
    }
    const full = path + (q.toString() ? '?' + q.toString() : '');
    if (U.length > 1) return { title: `${U.map(L.who).join(' vs ')} · Fight matchup`, desc, path: full, canonical: path, noindex: true, image: picture(path + plainQ()), wide: true, imageAlt: desc };
    return { title: `${U.map(L.who).join(' vs ')} · Fight matchup`, desc, path: full, canonical: path, noindex: true, image: await iconOf(F[0]), imageAlt: `${F[0].n} in-game icon` };
  }
  if (top === 'compare') {
    const hs = []; for (const h of seg.slice(1)) { const e = L.byH(h); if (e && !hs.includes(e)) hs.push(e); }
    if (!hs.length) return null;
    const names = hs.slice(0, 5).map(e => e.n);
    // (v34) the comparison picture (api/og.js), like the fight matchup's
    const cdesc = `Compare ${L.and(names)} in Path of Titans side by side: every stat, ability kit and group slot cost.`;
    if (hs.length >= 2) return { title: `${names.join(' vs ')} · ${NAME}`, desc: cdesc, path, noindex: true, image: picture('/compare/' + hs.slice(0, 5).map(e => e.h).join('/')), wide: true, imageAlt: `${names.join(' vs ')}: key stats side by side` };
    return { title: `${names.join(' vs ')} · ${NAME}`, desc: cdesc, path, noindex: true, image: await iconOf(hs[0]) };
  }
  if (top === 'tournament') {
    const hs = []; for (const h of seg.slice(1)) { const e = L.byH(h); if (e && !hs.includes(e)) hs.push(e); }
    if (hs.length < 4) return { title: `Dinosaur tournament · ${NAME}`, desc: SITE.pages.tournament, path: '/tournament', noindex: true };
    const F = await Promise.all(hs.slice(0, 16).map(e => L.full(base, e.h)));
    // (v35) Hits that land (k) and Wounds carry over (w)
    const o = L.tourOpts(q);
    const champ = L.bracket(F, o);
    const set = [o.skill < 1 ? `${{ 75: '3 of 4', 67: '2 of 3', 50: 'half of' }[L.skillCode(o.skill)]} the attacks landing` : '', o.wounds ? 'wounds carrying over between rounds' : ''].filter(Boolean);
    return { title: `${F.length}-dinosaur tournament · ${NAME}`, desc: `Champion: ${champ.n}. A single-elimination tournament of ${L.and(F.map(c => c.n))}, worked out from current Path of Titans game data${set.length ? ' with ' + set.join(' and ') : ''}.`, path: path + L.tourQuery(o), canonical: path, noindex: true, image: picture(path + L.tourQuery(o)), wide: true, imageAlt: `${champ.n} wins a ${F.length}-dinosaur tournament` };
  }
  if (top === 'build') {
    const e = seg[1] && L.byH(seg[1]);
    if (seg[1] && !e) return null;   // (v38) no such dinosaur: a real 404
    if (!e) return { title: `Build planner · ${NAME}`, desc: SITE.pages.build, path: '/build' };
    const c = await L.full(base, e.h);
    const want = (q.get('a') || '').split(',').filter(Boolean);
    const chosen = (c.ab || []).filter(a => want.includes(a[0]));
    let marks = 0; for (const a of chosen) if (!a[4] && a[3] != null) marks += Number(a[3]);
    const si = parseInt(q.get('s'), 10), sub = si >= 1 ? (c.sub || [])[si - 1] : null;
    if (sub && sub[2] != null) marks += Number(sub[2]);
    return { title: `${c.n} build · ${NAME}`, desc: chosen.length ? `${c.n} build: ${chosen.map(a => a[1]).join(', ')}${sub ? `, ${sub[0]} subspecies` : ''}. ${marks.toLocaleString('en-US')} Marks to unlock.` : `Plan a ${c.n} build in Path of Titans: abilities for each slot, subspecies, total Marks and damage.`, path: path + (q.toString() ? '?' + q.toString() : ''), canonical: path, noindex: true, image: picture(path + plainQ()), wide: true, imageAlt: `${c.n} build` };
  }
  if (top === 'guides') {
    if (!seg[1]) return { title: `Guides · ${NAME}`, desc: SITE.pages.guides, path: '/guides' };
    const gd = SITE.guides[seg[1]];
    if (!gd) return null;
    return { title: `${gd.t}: Path of Titans guide · Dinodex`, desc: gd.s, path: '/guides/' + seg[1] };
  }
  if (top === 'maps') {
    const id = seg[1] || 'gondwa', m = SITE.maps[id];
    if (!m) return null;
    let pic = '/maps/' + id, alt = `${m.name} in Path of Titans with its regions`;   // (v44) the picture (api/og.js): the map with what the link is about
    // (v42) a link to one place says which one; (v44) on every map, for regions, landmarks, item types and single spots
    if (seg[3]) {
      try {
        const d = await L.mapData(id, 3000), flat = t => String(t).toLowerCase().replace(/[^a-z0-9]/g, ''), want = flat(decodeURIComponent(seg[3])), on = `on ${L.theMap(id)} in Path of Titans`;
        const by = list => list.find(x => flat(x.id) === want || flat(x.name) === want), kind = k => d.markers.find(x => flat(x.id) === flat(k)) || d.markers.find(x => flat(x.id) === flat(k).replace(/sea$/, '') || flat(x.name) === flat(k));
        let hit = null;
        if (seg[2] === 'region') { const r = by(d.regions); hit = r && { n: r.name, d: `${r.name}, a region ${on}: what is in it and where it is.` }; if (r) pic = `/maps/${id}/region/${encodeURIComponent(r.id)}`; }
        else if (seg[2] === 'landmark') { const l = by(d.landmarks), r = l && L.regionAt(d, l.p); hit = l && { n: l.name, d: `${l.name}, a landmark ${r ? `in ${r.name} ` : ''}${on}.` }; if (l) pic = `/maps/${id}/kinds/landmarks${r ? '/' + encodeURIComponent(r.id) : ''}`; }
        else if (seg[2] === 'kinds') {
          const ks = decodeURIComponent(seg[3]).split(',').slice(0, 20).map(t => (kind(t) || { id: t }).id), W = L.mapLayers(d, ks), names = W.list.map(l => l.name).concat(W.marks ? ['Landmarks'] : []), r = seg[4] && L.mapRegion(d, seg[4]), at = r ? ` in ${r.name}` : '';
          if (names.length) pic = `/maps/${id}/kinds/${ks.map(encodeURIComponent).join(',')}${r ? '/' + encodeURIComponent(r.id) : ''}`;
          hit = names.length && names.length <= 4 && { n: L.and(names) + at, d: `${L.and(names)}${at}: every spot ${on}, on the interactive map with found tracking.` };
        }
        else if (seg[2] === 'item' && seg[4]) {
          const k = kind(decodeURIComponent(seg[3])), [x, y] = seg[4].split(',').map(Number);
          let i = -1, best = k ? (k.within || 2) * 100 : 0;
          if (k && k.w) k.w.forEach((w, j) => { const far = Math.hypot(w[0] - x, w[1] - y); if (far <= best) { best = far; i = j; } });
          const r = i >= 0 && L.regionAt(d, k.pts[i]), own = i >= 0 && k.names && k.names[i];
          if (i >= 0) pic = `/maps/${id}/kinds/${encodeURIComponent(k.id)}${r ? '/' + encodeURIComponent(r.id) : ''}`;
          if (i >= 0) hit = { n: own || k.name + (r ? ` in ${r.name}` : ''), d: `${own || k.name}${r && !(own || '').includes(r.name) ? ` in ${r.name}` : ''} ${on}${own && k.notes[i] ? `. ${k.notes[i].replace(/\.$/, '')}` : ''}.` };
        }
        if (hit) return { title: `${hit.n} · ${m.name} map · ${NAME}`, desc: hit.d, path: encodeURI(path), canonical: '/maps/' + id, image: picture(pic), wide: true, tall: true, imageAlt: hit.d };
      } catch (e) { /* the map's own title then */ }
    }
    return { title: `${m.name} interactive map · ${NAME}`, desc: m.desc, path: '/maps/' + id, image: picture(pic), wide: true, tall: true, imageAlt: alt };
  }
  if (top === 'mods' && seg[1]) {
    const members = (S.index || []).filter(e => e.mod && L.modSlug(e.mod.pack || e.mod.name) === seg[1]).sort((a, b) => a.n.localeCompare(b.n));
    if (!members.length) return null;
    const m0 = members[0].mod, one = !m0.pack, name = m0.pack || m0.name;
    let au = [];
    try {
      const M = await L.mods(base), n = new Map();
      for (const e of members) { const a = M && M[e.h] && M[e.h][0]; if (a) n.set(a, (n.get(a) || 0) + 1); }
      au = [...n.keys()].sort((a, b) => n.get(b) - n.get(a) || a.localeCompare(b));
    } catch (e) { /* the authors are an extra */ }
    const names = members.map(e => e.n);
    const list = names.length > 8 ? `${names.slice(0, 8).join(', ')} and ${names.length - 8} more` : L.and(names);
    const desc = one ? `${name}: a Path of Titans mod${au.length ? ' by ' + L.and(au) : ''} that adds ${names[0]}. Stats, abilities and the mod version its numbers come from.`
      : `${name}: a Path of Titans mod pack${au.length ? ' by ' + L.and(au) : ''} with ${names.length} dinosaurs: ${list}. Stats, abilities and the mod version for each.`;
    return {
      title: `${name} ${one ? 'mod' : 'mod pack'} · ${NAME}`, desc, path: '/mods/' + seg[1], image: picture('/mods/' + seg[1]), wide: true, imageAlt: `${name}: ${one ? 'a Path of Titans mod' : 'a Path of Titans mod pack'} and its dinosaurs`,
    };
  }
  // (v35) Stat rankings: the list of stats, and each stat's full ranking (?d= picks dinosaurs out, as on the site)
  if (top === 'rankings') {
    const R = SITE.ranks || {}, stats = (SITE.stats || []).filter(d => R[d[0]]);
    if (!seg[1]) {
      return { title: `Stat rankings · ${NAME}`, desc: SITE.pages.rankings, path: '/rankings' };
    }
    const def = seg.length === 2 ? stats.find(d => R[d[0]][0] === seg[1]) : null;
    if (!def) return null;
    const [key, , , unit, dir] = def, name = R[key][1], lower = name.charAt(0).toLowerCase() + name.slice(1);
    const hs = []; for (const h of String(q.get('d') || '').split(',')) { const e = L.byH(h); if (e && !hs.includes(e) && hs.length < 5) hs.push(e); }
    // a modded dinosaur is ranked against everyone, as on its own page
    const all = hs.some(e => e.mod);
    const rows = L.rankRows(key, dir, all), lead = rows.filter(x => x.rank === 1);
    const desc = `Every ${all ? 'official and modded' : 'official'} Path of Titans dinosaur ranked by ${lower}${lead.length === 1 ? `: ${lead[0].c.n} is first with ${L.statTxt(unit, lead[0].v)}` : ''}.`;
    const pos = hs.map(e => { const x = rows.find(r => r.c === e); return x ? `${e.n}: ${dir === 0 ? '' : `#${x.rank} of ${rows.length}, `}${L.statTxt(unit, x.v)}` : null; }).filter(Boolean);
    const link = '/rankings/' + seg[1] + (hs.length ? '?d=' + hs.map(e => e.h).join(',') : '');
    return {
      title: `Path of Titans ${{ food: 'food duration', water: 'water duration' }[seg[1]] || lower} rankings · Dinodex`, crumb: name, desc: pos.length ? `${pos.join('. ')}. ${desc}` : desc, path: link, canonical: '/rankings/' + seg[1],
      image: picture(link), wide: true, imageAlt: `${name}: the top 10 Path of Titans dinosaurs${hs.length ? ` and where ${L.and(hs.map(e => e.n))} ${hs.length === 1 ? 'places' : 'place'}` : ''}`,
    };
  }
  if (top === 'grab' && seg[1]) {
    const e = L.byH(seg[1]);
    if (!e) return null;
    return { title: `Who can grab ${e.n}? · ${NAME}`, desc: `Who can clamp, carry, pounce on or grapple ${e.n} in Path of Titans, by combat weight and growth stage, and who ${e.n} can grab.`, path: '/grab/' + e.h, noindex: !!e.mod,
      image: picture('/dinosaurs/' + e.h), wide: true, imageAlt: `${e.n} in Path of Titans: in-game icon and key stats` };
  }
  if (SITE.pages[top] && !seg[1]) {
    const t = { tools: 'Tools', matchups: 'Matchup chart', grab: 'Who can grab whom', 'patch-history': 'Patch history', records: 'Records', abilities: 'Ability finder', mods: 'Mod packs', quiz: 'Which dinosaur should I play?', discord: 'Discord bot', credits: 'Credits & legal', contact: 'Contact', 'server-mods': 'Server mod list', updates: 'Game updates', upcoming: "What's coming" }[top] || top;
    return { title: `${t} · ${NAME}`, desc: SITE.pages[top], path: '/' + top };
  }
  return null;
}

module.exports = async (req, res) => {
  const base = L.selfBase(req);
  // vercel.json rewrites /<page>?<query> to /api/page?path=/<page>&<query>
  const u = new URL(req.url, 'http://x');
  const raw = u.searchParams.get('path') || (req.query && req.query.path) || '/';
  u.searchParams.delete('path');
  const { path, q: q0 } = parsePath(raw);
  const q = new URLSearchParams([...q0.entries(), ...u.searchParams.entries()]);
  let m = null, status = 200;
  try {
    m = await metaFor(base, path, q);
    // (v38) the tool pages go by the words people search for; the short name stays in the breadcrumbs
    if (m && !m.noindex && (SITE.titles || {})[m.path]) { m.crumb = m.title.split(' · ')[0]; m.title = `${SITE.titles[m.path]} · Dinodex`; }
    // (v38) the page's text and breadcrumbs; the page still answers if they can't be put together
    if (m && !m.noindex) { try { Object.assign(m, await T.forPath(base, path, m)); } catch (e) { /* the text is an extra */ } }
    if (!m) { status = 404; m = { title: `Page not found · ${NAME}`, desc: 'This page does not exist on Path of Titans Dinodex.', path, noindex: true }; }
    const html = inject(L.mem.html, m);
    res.statusCode = status;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Vary', 'User-Agent');
    res.setHeader('X-Robots-Tag', m.noindex ? 'noindex' : 'all');
    return res.end(html);
  } catch (err) {
    // anything going wrong: fall back to the plain page so the link still works
    try {
      const html = L.mem.html || await L.getText(base + '/index.html');
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      return res.end(html);
    } catch (e) {
      res.statusCode = 502;
      return res.end('Temporarily unavailable');
    }
  }
};
module.exports.metaFor = metaFor;
module.exports.inject = inject;
