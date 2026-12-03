'use strict';
// The Discord bot's commands: what each answer says, worked out from the site's own data and rules so every answer
// matches potdinos.com. discord.js checks Discord's signature, keeps the pace and sends these answers.
// Every handler returns { data } (shown to the channel), { private: text } or { privateData } (shown only to the
// person who asked).
const L = require('./_lib.js');
const SITE = require('./_site.json');
const NICK = require('./_nick.js');   // the nicknames the site search knows ("rex", "dasp"...), made by build.py from dx/nick.js
const { Fight, NAME, ORIGIN, fmtNum } = L;

const COLORS = { carnivore: 0xc0392b, herbivore: 0x2f8a4f, amber: 0x9a5b0c };
const FOOT = { text: `${NAME} · game data via Potservers` };
const FIGHT_FOOT = { text: 'On paper: body hits, all attacks; bleed damage, buffs and skill not counted' };
const tone = c => COLORS[c && c.d] || COLORS.amber;
const ADD_SERVER = id => `https://discord.com/oauth2/authorize?client_id=${id}&scope=applications.commands`;
const ADD_ACCOUNT = id => `https://discord.com/oauth2/authorize?client_id=${id}&integration_type=1&scope=applications.commands`;

// ---------- the commands as Discord lists them ----------
const DINO_OPT = (name, description, required = true) => ({ type: 3, name, description, required, autocomplete: true, max_length: 60 });
const STAGE_OPT = name => ({ type: 4, name, description: 'Growth stage (default Adult)', required: false, choices: L.STAGES.map((s, i) => ({ name: s, value: i + 1 })) });
const COUNT_OPT = name => ({ type: 4, name, description: 'How many of them (1 to 10, default 1)', required: false, min_value: 1, max_value: 10 });
const MAP_OPT = (required, description) => ({ type: 3, name: 'map', description, required, choices: L.MAP_IDS.map(id => ({ name: L.MAP_NAMES[id], value: id })) });
const ORD = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth'];

// the Records page's categories: [key, title, value, unit, who counts, note]
const REC_CATS = [
  ['land', 'Fastest on land', c => c.st.sprint_speed, 'spd', c => c.hab !== 'aquatic'],
  ['swim', 'Fastest swimmers', c => c.st.swim_speed, 'spd', c => c.hab === 'aquatic' || c.hab === 'semi' || c.aq],
  ['fly', 'Fastest flyers', c => c.st.fly_speed, 'spd'],
  ['health', 'Most health', c => c.st.health, ''],
  ['weight', 'Heaviest (combat weight)', c => c.st.combat_weight, ''],
  ['armor', 'Toughest armor', c => c.st.armor, ''],
  ['sprint', 'Longest sprint', c => c.st.stamina && c.st.sprint_stamina_cost ? c.st.stamina / c.st.sprint_stamina_cost : null, 's', c => c.hab !== 'aquatic'],
  ['recovery', 'Fastest stamina recovery', c => c.st.stamina_recovery, '/s'],
  ['heal', 'Fastest healers', c => c.st.heal_rate, '/s'],
  ['breath', 'Longest breath underwater', c => c.st.oxygen && c.st.oxygen_drain ? c.st.oxygen / c.st.oxygen_drain : null, 's'],
  ['carry', 'Strongest carriers', c => c.st.group_carry_weight, ''],
  ['hit', 'Hardest single hit', null, '', null, 'Base damage of the biggest damage number in the kit, before weight and armor.'],
  ['dps', 'Most damage per second', null, '', null, 'All attacks used the way the fight matchup does, against an equal-weight target with no armor.'],
];
// a quiz hint shown in brackets after its answer: first letter lowercase, but the word "I" stays a capital
// ("Solo (I can look after myself)", "Meat (hunt and scavenge)")
const hintCase = h => /^I\b/.test(h) ? h : h.charAt(0).toLowerCase() + h.slice(1);
// the "Which dinosaur should I play?" questions, word for word
const QUIZ_Q = [
  ['diet', 'What do you want to eat?', [['carnivore', 'Meat', 'Hunt and scavenge'], ['herbivore', 'Plants', 'Graze and defend'], ['any', "I don't mind", '']]],
  ['where', 'Where do you want to spend your time?', [['land', 'On land', ''], ['water', 'In the water', ''], ['air', 'In the air', ''], ['any', 'Anywhere', '']]],
  ['style', 'How do you like to play?', [['fight', 'Fight head-on', 'Big hits, big health'], ['hitrun', 'Hit and run', 'Speed over size'], ['tank', 'Tank for my group', 'Armor and health'], ['explore', 'Survive and explore', 'Stamina and range']]],
  ['group', 'Who do you play with?', [['solo', 'Solo', 'I can look after myself'], ['small', 'A friend or two', ''], ['big', 'A big group', 'Fit in with lots of friends']]],
  ['size', 'What size?', [['small', 'Small and quick', ''], ['medium', 'Medium', ''], ['big', 'Big', '']]],
];

const COMMANDS = [
  { name: 'dino', description: 'Stats for a Path of Titans dinosaur from potdinos.com', options: [DINO_OPT('name', 'Dinosaur name')] },
  { name: 'fight', description: 'Who wins a fight between two dinosaurs (potdinos.com fight matchup)', options: [
    DINO_OPT('you', 'The dinosaur you play'), DINO_OPT('them', 'The dinosaur you fight'),
    STAGE_OPT('your_stage'), STAGE_OPT('their_stage'), COUNT_OPT('how_many_of_you'), COUNT_OPT('how_many_of_them')] },
  { name: 'counters', description: 'Who a dinosaur beats and loses to, one on one (potdinos.com fight matchups)', options: [DINO_OPT('name', 'Dinosaur name')] },
  { name: 'compare', description: '2 to 5 dinosaurs\' stats side by side (potdinos.com)', options: [DINO_OPT('first', 'First dinosaur'), DINO_OPT('second', 'Second dinosaur'),
    DINO_OPT('third', 'Third dinosaur (optional)', false), DINO_OPT('fourth', 'Fourth dinosaur (optional)', false), DINO_OPT('fifth', 'Fifth dinosaur (optional)', false)] },
  { name: 'ability', description: 'What an ability does and which dinosaurs have it (potdinos.com)', options: [{ type: 3, name: 'name', description: 'Ability name', required: true, autocomplete: true, max_length: 60 }] },
  { name: 'update', description: 'The latest Path of Titans update on potdinos.com' },
  { name: 'changes', description: 'Every number the latest update changed, before and after (potdinos.com patch history)', options: [DINO_OPT('name', 'Only this dinosaur, every update (optional)', false)] },
  { name: 'records', description: 'The top 10 dinosaurs in a category: fastest, toughest, hardest-hitting… (potdinos.com)', options: [
    { type: 3, name: 'category', description: 'Which record', required: true, choices: REC_CATS.map(r => ({ name: r[1], value: r[0] })) },
    { type: 5, name: 'mods', description: 'Include modded dinosaurs (default: official only)', required: false }] },
  { name: 'random', description: 'A random fight between two official dinosaurs that can meet (potdinos.com)' },
  { name: 'build', description: 'Every ability by slot with its Marks cost, plus subspecies (potdinos.com build planner)', options: [DINO_OPT('name', 'Dinosaur name')] },
  { name: 'growth', description: 'Health, weight, armor, stamina and speed at every growth stage (potdinos.com)', options: [DINO_OPT('name', 'Dinosaur name')] },
  { name: 'tournament', description: 'A 4 to 16 dinosaur bracket: who comes out on top? (potdinos.com tournament)', options: [
    { type: 4, name: 'size', description: 'How many dinosaurs (the rest are picked at random; default 8, or as many as you name)', required: false, choices: [4, 8, 16].map(n => ({ name: `${n} dinosaurs`, value: n })) },
    ...ORD.map((o, i) => DINO_OPT(o, `${o[0].toUpperCase() + o.slice(1)} dinosaur (optional${i ? '' : '; leave them all empty for a random field'})`, false))] },
  { name: 'whichdino', description: 'Five quick picks, then three dinosaurs that fit how you like to play (potdinos.com quiz)', options: [
    ...QUIZ_Q.map(([k, q, opts]) => ({ type: 3, name: k, description: q, required: true, choices: opts.map(([v, t, h]) => ({ name: h ? `${t} (${hintCase(h)})` : t, value: v })) })),
    { type: 5, name: 'mods', description: 'Include modded dinosaurs (default: official only)', required: false }] },
  { name: 'modpack', description: 'A mod pack\'s dinosaurs, author, version, Mod IDs and server config (potdinos.com)', options: [{ type: 3, name: 'name', description: 'Mod pack or mod name', required: true, autocomplete: true, max_length: 60 }] },
  { name: 'where', description: 'Find a region, landmark or resource on Gondwa, Panjura or Riparia (potdinos.com maps)', options: [
    { type: 3, name: 'place', description: 'A region, landmark or resource (berries, fish…)', required: true, autocomplete: true, max_length: 60 },
    MAP_OPT(false, 'Only this map (optional)')] },
  { name: 'travel', description: 'How long a trip between two places takes for a dinosaur (potdinos.com maps)', options: [
    MAP_OPT(true, 'Which map'),
    { type: 3, name: 'from', description: 'Starting region or landmark', required: true, autocomplete: true, max_length: 60 },
    { type: 3, name: 'to', description: 'Where you\'re going', required: true, autocomplete: true, max_length: 60 },
    DINO_OPT('dino', 'The dinosaur that travels')] },
  { name: 'guide', description: 'A potdinos.com guide: growth, combat, nesting, quests, marks and more', options: [{ type: 3, name: 'topic', description: 'What it\'s about', required: true, autocomplete: true, max_length: 60 }] },
  { name: 'help', description: 'Everything Dinodex can do, and how to add it' },
];
// right-click a message → Apps → Dinodex lookup
const LOOKUP = 'Dinodex lookup';
const MESSAGE_COMMANDS = [{ type: 3, name: LOOKUP }];
const COMMAND_LIST = COMMANDS.slice(0, -1).map(c => '/' + c.name).join(', ') + ' and /help';

// ---------- names: dinosaurs (with players' nicknames), abilities, packs, guides, places ----------
const fmtDate = iso => { if (!iso) return ''; const d = new Date(iso + 'T12:00:00Z'); return isNaN(d) ? iso : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }); };
function find(q) {
  const s = String(q || '').trim().toLowerCase();
  if (!s) return null;
  const idx = L.mem.index || [];
  if (NICK[s.replace(/\s+/g, '')]) { const e = idx.find(x => x.h === NICK[s.replace(/\s+/g, '')]); if (e) return e; }
  return idx.find(e => e.h === s || e.id === s) || idx.find(e => e.n.toLowerCase() === s)
    || idx.find(e => !e.mod && e.n.toLowerCase().startsWith(s)) || idx.find(e => e.n.toLowerCase().startsWith(s))
    || idx.find(e => e.n.toLowerCase().includes(s)) || null;
}
function suggest(q) {
  const s = String(q || '').trim().toLowerCase();
  const idx = (L.mem.index || []).slice().sort((a, b) => (!!a.mod - !!b.mod) || a.n.localeCompare(b.n));
  let hit = s ? idx.filter(e => e.n.toLowerCase().includes(s)).sort((a, b) => (b.n.toLowerCase().startsWith(s) - a.n.toLowerCase().startsWith(s))) : idx;
  const nick = Object.keys(NICK).filter(k => s && k.startsWith(s.replace(/\s+/g, ''))).map(k => idx.find(e => e.h === NICK[k])).filter(Boolean);
  hit = [...new Set(nick.concat(hit))];
  return hit.slice(0, 25).map(e => ({ name: e.n.slice(0, 100), value: e.h }));
}
const opt = (data, name) => { const o = ((data && data.options) || []).find(x => x.name === name); return o ? o.value : undefined; };
// ability names, from the same list the site's search uses (official dinosaurs' names first)
function abilityNames() {
  if (abilityNames.idx === L.mem.index && abilityNames.m) return abilityNames.m;
  const m = new Map();
  for (const e of L.mem.index || []) for (const a of e.an || []) {
    const k = String(a).trim().toLowerCase();
    if (!k) continue;
    let x = m.get(k);
    if (!x) m.set(k, x = { n: String(a).trim(), off: 0, mod: 0 });
    if (e.mod) x.mod++; else { if (!x.off) x.n = String(a).trim(); x.off++; }
  }
  abilityNames.idx = L.mem.index; abilityNames.m = m;
  return m;
}
function suggestAbility(q) {
  const s = String(q || '').trim().toLowerCase();
  const all = [...abilityNames().values()];
  const hit = (s ? all.filter(x => x.n.toLowerCase().includes(s)) : all)
    .sort((a, b) => (s ? (b.n.toLowerCase().startsWith(s) - a.n.toLowerCase().startsWith(s)) : 0) || (!a.off - !b.off) || a.n.localeCompare(b.n));
  return hit.slice(0, 25).map(x => ({ name: x.n.slice(0, 100), value: x.n.slice(0, 100) }));
}
function suggestPack(q) {
  const s = String(q || '').trim().toLowerCase();
  const P = L.modPacks().sort((a, b) => a.n.localeCompare(b.n));
  const hit = s ? P.filter(p => p.n.toLowerCase().includes(s) || p.d.some(c => c.n.toLowerCase().includes(s))).sort((a, b) => (b.n.toLowerCase().startsWith(s) - a.n.toLowerCase().startsWith(s))) : P;
  return hit.slice(0, 25).map(p => ({ name: `${p.n} (${p.d.length} dinosaur${p.d.length === 1 ? '' : 's'})`.slice(0, 100), value: p.s }));
}
function findPack(q) {
  const s = String(q || '').trim().toLowerCase();
  if (!s) return null;
  const P = L.modPacks();
  return P.find(p => p.s === s) || P.find(p => p.n.toLowerCase() === s) || P.find(p => L.modSlug(p.n) === L.modSlug(s))
    || P.find(p => p.n.toLowerCase().startsWith(s)) || P.find(p => p.n.toLowerCase().includes(s)) || P.find(p => p.d.some(c => c.n.toLowerCase() === s)) || null;
}
const GUIDES = Object.entries(SITE.guides || {}).map(([s, g]) => ({ s, t: g.t, sum: g.s }));
function suggestGuide(q) {
  const s = String(q || '').trim().toLowerCase();
  const hit = s ? GUIDES.filter(g => g.t.toLowerCase().includes(s) || g.sum.toLowerCase().includes(s)).sort((a, b) => (b.t.toLowerCase().includes(s) - a.t.toLowerCase().includes(s))) : GUIDES;
  return hit.slice(0, 25).map(g => ({ name: g.t.slice(0, 100), value: g.s }));
}
function findGuide(q) {
  const s = String(q || '').trim().toLowerCase();
  if (!s) return null;
  return GUIDES.find(g => g.s === s) || GUIDES.find(g => g.t.toLowerCase() === s) || GUIDES.find(g => g.t.toLowerCase().includes(s)) || GUIDES.find(g => g.sum.toLowerCase().includes(s)) || null;
}

// ---------- text helpers ----------
const SLOT = { other: 'Generic', head: 'Head', front_limb: 'Front Limb', back_limb: 'Back Limb', legs: 'Legs', tail: 'Tail', hide: 'Hide', senses: 'Senses', voice: 'Voice', metabolism: 'Metabolism', passives: 'Passives' };
const BUILD_SLOTS = ['other', 'head', 'front_limb', 'back_limb', 'legs', 'tail', 'hide', 'senses', 'voice', 'metabolism', 'passives'];
const HAB_LABEL = { land: 'Land', semi: 'Semi-aquatic', aquatic: 'Aquatic', flyer: 'Flying' };
// text from the game files or Potservers shows as written: Discord's formatting characters in it are escaped
const plain = s => String(s == null ? '' : s).replace(/[\\*_~`|>\[\]]/g, '\\$&').replace(/^(\s*)([#-])/gm, '$1\\$2');
const clip = (t, max) => { t = String(t); return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t; };
// items joined with " · " up to Discord's 1,024 characters per field, then "and N more"
function fitList(items, max, sep) {
  max = max || 1000; sep = sep || ' · ';
  let out = '';
  for (let i = 0; i < items.length; i++) {
    const more = items.length - i, next = (out ? out + sep : '') + items[i];
    if (next.length > max - 16) return out ? `${out}${sep === '\n' ? '\n' : ' '}and ${more} more` : clip(items[i], max);
    out = next;
  }
  return out;
}
// what someone typed, shown back only to them, as code so nothing in it formats, links or pings
const shown = s => {
  const t = String(s == null ? '' : s).replace(/[`\\]/g, '').replace(/\s+/g, ' ').trim();
  return t ? '`' + (t.length > 40 ? t.slice(0, 40) + '…' : t) + '`' : 'that';
};
const notFound = q => ({ private: `I couldn't find ${shown(q)}. Start typing a dinosaur's name and pick one from the list.` });
const link = (text, path) => `[${plain(String(text).replace(/[[\]]/g, ''))}](${ORIGIN}${path})`;
const cms = kmh => `${fmtNum(L.gameSpeed(kmh))} cm/s`;
// the site's numbers for an ability: "Cooldown 8s", "Damage 90", "Can Bone Break Yes"
function metricTxt(m) {
  const [name, val, unit] = m;
  const kind = m[3] || '';
  if (kind === 'bone_break') return `Can Bone Break ${val ? 'Yes' : 'No'}`;
  const u = unit === 's' ? 's' : unit === '%' ? '%' : unit === '%/s' ? '%/s' : unit === '/s' ? '/s' : unit === 'm' ? ' m' : unit ? ' ' + unit : '';
  return `${name} ${fmtNum(val)}${u}`;
}
const costTxt = a => a[4] ? 'Starter' : a[3] == null ? 'Free' : `${Number(a[3]).toLocaleString('en-US')} Marks`;

// ---------- /dino ----------
const dinoButtons = h => [{ type: 1, components: [
  { type: 2, style: 2, label: 'Growth', custom_id: 'dx:g:' + h },
  { type: 2, style: 2, label: 'Counters', custom_id: 'dx:c:' + h },
  { type: 2, style: 2, label: 'Build', custom_id: 'dx:b:' + h }] }];
async function dinoEmbed(base, e) {
  const c = await L.full(base, e.h);
  const st = c.st || {}, sp = L.topSpeed(c), icon = (await L.icons(1200))[c.id];
  const f = (name, v, inline = true) => ({ name, value: String(v), inline });
  const fields = [f('Health', fmtNum(st.health)), f('Combat weight', fmtNum(st.combat_weight)), f('Armor', fmtNum(st.armor || 1)),
    f(sp.label[0].toUpperCase() + sp.label.slice(1) + ' (cm/s)', sp.v != null ? fmtNum(L.gameSpeed(sp.v)) : '–'),
    f('Stamina', `${fmtNum(st.stamina)} (+${fmtNum(st.stamina_recovery)}/s)`), f('Group slots', c.gs)];
  const atk = Fight.loadout(c, 'all').slice(0, 4).map(a => `${a.name} ${fmtNum(Fight.perHit(a))}`);
  if (atk.length) fields.push(f('Attacks', atk.join(' · '), false));
  return {
    title: c.n, url: `${ORIGIN}/dinosaurs/${c.h}`, color: tone(c),
    description: `${L.dietName(c.d)} · ${L.dietName(L.HAB[c.hab] || c.hab)} · ${c.mod ? `${plain(c.mod.pack || c.mod.name)} mod (v${c.mod.v})` : 'Official'} · ${L.abilityCount(c)} abilities`,
    fields, thumbnail: icon ? { url: icon } : undefined, footer: FOOT,
  };
}
const dinoAnswer = async (base, e) => ({ data: { embeds: [await dinoEmbed(base, e)], components: dinoButtons(e.h) } });

// ---------- /fight, /random, the Swap sides button and the Rematch menu ----------
async function fightAnswer(base, ea, eb, o) {
  o = o || {};
  const [A, B] = await Promise.all([L.full(base, ea.h), L.full(base, eb.h)]);
  const [uA, uB] = await Promise.all([L.fighter(A, { stage: o.ga, count: o.na }), L.fighter(B, { stage: o.gb, count: o.nb })]);
  const R = Fight.sim(uA, uA.count, uB, uB.count);
  const uses = (U, u) => U.atk.filter(a => u[a.id]).sort((p, q) => u[q.id] - u[p.id]).map(a => `${a.name} ×${u[a.id]}`).join(', ') || 'none';
  const lines = [`**${plain(L.verdict(R, uA, uB))}.**`, `Your attacks: ${uses(uA, R.a.uses)}`, `Their attacks: ${uses(uB, R.b.uses)}`];
  const M = Fight.meet(A, B);
  if (!M.ok) lines.push("These two can't normally meet (one lives only in the water); this assumes a fight at the water's edge.");
  else {
    const run = Fight.chase(uA, uB, 25, M.where);
    if (run) lines.push(`If you run (25 m head start): ${run.caught ? `they catch you in ${L.secs(run.t)}` : 'you get away'}.`);
  }
  const g = [uA.want, uB.want], n = [uA.count, uB.count], q = [];
  if (g.some(x => x !== 5)) q.push('g=' + g.join(','));
  if (n.some(x => x !== 1)) q.push('n=' + n.join(','));
  const url = `${ORIGIN}/matchup/${A.h}/${B.h}${q.length ? '?' + q.join('&') : ''}`;
  const components = [
    { type: 1, components: [{ type: 2, style: 2, label: 'Swap sides', custom_id: `dx:sw:${A.h}:${B.h}:${g[0]}:${g[1]}:${n[0]}:${n[1]}` }] },
    { type: 1, components: [{ type: 3, custom_id: `dx:st:${A.h}:${B.h}:${n[0]}:${n[1]}`, placeholder: 'Rematch at another growth stage',
      options: L.STAGES.map((s, i) => ({ label: `Both ${s}`, value: String(i + 1) })) }] },
  ];
  return { data: { embeds: [{ title: `${L.who(uA)} vs ${L.who(uB)}`, url, color: R.winner === 'a' ? COLORS.herbivore : R.winner === 'b' ? COLORS.carnivore : COLORS.amber,
    description: lines.join('\n') + `\n\n[Full breakdown, growth stages and fight log](${url})`, footer: FIGHT_FOOT }], components } };
}
function randomPair() {
  const pool = (L.mem.index || []).filter(c => !c.mod);
  for (let k = 0; k < 50; k++) {
    const a = pool[Math.floor(Math.random() * pool.length)], b = pool[Math.floor(Math.random() * pool.length)];
    if (a && b && a !== b && Fight.meet(a, b).ok) return [a, b];
  }
  return pool.slice(0, 2);
}

// ---------- /counters: the site's "Fight matchups" on a dinosaur page ----------
// adult against adult, one on one, all attacks, against every official dinosaur it can meet. A win or a loss leaves
// the winner at least 15% health; anything closer is a close fight.
async function countersEmbed(base, e) {
  const c = await L.full(base, e.h);
  const others = (L.mem.index || []).filter(o => !o.mod && o.h !== c.h);
  const fulls = await Promise.all(others.map(o => L.full(base, o.h).catch(() => null)));
  const me = Fight.unit(c);
  const res = [], away = [];
  for (const o of fulls) {
    if (!o) continue;
    if (!Fight.meet(c, o).ok) { away.push(o); continue; }
    const uo = Fight.unit(o), r = Fight.sim(me, 1, uo, 1);
    res.push({ o, r, mine: r.a.left / me.hp, theirs: r.b.left / uo.hp });
  }
  const win = res.filter(x => x.r.winner === 'a' && x.mine >= 0.15).sort((p, q) => p.mine - q.mine);
  const lose = res.filter(x => x.r.winner === 'b' && x.theirs >= 0.15).sort((p, q) => q.theirs - p.theirs);
  const close = res.filter(x => !win.includes(x) && !lose.includes(x)).sort((p, q) => (q.mine - q.theirs) - (p.mine - p.theirs));
  // a close fight shows win or loss and the winner's health, like the site's "wins · 9%"
  const v = (x, kind) => kind === 'close' ? (x.r.winner === 'a' ? `win, ${L.pct(x.mine)} left` : x.r.winner === 'b' ? `loss, ${L.pct(x.theirs)} left` : 'even')
    : x.r.winner === 'a' ? L.pct(x.mine) + ' left' : x.r.winner === 'b' ? L.pct(x.theirs) + ' left' : 'even';
  const group = (list, kind) => list.length ? fitList(list.map(x => `${plain(x.o.n)} (${v(x, kind)})`)) : 'None';
  const fields = [
    { name: `Beats (${win.length})`, value: group(win, 'win') },
    { name: `Close fights (${close.length})`, value: group(close, 'close') },
    { name: `Loses to (${lose.length})`, value: group(lose, 'lose') },
  ];
  if (away.length) fields.push({ name: "Can't normally meet", value: `${fitList(away.map(o => plain(o.n)), 960)} (${Fight.zonesOf(c).includes('water') ? 'land only' : 'water only'})` });
  const icon = (await L.icons(800))[c.id];
  return {
    title: `${c.n}: fight matchups`, url: `${ORIGIN}/dinosaurs/${c.h}`, color: tone(c),
    description: `${plain(c.n)} against every official dinosaur it can meet: adult against adult, one on one, all attacks. Toughest wins and worst losses first, with the health the winner has left; close fights are decided with less than 15% left.`,
    fields, thumbnail: icon ? { url: icon } : undefined, footer: FIGHT_FOOT,
  };
}

// ---------- /compare: 2 to 5 dinosaurs' adult stats, the better number in bold (speeds in cm/s, like /dino) ----------
async function compareTwo(base, ea, eb) {
  const [A, B] = await Promise.all([L.full(base, ea.h), L.full(base, eb.h)]);
  const a = A.st || {}, b = B.st || {};
  const lines = [];
  const row = (label, x, y, better) => {
    if (x == null && y == null) return;
    let fx = fmtNum(x), fy = fmtNum(y);
    if (better && x != null && y != null && x !== y) { if ((x > y) === (better > 0)) fx = `**${fx}**`; else fy = `**${fy}**`; }
    lines.push(`${label}: ${fx} vs ${fy}`);
  };
  row('Health', a.health, b.health, 1);
  row('Combat weight', a.combat_weight, b.combat_weight, 1);
  row('Armor', a.armor || 1, b.armor || 1, 1);
  row('Heal rate', a.heal_rate, b.heal_rate, 1);
  const sa = L.topSpeed(A), sb = L.topSpeed(B);
  const ga = sa.v != null ? L.gameSpeed(sa.v) : null, gb = sb.v != null ? L.gameSpeed(sb.v) : null;
  if (sa.k === sb.k) row(`Top speed, ${sa.label} (cm/s)`, ga, gb, 1);
  else lines.push(`Top speed (cm/s): ${sa.label} ${fmtNum(ga)} vs ${sb.label} ${fmtNum(gb)}`);
  row('Stamina', a.stamina, b.stamina, 1);
  row('Stamina recovery', a.stamina_recovery, b.stamina_recovery, 1);
  row('Group slots', A.gs, B.gs, 0);
  row('Abilities', L.abilityCount(A), L.abilityCount(B), 0);
  const kind = c => `${L.dietName(c.d)}, ${L.HAB[c.hab] || c.hab}${c.mod ? `, ${plain(c.mod.pack || c.mod.name)} mod` : ''}`;
  const url = `${ORIGIN}/compare/${A.h}/${B.h}`;
  return {
    title: `${A.n} vs ${B.n}`, url, color: COLORS.amber,
    description: `**${plain(A.n)}** (${kind(A)}) vs **${plain(B.n)}** (${kind(B)}). Adult stats; the better number is in bold.\n\n${lines.join('\n')}\n\n[Every stat side by side](${url}) · [Who wins a fight](${ORIGIN}/matchup/${A.h}/${B.h})`,
    footer: FOOT,
  };
}
async function compareMany(base, list) {
  const F = await Promise.all(list.map(e => L.full(base, e.h)));
  const sp = F.map(c => L.topSpeed(c)), sameSpeed = sp.every(s => s.k === sp[0].k);
  const rows = [
    ['Health', c => (c.st || {}).health, 1], ['Combat weight', c => (c.st || {}).combat_weight, 1], ['Armor', c => (c.st || {}).armor || 1, 1],
    ['Heal rate', c => (c.st || {}).heal_rate, 1],
    ['Top speed', (c, i) => sp[i].v != null ? L.gameSpeed(sp[i].v) : null, sameSpeed ? 1 : 0, (c, i) => ` cm/s${sameSpeed ? '' : ` (${sp[i].label})`}`],
    ['Stamina', c => (c.st || {}).stamina, 1], ['Stamina recovery', c => (c.st || {}).stamina_recovery, 1],
    ['Group slots', c => c.gs, 0], ['Abilities', c => L.abilityCount(c), 0],
  ];
  const best = rows.map(([, get, better]) => {
    if (!better) return null;
    const vals = F.map(get).filter(v => v != null);
    if (vals.length < 2 || vals.every(v => v === vals[0])) return null;
    return better > 0 ? Math.max(...vals) : Math.min(...vals);
  });
  const fields = F.map((c, i) => ({ name: clip(plain(c.n), 250), inline: true, value: [`${L.dietName(c.d)}, ${L.HAB[c.hab] || c.hab}${c.mod ? `, ${plain(c.mod.pack || c.mod.name)} mod` : ''}`,
    ...rows.map(([label, get, , unit], r) => { const v = get(c, i); if (v == null) return null; const t = fmtNum(v) + (unit ? unit(c, i) : ''); return `${label}: ${best[r] != null && v === best[r] ? `**${t}**` : t}`; }).filter(Boolean)].join('\n') }));
  const hs = F.map(c => c.h).join('/');
  return {
    title: F.map(c => c.n).join(' vs ').slice(0, 256), url: `${ORIGIN}/compare/${hs}`, color: COLORS.amber,
    description: `Adult stats; the best number in each row is in bold.\n\n[Every stat side by side](${ORIGIN}/compare/${hs}) · [Who wins a fight](${ORIGIN}/matchup/${F.slice(0, 4).map(c => c.h).join('/')})`,
    fields, footer: FOOT,
  };
}
const compareAnswer = async (base, list) => ({ data: { embeds: [list.length === 2 ? await compareTwo(base, list[0], list[1]) : await compareMany(base, list)] } });

// ---------- /ability: what it does (the game's own words), its slot and cost, its numbers, and who has it ----------
async function abilityEmbed(base, q) {
  const s = String(q || '').trim().toLowerCase();
  if (!s) return null;
  const names = [...abilityNames().values()];
  const pick = names.find(x => x.n.toLowerCase() === s) || names.find(x => x.n.toLowerCase().startsWith(s)) || names.find(x => x.n.toLowerCase().includes(s));
  if (!pick) return null;
  const key = pick.n.toLowerCase();
  const rowsOff = (await L.abilities(base, false)).filter(r => String(r[2]).toLowerCase() === key);
  const rows = rowsOff.length ? rowsOff : (await L.abilities(base, true)).filter(r => String(r[2]).toLowerCase() === key);
  const byH = h => (L.mem.index || []).find(e => e.h === h);
  const off = (L.mem.index || []).filter(e => !e.mod && (e.an || []).some(a => String(a).trim().toLowerCase() === key));
  const mod = (L.mem.index || []).filter(e => e.mod && (e.an || []).some(a => String(a).trim().toLowerCase() === key));
  const first = rows[0];
  const same = (f) => rows.every(r => JSON.stringify(f(r)) === JSON.stringify(f(first)));
  const cost = r => r[5] ? 'Starter' : r[4] == null ? 'Free' : `${Number(r[4]).toLocaleString('en-US')} Marks`;
  const fields = [];
  if (first) {
    fields.push({ name: 'Slot', value: [...new Set(rows.map(r => SLOT[r[3]] || r[3]))].join(' or '), inline: true });
    fields.push({ name: 'Cost', value: same(cost) ? cost(first) : 'Varies by dinosaur', inline: true });
    const ms = r => (r[7] || []).map(metricTxt).join(' · ');
    if (rows.some(r => (r[7] || []).length)) {
      if (same(ms)) fields.push({ name: rows.length > 1 ? `Numbers (the same for all ${rows.length})` : 'Numbers', value: clip(ms(first) || 'None listed', 1000) });
      else {
        for (const r of rows.slice(0, 4)) { const e = byH(r[0]); fields.push({ name: clip(plain(e ? e.n : r[0]), 250), value: clip(ms(r) || 'None listed', 1000) }); }
        if (rows.length > 4) fields.push({ name: 'Numbers for the rest', value: `They differ by dinosaur: see the [ability finder](${ORIGIN}/abilities?q=${encodeURIComponent(pick.n)}${off.length ? '' : '&mods=1'}).` });
      }
    }
  }
  fields.push({ name: `Official dinosaurs (${off.length})`, value: off.length ? fitList(off.map(e => plain(e.n)).sort()) : 'None' });
  if (mod.length) fields.push({ name: `Modded dinosaurs (${mod.length})`, value: fitList(mod.map(e => plain(e.n)).sort()) });
  const desc = first && first[6] ? String(first[6]).trim() : '';
  const url = `${ORIGIN}/abilities?q=${encodeURIComponent(pick.n)}${off.length ? '' : '&mods=1'}`;
  return {
    title: pick.n.slice(0, 250), url, color: COLORS.amber,
    description: (desc ? plain(desc.length > 700 ? desc.slice(0, 700).trimEnd() + '…' : desc) + '\n\n' : '') + `[Exact numbers for every dinosaur](${url})`,
    fields, footer: FOOT,
  };
}

// ---------- /update and /changes: the Patch history page ----------
function updateAnswer() {
  const v = L.mem.version || {};
  const hot = v.hotfix && (!v.patch_date || (v.hotfix_date || '') >= v.patch_date);
  const title = hot ? v.hotfix : v.patch, date = hot ? v.hotfix_date : v.patch_date, url = hot ? v.hotfix_url : v.patch_url;
  return { data: { embeds: [{ title: `Latest update: ${title || 'unknown'}`, url: url || ORIGIN, color: COLORS.amber,
    description: `${date ? `Released ${fmtDate(date)}. ` : ''}Every changed number is on [potdinos.com/patch-history](${ORIGIN}/patch-history), or ask /changes.`, footer: { text: NAME } }] } };
}
const DEF = Object.fromEntries((SITE.stats || []).map(d => [d[0], d]));
const statLabel = k => (DEF[k] ? DEF[k][1] : k.replace(/_/g, ' ').replace(/^./, x => x.toUpperCase()));
function statShow(k, v) {
  if (v == null) return '–';
  if (DEF[k] && DEF[k][3] === 'spd') return cms(v);
  const u = DEF[k] ? DEF[k][3] : '';
  return fmtNum(v) + (u && u !== 'spd' ? (u === 'min' ? ' min' : u === 'm' ? ' m' : u) : '');
}
const mShow = (v, u) => v == null ? '–' : fmtNum(v) + (u === 's' ? ' s' : u === '%' ? '%' : u === '%/s' ? '%/s' : u === '/s' ? '/s' : u === 'm' ? ' m' : u ? ' ' + u : '');
// one dinosaur's changes in one update, like the Patch history page
function changeLines(d) {
  const out = [];
  if (d.add) out.push(`New on Potservers${d.ver && d.ver[1] != null ? ` (mod version ${d.ver[1]})` : ''}`);
  if (d.gone) out.push('No longer listed');
  if (d.ver && !d.add) out.push(`Mod version ${d.ver[0]} → ${d.ver[1]}`);
  for (const [k, o, n] of d.st || []) out.push(`${statLabel(k)} ${statShow(k, o)} → ${statShow(k, n)}`);
  for (const [a, m, o, n, u] of d.ab || []) out.push(o == null ? `${a}: ${m} ${mShow(n, u)} (new number)` : n == null ? `${a}: ${m} ${mShow(o, u)} (no longer listed)` : `${a}: ${m} ${mShow(o, u)} → ${mShow(n, u)}`);
  for (const [nm, what, o, n] of d.sub || []) out.push(`Subspecies ${nm} ${what === 'cost' ? `cost ${o} → ${n} Marks` : what === 'added' ? 'added' : `now reads “${n}”`}`);
  if ((d.tx || []).length) out.push(`Ability text changed: ${d.tx.map(t => t[0]).join(', ')}`);
  return out.map(plain);
}
async function changesAnswer(base, e) {
  const H = await L.history(base);
  if (!Array.isArray(H) || !H.length) return { private: 'No changes are recorded yet.' };
  const fields = [];
  let used = 0;
  // a dinosaur's changes in full, over two or more fields when they're long; one that no longer fits waits for the site
  const add = (name, lines) => {
    const chunks = [];
    let cur = [];
    for (const l0 of lines) {
      const l = clip(l0, 1000);
      if (cur.length && (cur.join('\n') + '\n' + l).length > 1000) { chunks.push(cur); cur = []; }
      cur.push(l);
    }
    if (cur.length) chunks.push(cur);
    if (!chunks.length) chunks.push(['No numbers listed']);
    const need = chunks.reduce((s, c, i) => s + c.join('\n').length + name.length + (i ? 12 : 0), 0);
    if (fields.length + chunks.length > 24 || used + need > 5000) {
      if (fields.length) return false;
      const value = fitList(lines, 1000, '\n');
      fields.push({ name: clip(name, 250), value }); used += name.length + value.length;
      return true;
    }
    chunks.forEach((c, i) => fields.push({ name: clip(name + (i ? ' (continued)' : ''), 250), value: c.join('\n') }));
    used += need;
    return true;
  };
  if (e) {
    const items = H.map(x => ({ x, d: (x.dinos || []).find(d => d.h === e.h) })).filter(y => y.d);
    if (!items.length) return { data: { embeds: [{ title: `${e.n}: no changes recorded`, url: `${ORIGIN}/dinosaurs/${e.h}`, color: tone(e),
      description: `None of ${plain(e.n)}'s published numbers has changed since the Patch history started in November 2026.\n\n${link('Every update', '/patch-history')}`, footer: FOOT }] } };
    let skipped = 0;
    for (const { x, d } of items) if (!add(`${fmtDate(x.date)} · ${x.title}`, changeLines(d))) skipped++;
    return { data: { embeds: [{ title: `${e.n}: what changed`, url: `${ORIGIN}/dinosaurs/${e.h}`, color: tone(e),
      description: `Changes to ${plain(e.n)}'s published numbers, newest first.${skipped ? ` ${skipped} older update${skipped === 1 ? ' is' : 's are'} on the site.` : ''}\n\n${link('Every update', '/patch-history')}`, fields, footer: FOOT }] } };
  }
  const x = H[0];
  const list = (x.dinos || []).filter(d => !d.mod).concat((x.dinos || []).filter(d => d.mod));
  let skipped = 0;
  for (const d of list) if (!add(plain(d.n) + (d.mod ? ` (${plain(d.mod)} mod)` : ''), changeLines(d))) skipped++;
  const desc = `${fmtDate(x.date)}${x.note ? ` · ${plain(clip(x.note, 900))}` : ''}${skipped ? `\n\n${skipped} more dinosaur${skipped === 1 ? '' : 's'} changed: see the full list.` : ''}\n\n${link('Every number, before and after', '/patch-history')}`;
  return { data: { embeds: [{ title: clip(x.title || 'Latest changes', 250), url: `${ORIGIN}/patch-history`, color: COLORS.amber, description: desc, fields, footer: FOOT }] } };
}

// ---------- /records: the Records page, top 10 in a category ----------
async function recordsAnswer(base, key, mods) {
  const cat = REC_CATS.find(r => r[0] === key) || REC_CATS[0];
  const pool = (L.mem.index || []).filter(c => mods || !c.mod);
  let get = cat[2];
  if (!get) {
    const rows = (await L.abilities(base, false)).concat(mods ? await L.abilities(base, true) : []);
    const by = new Map();
    for (const r of rows) { if (!by.has(r[0])) by.set(r[0], []); by.get(r[0]).push([r[1], r[2], r[3], r[4], !!r[5], r[6], r[7], []]); }
    const val = new Map();
    for (const c of pool) {
      const rec = { h: c.h, n: c.n, id: c.id, d: c.d, hab: c.hab, aq: c.aq, gs: c.gs, st: c.st, ab: by.get(c.h) || [] };
      if (key === 'hit') { const o = Fight.attacksOf(rec).filter(x => !x.cond); if (o.length) val.set(c.h, Math.max(...o.map(Fight.perHit))); }
      else {
        const u = Fight.unit(rec);
        if (u.atk.length) {
          const dummy = { h: 'dummy', hp: 1e12, cw: u.cw, armor: 1, stam: 0, rec: 0, atk: [], zones: ['ground'] };
          val.set(c.h, (1e12 - Fight.sim(u, 1, dummy, 1, { limit: 60 }).b.left) / 60);
        }
      }
    }
    get = c => val.get(c.h);
  }
  const top = pool.filter(c => !cat[4] || cat[4](c)).map(c => ({ c, v: get(c) })).filter(x => x.v != null && x.v > 0).sort((a, b) => b.v - a.v).slice(0, 10);
  const fmt = v => cat[3] === 'spd' ? cms(v) : cat[3] === 's' ? L.secs(v) : fmtNum(Math.round(v * 1000) / 1000) + (cat[3] === '/s' ? '/s' : '');
  const lines = top.map((x, i) => `${i + 1}. ${link(x.c.n, '/dinosaurs/' + x.c.h)} · ${fmt(x.v)}`);
  return { data: { embeds: [{ title: `Records: ${cat[1]}`, url: `${ORIGIN}/records`, color: COLORS.amber,
    description: `${cat[5] ? cat[5] + '\n\n' : ''}${lines.join('\n') || 'No dinosaur has this number.'}\n\nAdult stats from the current game data, ${mods ? 'official and modded dinosaurs' : 'official dinosaurs only'}.`,
    footer: FOOT }] } };
}

// ---------- /build: the build planner's choices for every slot ----------
async function buildAnswer(base, e) {
  const c = await L.full(base, e.h);
  const bySlot = {};
  for (const a of c.ab || []) (bySlot[a[2]] = bySlot[a[2]] || []).push(a);
  let all = 0;
  for (const a of c.ab || []) if (!a[4] && a[3] != null) all += Number(a[3]);
  const fields = BUILD_SLOTS.filter(sl => (bySlot[sl] || []).length).map(sl => ({
    name: sl === 'other' ? 'Generic (starter moves are always there; add any others)' : SLOT[sl] || sl,
    value: fitList(bySlot[sl].map(a => `${plain(a[1])} (${costTxt(a)})`)) }));
  const subs = c.sub || [];
  if (subs.length) {
    // subspecies aren't in the total: you pick one, not all
    fields.push({ name: 'Subspecies (pick one)', value: fitList(subs.map(s => `${plain(s[0])}${s[1] ? `: ${plain(s[1])}` : ''}${s[2] != null ? ` (${Number(s[2]).toLocaleString('en-US')} Marks)` : ''}`), 1000, '\n') });
  }
  // the planner's starting build: every starter ability
  const ids = [];
  for (const sl of BUILD_SLOTS) for (const a of bySlot[sl] || []) if (a[4] && (sl === 'other' || !ids.some(id => (bySlot[sl] || []).some(b => b[0] === id)))) ids.push(a[0]);
  const u = Fight.unit(c, { mode: ids });
  const dummy = { h: 'dummy', hp: 1e12, cw: u.cw, armor: 1, stam: 0, rec: 0, atk: [], zones: ['ground'] };
  const dps = u.atk.length ? (1e12 - Fight.sim(u, 1, dummy, 1, { limit: 60 }).b.left) / 60 : 0;
  const icon = (await L.icons(800))[c.id];
  return { data: { embeds: [{ title: `${c.n} build`, url: `${ORIGIN}/build/${c.h}`, color: tone(c),
    description: `One ability per slot and a subspecies. Starter abilities are free; the rest cost Marks once. Unlocking every ability costs **${all.toLocaleString('en-US')} Marks**.${u.atk.length ? ` With only its starter abilities, ${plain(c.n)} does ${fmtNum(Math.round(dps * 10) / 10)} damage per second (base damage against an equal-weight target with no armor).` : ''}\n\n[Plan a build and share it](${ORIGIN}/build/${c.h})`,
    fields, thumbnail: icon ? { url: icon } : undefined, footer: FOOT }] } };
}

// ---------- /growth: the "Stats at every growth stage" table ----------
function curveAt(pts, x) {
  if (!pts.length) return null;
  if (x <= pts[0].x) return pts[0].y;
  const last = pts[pts.length - 1];
  if (x >= last.x) return last.y;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (x >= a.x && x <= b.x) return b.x === a.x ? b.y : a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x);
  }
  return last.y;
}
async function growthAnswer(base, e) {
  const c = await L.full(base, e.h);
  const cv = await L.curves(c.id || c.h.replace(/-/g, '_'), 6000);
  const tables = (Array.isArray(cv) ? cv : []).filter(t => t && Array.isArray(t.rows) && t.rows.length);
  const url = `${ORIGIN}/dinosaurs/${c.h}`;
  if (!tables.length) return { data: { embeds: [{ title: `${c.n}: growth stages`, url, color: tone(c), description: `Potservers has no growth numbers for ${plain(c.n)} right now, so only its adult stats are known.`, footer: FOOT }] } };
  const zero = tables.some(t => t.rows.some(r => (r.points || []).some(p => +p.x === 0)));
  const TNAME = { core: 'Core', combat: 'Combat', multiplier: 'Multipliers' };
  const fields = tables.map(t => {
    const lines = t.rows.filter(r => r && Array.isArray(r.points) && r.points.length).map(r => {
      const pts = r.points.map(p => ({ x: +p.x, y: +p.y })).filter(p => isFinite(p.x) && isFinite(p.y)).sort((a, b) => a.x - b.x);
      if (!pts.length) return '';
      const vals = [1, 2, 3, 4, 5].map(s => fmtNum(curveAt(pts, zero ? s - 1 : s)));
      return `${plain(r.name || r.id)}: ${vals.slice(0, 4).join(' → ')} → **${vals[4]}**`;
    }).filter(Boolean);
    return lines.length ? { name: clip(plain(t.name || TNAME[t.id] || t.id || 'Stats'), 250), value: fitList(lines, 1000, '\n') } : null;
  }).filter(Boolean).slice(0, 10);
  const icon = (await L.icons(800))[c.id];
  return { data: { embeds: [{ title: `${c.n}: growth stages`, url, color: tone(c),
    description: `${L.STAGES.join(' → ')}. Raw game values from ${plain(c.n)}'s growth curves, so speeds are in game units (cm/s); values change smoothly as the growth bar fills.`,
    fields, thumbnail: icon ? { url: icon } : undefined, footer: { text: `${NAME} · growth numbers via Potservers` } }] } };
}

// ---------- /tournament: single elimination, exactly like the site's tournament page ----------
async function tournamentAnswer(base, data) {
  const found = [];
  for (const k of ORD) {
    const q = opt(data, k);
    if (q == null || String(q).trim() === '') continue;
    const e = find(q);
    if (!e) return notFound(q);
    if (!found.includes(e)) found.push(e);
  }
  const size = [4, 8, 16].includes(opt(data, 'size')) ? opt(data, 'size') : 0;
  let target = size || (found.length >= 4 ? found.length : found.length ? 4 : 8);
  target = Math.min(16, Math.max(target, found.length));
  const fill = L.randomField(target - found.length, found.map(e => e.h));
  const F = await Promise.all(found.concat(fill).map(e => L.full(base, e.h)));
  if (F.length < 4) return { private: 'A tournament needs at least 4 dinosaurs.' };
  const B = L.playBracket(F);
  const fin = B.rounds[B.rounds.length - 1].ms[0], ru = fin.w === fin.a ? fin.b : fin.a;
  const url = `${ORIGIN}/tournament/${F.map(c => c.h).join('/')}`;
  const fields = B.rounds.map(R => ({ name: R.name, value: fitList(R.ms.map(m => {
    const lost = m.w === m.a ? m.b : m.a;
    return `**${plain(m.w.n)}** beat ${plain(lost.n)} · ${L.pct(m.left)} left, ${L.secs(m.r.end)}${m.tie ? ' · a draw, decided on health left' : ''}${!m.meet ? ' · shoreline fight' : ''}`;
  }).concat(R.byes && R.byes.length ? [`Byes into the next round: ${R.byes.map(c => plain(c.n)).join(', ')}`] : []), 1000, '\n') }));
  const icon = (await L.icons(800))[B.champ.id];
  return { data: { embeds: [{ title: `${B.champ.n} wins the tournament`, url, color: tone(B.champ),
    description: [`${F.length}-dinosaur tournament: adult against adult, one on one, all attacks.${fill.length ? ` Picked at random: ${L.and(fill.map(c => plain(c.n)))}.` : ''}`,
      `**Champion: ${plain(B.champ.n)}**, with ${B.wins} win${B.wins === 1 ? '' : 's'}. Final: beat ${plain(ru.n)} with ${L.pct(fin.left)} health left in ${L.secs(fin.r.end)}${fin.tie ? ' (a draw, decided on health left)' : ''}.`,
      `[See the bracket and every fight](${url})`].join('\n\n'),
    fields, thumbnail: icon ? { url: icon } : undefined, footer: FIGHT_FOOT }] } };
}

// ---------- /whichdino: "Which dinosaur should I play?" ----------
function quizPick(A, mods) {
  const pool = (L.mem.index || []).filter(c => mods || !c.mod);
  const rank = f => { const vals = pool.map(f).filter(v => v != null).sort((a, b) => a - b); return v => v == null || !vals.length ? 0.5 : vals.filter(x => x < v).length / Math.max(1, vals.length - 1); };
  const top = c => c.st[L.topSpeed(c).k];
  const sprintT = c => c.st.stamina && c.st.sprint_stamina_cost ? c.st.stamina / c.st.sprint_stamina_cost : null;
  const P = { hp: rank(c => c.st.health), cw: rank(c => c.st.combat_weight), spd: rank(top), arm: rank(c => c.st.armor), st: rank(sprintT), rec: rank(c => c.st.stamina_recovery), gs: rank(c => c.gs) };
  const fit = pool.filter(c => (A.diet === 'any' || c.d === A.diet)
    && (A.where === 'any' || (A.where === 'land' ? c.hab === 'land' || c.hab === 'semi' : A.where === 'water' ? c.hab === 'aquatic' || c.hab === 'semi' || (c.hab === 'flyer' && c.aq) : c.hab === 'flyer')));
  const score = c => {
    const p = k => P[k](k === 'hp' ? c.st.health : k === 'cw' ? c.st.combat_weight : k === 'spd' ? top(c) : k === 'arm' ? c.st.armor : k === 'st' ? sprintT(c) : k === 'rec' ? c.st.stamina_recovery : c.gs);
    const style = { fight: 0.5 * p('cw') + 0.5 * p('hp'), hitrun: 0.65 * p('spd') + 0.35 * (1 - p('cw')), tank: 0.55 * p('arm') + 0.45 * p('hp'), explore: 0.5 * p('st') + 0.3 * p('rec') + 0.2 * p('spd') }[A.style];
    const group = { solo: 0.6 * p('hp') + 0.4 * p('cw'), small: 1 - Math.min(1, Math.abs(c.gs - 2.5) / 3), big: 1 - p('gs') }[A.group];
    const size = { small: 1 - p('cw'), medium: 1 - Math.min(1, Math.abs(p('cw') - 0.5) * 2), big: p('cw') }[A.size];
    return { s: 0.45 * style + 0.25 * group + 0.3 * size, p };
  };
  return fit.map(c => Object.assign({ c }, score(c))).sort((a, b) => b.s - a.s).slice(0, 3);
}
function quizWhy(x, A, mods) {
  const c = x.c, p = x.p, out = [];
  const tier = v => v >= 0.9 ? 'top 10%' : v >= 0.75 ? 'top 25%' : null;
  const add = (k, label, val) => { const t = tier(p(k)); if (t) out.push(`${label}: ${val}, ${t} of ${mods ? 'all' : 'official'} dinosaurs`); };
  const sp = L.topSpeed(c), spLabel = { fly_speed: 'Flight', swim_speed: 'Sprint swim', sprint_speed: 'Sprint' }[sp.k];
  if (A.style === 'fight' || A.group === 'solo') { add('cw', 'Combat weight', fmtNum(c.st.combat_weight)); add('hp', 'Health', fmtNum(c.st.health)); }
  if (A.style === 'hitrun' || A.style === 'explore') add('spd', spLabel + ' speed', cms(c.st[sp.k]));
  if (A.style === 'tank') { add('arm', 'Armor', fmtNum(c.st.armor)); add('hp', 'Health', fmtNum(c.st.health)); }
  if (A.style === 'explore' && c.st.sprint_stamina_cost) add('st', 'Sprint time', L.secs(c.st.stamina / c.st.sprint_stamina_cost));
  if (A.group === 'big' || A.group === 'small') out.push(`Takes ${c.gs} group slot${c.gs === 1 ? '' : 's'} of 10`);
  out.push(`${L.dietName(c.d)}, ${HAB_LABEL[c.hab].toLowerCase()}${c.mod ? `, from the ${plain(c.mod.pack || c.mod.name)} mod` : ''}`);
  return [...new Set(out)].slice(0, 4);
}
function whichdinoAnswer(data) {
  const A = {}, said = [];
  for (const [k, , opts] of QUIZ_Q) {
    const v = opt(data, k), o = opts.find(x => x[0] === v);
    if (!o) return { private: 'Pick one answer from each list.' };
    A[k] = v; said.push(o[1]);
  }
  const mods = !!opt(data, 'mods');
  const list = quizPick(A, mods);
  const RANK = ['Best match', 'Also great', 'Worth a try'];
  return { data: { embeds: [{ title: 'Which dinosaur should I play?', url: `${ORIGIN}/quiz`, color: COLORS.amber,
    description: `${said.join(' · ')}\n\n${list.length ? "Picked from your answers using each dinosaur's adult stats. Any dinosaur can be fun; these just fit how you said you like to play." : 'No dinosaur fits all of those answers. Try "Anywhere" or "I don\'t mind".'}`,
    fields: list.map((x, i) => ({ name: `${RANK[i]}: ${plain(x.c.n)}`, value: quizWhy(x, A, mods).map(t => '• ' + t).join('\n') + `\n${link('Stats and abilities', '/dinosaurs/' + x.c.h)} · ${link('Plan a build', '/build/' + x.c.h)}` })),
    footer: { text: `${NAME} · ${mods ? 'official and modded' : 'official'} dinosaurs` } }] } };
}

// ---------- /modpack: a pack's page on /mods ----------
async function modpackAnswer(base, p) {
  let M = null;
  try { M = await L.mods(base); } catch (e) { /* authors and IDs are an extra */ }
  const au = L.packAuthors(p, M);
  const ids = M ? [...new Set(p.d.map(c => M[c.h] && M[c.h][1]).filter(Boolean))] : [];
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const diet = [p.carn ? plural(p.carn, 'carnivore') : '', p.herb ? plural(p.herb, 'herbivore') : ''].filter(Boolean).join(' and ');
  const fields = [{ name: `Dinosaurs (${p.d.length})`, value: fitList(p.d.map(c => `${link(c.n, '/dinosaurs/' + c.h)} (${plain(c.mod.name || '')}, v${c.mod.v != null ? c.mod.v : '–'})`), 1000, '\n') }];
  if (ids.length) fields.push({ name: `Mod ID${ids.length === 1 ? '' : 's'}, one per line`, value: '```\n' + fitList(ids.map(x => String(x).replace(/`/g, '')), 980, '\n') + '\n```' });
  const icon = (await L.icons(800))[p.d[0].id];
  // (v27) the lines a community server needs, and the site's server mod list with this pack already ticked
  const btns = [];
  if (ids.length && ('dx:mc:' + p.s).length <= 90) btns.push({ type: 2, style: 2, label: 'Server config', custom_id: 'dx:mc:' + p.s });
  btns.push({ type: 2, style: 5, label: 'Server mod list', url: `${ORIGIN}/server-mods?add=${encodeURIComponent(p.s)}` });
  return { data: { components: [{ type: 1, components: btns }], embeds: [{ title: `${p.n} ${p.one ? 'mod' : 'mod pack'}`, url: `${ORIGIN}/mods/${p.s}`, color: COLORS.amber,
    description: `${au.length ? `By ${plain(au.join(', '))}. ` : 'Author not listed. '}${plural(p.d.length, 'dinosaur')}${diet ? `: ${diet}` : ''}. Only servers running this mod have its dinosaurs.${p.d.length >= 2 && p.d.length <= 4 ? `\n\n${link('Fight matchup', '/matchup/' + p.d.map(c => c.h).join('/'))}` : ''}`,
    fields, thumbnail: icon ? { url: icon } : undefined, footer: FOOT }] } };
}

// the GameUserSettings.ini lines for a pack (the Server config button under /modpack), as on the site's pack pages:
// one EnabledMods="<ID>" line per mod under [PathOfTitans.Mods], each with the mod's name as a ; comment
const MOD_ID_OK = /^UGC_M_[A-Z0-9]{6,16}_SK$/;
async function modConfigAnswer(base, p) {
  let M = null;
  try { M = await L.mods(base); } catch (e) { return { private: 'The mod IDs could not load. Try again in a moment.' }; }
  const rows = p.d.map(c => ({ c, id: M && M[c.h] && M[c.h][1] })).filter(x => MOD_ID_OK.test(x.id || ''));
  if (!rows.length) return { private: `No mod IDs are listed for ${shown(p.n)}.` };
  const name = t => String(t == null ? '' : t).replace(/[`\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  let text = '[PathOfTitans.Mods]', n = 0;
  for (const x of rows) {
    const add = `\n;${name(x.c.mod.name || x.c.n)}\nEnabledMods="${x.id}"`;
    if (text.length + add.length > 3300) break;
    text += add; n++;
  }
  const more = rows.length - n;
  return { data: { embeds: [{ title: `Server config: ${p.n}`, url: `${ORIGIN}/mods/${p.s}`, color: COLORS.amber,
    description: '```ini\n' + text + '\n```' + (more ? `\n…and ${more} more: copy them all on the ${link('pack page', '/mods/' + p.s)}.` : '')
      + `\nStop the server, paste these lines under \`[PathOfTitans.Mods]\` in \`PathOfTitans/Saved/Config/WindowsServer/GameUserSettings.ini\` (\`LinuxServer\` on Linux), save, and start it again. The server downloads the mods as it starts.`
      + `\n\n${link('How to add mods', '/server-mods')} · ${link('Build a list across packs', '/server-mods?add=' + p.s)}`,
    footer: FOOT }] } };
}

// ---------- /guide and /help ----------
function guideAnswer(g) {
  return { data: { embeds: [{ title: g.t, url: `${ORIGIN}/guides/${g.s}`, color: COLORS.amber,
    description: `${g.sum}\n\n[Read the guide](${ORIGIN}/guides/${g.s}) · [Every guide](${ORIGIN}/guides)`, footer: { text: NAME } }] } };
}
function helpAnswer(appId) {
  const groups = [
    ['Dinosaurs', '/dino stats · /compare 2 to 5 side by side · /growth every stage · /build abilities and Marks · /changes what the latest update changed · /records top 10s · /ability who has it'],
    ['Fights', '/fight who wins (stages and groups too) · /counters who it beats and loses to · /random a surprise matchup · /tournament a 4 to 16 bracket'],
    ['Maps', '/where a region, landmark or resource · /travel trip times for your dinosaur'],
    ['More', '/whichdino the "Which dinosaur should I play?" quiz · /modpack Mod IDs and server config · /guide any guide · /update the latest patch'],
    ['Right-click a message', `Apps → ${LOOKUP}: finds the dinosaurs named in it and answers with stats, the fight or a comparison.`],
    ['Tips', 'Start typing a name and pick it from the list; nicknames like rex, titan, ano and dasp work. Buttons under answers show the result just to you, with a Post in channel button to share it. Nothing the bot says ever pings anyone.'],
  ];
  const add = appId ? `[Add to a server](${ADD_SERVER(appId)}) · [Add to my account](${ADD_ACCOUNT(appId)}) · ` : '';
  return { data: { embeds: [{ title: 'Dinodex: Path of Titans in Discord', url: `${ORIGIN}/discord`, color: COLORS.amber,
    description: `Every answer comes from potdinos.com's current game data and links to the full page.\n\n${add}[Everything it can do](${ORIGIN}/discord)`,
    fields: groups.map(([name, value]) => ({ name, value })), footer: { text: `${NAME} · unofficial fan project` } }] } };
}

// ---------- maps: /where and /travel ----------
async function loadedMaps(ids, ms) {
  const got = await Promise.all(ids.map(id => Promise.race([L.mapData(id), new Promise(r => setTimeout(() => r(null), ms))]).catch(() => null)));
  return got.filter(Boolean);
}
function placesOf(d, kinds) {
  const out = d.regions.map(r => ({ d, t: 'r', id: r.id, name: r.name, x: r, what: 'region' }))
    .concat(d.landmarks.map(l => ({ d, t: 'l', id: l.id, name: l.name, x: l, what: 'landmark' })));
  if (kinds) for (const m of d.markers) out.push({ d, t: 'k', id: m.id, name: m.name, x: m, what: `${m.pts.length} spot${m.pts.length === 1 ? '' : 's'}` });
  return out;
}
function suggestPlaces(maps, q, kinds) {
  const s = String(q || '').trim().toLowerCase();
  let all = [];
  for (const d of maps) all = all.concat(placesOf(d, kinds));
  const hit = (s ? all.filter(p => p.name.toLowerCase().includes(s)) : all)
    .sort((a, b) => (s ? b.name.toLowerCase().startsWith(s) - a.name.toLowerCase().startsWith(s) : 0) || a.name.localeCompare(b.name) || L.MAP_IDS.indexOf(a.d.id) - L.MAP_IDS.indexOf(b.d.id));
  return hit.slice(0, 25).map(p => ({ name: `${p.name} (${p.d.name}, ${p.what})`.slice(0, 100), value: `${p.d.id}|${p.t}|${p.id}`.slice(0, 100) }));
}
// a place picked from the list ("gondwa|r|hoodoo-hills") or typed by name
function findPlaces(maps, q, kinds) {
  const v = String(q || '').trim();
  const m = /^([a-z]+)\|([rlk])\|(.{1,80})$/.exec(v);
  if (m) {
    const d = maps.find(x => x.id === m[1]);
    const p = d && placesOf(d, kinds).find(x => x.t === m[2] && x.id === m[3]);
    return p ? [p] : [];
  }
  const s = v.toLowerCase();
  if (!s) return [];
  let all = [];
  for (const d of maps) all = all.concat(placesOf(d, kinds));
  for (const test of [p => p.name.toLowerCase() === s, p => p.name.toLowerCase().startsWith(s), p => p.name.toLowerCase().includes(s)]) {
    const hit = all.filter(test);
    if (hit.length) return hit;
  }
  return [];
}
const mapPath = p => `/maps/${p.d.id}/${p.t === 'r' ? 'region' : p.t === 'l' ? 'landmark' : 'kinds'}/${encodeURIComponent(p.id)}`;
const coordLines = w => w ? [`Coordinates: ${L.worldText(w)}`, `For /teleport on servers that allow it: \`${L.teleportText(w)}\``] : [];
async function whereAnswer(data) {
  const want = opt(data, 'map');
  const ids = L.MAP_IDS.includes(want) ? [want] : L.MAP_IDS;
  const maps = await loadedMaps(ids, 8000);
  if (!maps.length) return { private: "Potservers' map data isn't answering right now. Try again in a minute." };
  const hits = findPlaces(maps, opt(data, 'place'), true);
  if (!hits.length) return { private: `I couldn't find ${shown(opt(data, 'place'))} on ${want ? L.MAP_NAMES[want] : 'any map'}. Start typing a place and pick it from the list.` };
  const p = hits[0], d = p.d;
  if (p.t === 'k') {
    // a resource: every map that has it (or the one asked for), with the regions that have the most spots
    const kinds = hits.filter(h => h.t === 'k' && h.name === p.name);
    const fields = kinds.map(k => {
      const cnt = new Map();
      for (const pt of k.x.pts) { const r = L.regionAt(k.d, pt); if (r) cnt.set(r.name, (cnt.get(r.name) || 0) + 1); }
      const most = [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([n, c]) => `${plain(n)} (${c})`);
      return { name: `${k.d.name}: ${k.x.pts.length} spot${k.x.pts.length === 1 ? '' : 's'}`, value: `${most.length ? `Most in ${most.join(', ')}. ` : ''}[Show them on the map](${ORIGIN}${mapPath(k)})` };
    });
    return { data: { embeds: [{ title: plain(p.name), url: ORIGIN + mapPath(p), color: COLORS.amber,
      description: `${plain(p.x.catName)} on ${L.and(kinds.map(k => k.d.name))}. The map link turns this layer on, with search and found tracking.`, fields, footer: { text: `${NAME} · map data via Potservers` } }] } };
  }
  const lines = [];
  if (p.t === 'r') {
    lines.push(`A region of ${d.name}.`, ...coordLines(p.x.w));
    const lms = d.landmarks.filter(l => p.x.poly.length > 2 && L.regionAt(d, l.p) === p.x).map(l => plain(l.name));
    if (lms.length) lines.push(`Landmarks here: ${lms.join(', ')}`);
    const res = d.markers.map(m => [m.name, m.pts.filter(pt => L.regionAt(d, pt) === p.x).length]).filter(x => x[1]).sort((a, b) => b[1] - a[1]).slice(0, 8);
    if (res.length) lines.push(`Resources here: ${res.map(([n, c]) => `${plain(n)} ×${c}`).join(' · ')}`);
  } else {
    const r = L.regionAt(d, p.x.p);
    lines.push(`A landmark ${r ? `in ${plain(r.name)}, ` : ''}on ${d.name}.`, ...coordLines(p.x.w));
  }
  lines.push('', `[Open it on the ${d.name} map](${ORIGIN}${mapPath(p)})`);
  return { data: { embeds: [{ title: `${plain(p.name)} · ${d.name}`, url: ORIGIN + mapPath(p), color: COLORS.amber, description: lines.join('\n'), footer: { text: `${NAME} · map data via Potservers` } }] } };
}
function tripTime(m, plan) {
  if (!plan || !(plan.fast > 0)) return null;
  if (!isFinite(plan.T) || m <= plan.fast * plan.T) return m / plan.fast;
  return plan.T + (m - plan.fast * plan.T) / plan.sus;
}
async function travelAnswer(data) {
  const id = opt(data, 'map');
  if (!L.MAP_IDS.includes(id)) return { private: 'Pick a map: Gondwa, Panjura or Riparia.' };
  const e = find(opt(data, 'dino'));
  if (!e) return notFound(opt(data, 'dino'));
  const maps = await loadedMaps([id], 8000);
  if (!maps.length) return { private: "Potservers' map data isn't answering right now. Try again in a minute." };
  const d = maps[0];
  const A = findPlaces(maps, opt(data, 'from'), false)[0], B = findPlaces(maps, opt(data, 'to'), false)[0];
  if (!A || !B) return { private: `I couldn't find ${shown(!A ? opt(data, 'from') : opt(data, 'to'))} on ${d.name}. Start typing a region or landmark and pick it from the list.` };
  const at = p => p.t === 'r' ? p.x.c : p.x.p;
  const m = L.mapMetres(d, at(A), at(B));
  const u = Fight.unit(e), st = e.st || {}, KMH = 1 / 3.6, rows = [];
  const t = (label, sec, note) => { if (sec != null && isFinite(sec)) rows.push(`${label}: **${L.secs(sec)}**${note ? ` (${note})` : ''}`); };
  if (m != null) {
    if (u.zones.includes('ground')) {
      if (st.walk_speed) t('Walking', m / (st.walk_speed * KMH));
      if (st.trot_speed) t('Trotting', m / (st.trot_speed * KMH), 'no stamina used');
      const pl = Fight.runPlan(u, 'ground');
      if (pl) t('Sprinting', tripTime(m, pl), isFinite(pl.T) && m > pl.fast * pl.T ? `stamina runs out after ${L.secs(pl.T)}` : '');
    }
    if (u.zones.includes('water')) {
      if (st.normal_swim_speed) t('Swimming', m / (st.normal_swim_speed * KMH));
      const pw = Fight.runPlan(u, 'water');
      if (pw) t('Sprint swimming', tripTime(m, pw), isFinite(pw.T) && m > pw.fast * pw.T ? `stamina runs out after ${L.secs(pw.T)}` : '');
    }
    if (u.fly > 0) t('Flying', m / u.fly);
  }
  return { data: { embeds: [{ title: `${plain(A.name)} → ${plain(B.name)} · ${d.name}`, url: ORIGIN + mapPath(B), color: tone(e),
    description: `${m == null ? 'Distance unknown' : `**${fmtNum(Math.round(m))} m** in a straight line`} for ${plain(e.n)}.\n\n${rows.join('\n') || 'No speed numbers for this dinosaur.'}\n\nAdult speeds on flat ground; hills, water and detours add time. Region trips run center to center.\n[Measure any trip on the ${d.name} map](${ORIGIN}/maps/${d.id})`,
    footer: { text: `${NAME} · map data via Potservers` } }] } };
}

// ---------- right-click lookup: the dinosaurs a message names ----------
function nameFinder() {
  if (nameFinder.idx === L.mem.index && nameFinder.re) return nameFinder;
  const idx = L.mem.index || [], map = new Map();
  for (const e of idx) { const k = e.n.toLowerCase(); if (!map.has(k) || (map.get(k).mod && !e.mod)) map.set(k, e); }
  for (const [k, h] of Object.entries(NICK)) { const e = idx.find(x => x.h === h); if (e && !map.has(k)) map.set(k, e); }
  const keys = [...map.keys()].sort((a, b) => b.length - a.length).map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  nameFinder.re = keys.length ? new RegExp(`(?<![a-z0-9])(${keys.join('|')})(?![a-z0-9])`, 'g') : null;
  nameFinder.map = map; nameFinder.idx = L.mem.index;
  return nameFinder;
}
function namesIn(text) {
  const F = nameFinder(), out = [];
  if (!F.re) return out;
  const s = String(text || '').toLowerCase().slice(0, 4000);
  F.re.lastIndex = 0;
  let m;
  while ((m = F.re.exec(s))) { const e = F.map.get(m[1]); if (e && !out.includes(e)) out.push(e); if (out.length >= 5) break; }
  return out;
}
async function lookupAnswer(base, data) {
  const msg = data && data.resolved && data.resolved.messages && data.resolved.messages[data.target_id];
  let text = msg ? String(msg.content || '') : '';
  let list = namesIn(text);
  if (!list.length && msg && Array.isArray(msg.embeds)) list = namesIn(msg.embeds.map(x => `${x.title || ''} ${x.description || ''}`).join(' '));
  if (!list.length) return { private: "I couldn't find a dinosaur's name in that message. Full names and nicknames like rex, titan, ano and dasp work." };
  if (list.length === 1) return dinoAnswer(base, list[0]);
  if (list.length === 2) return fightAnswer(base, list[0], list[1]);
  return compareAnswer(base, list);
}

// ---------- routing ----------
const DINO_FIELDS = new Set(['name', 'you', 'them', 'dino', ...ORD]);
// what to suggest while someone types; null when the list needs data that is still loading
async function autocomplete(it) {
  const data = it.data || {}, cmd = data.name;
  const focused = (data.options || []).find(o => o.focused);
  const q = focused && typeof focused.value === 'string' ? focused.value.slice(0, 60) : '';
  const field = focused && focused.name;
  if (cmd === 'ability') return suggestAbility(q);
  if (cmd === 'modpack') return suggestPack(q);
  if (cmd === 'guide') return suggestGuide(q);
  if (cmd === 'where' || (cmd === 'travel' && (field === 'from' || field === 'to'))) {
    const want = opt(data, 'map');
    const maps = await loadedMaps(L.MAP_IDS.includes(want) ? [want] : L.MAP_IDS, 2000);
    return suggestPlaces(maps, q, cmd === 'where');
  }
  if (DINO_FIELDS.has(field)) return suggest(q);
  return [];
}
// a slash command or the right-click lookup
async function run(it, base, appId) {
  const data = it.data || {}, name = data.name;
  if (data.type === 3 && name === LOOKUP) return lookupAnswer(base, data);
  const one = async (k, then) => { const e = find(opt(data, k)); return e ? then(e) : notFound(opt(data, k)); };
  switch (name) {
    case 'dino': return one('name', e => dinoAnswer(base, e));
    case 'fight': {
      const ea = find(opt(data, 'you')), eb = find(opt(data, 'them'));
      if (!ea || !eb) return notFound(!ea ? opt(data, 'you') : opt(data, 'them'));
      return fightAnswer(base, ea, eb, { ga: opt(data, 'your_stage'), gb: opt(data, 'their_stage'), na: opt(data, 'how_many_of_you'), nb: opt(data, 'how_many_of_them') });
    }
    case 'counters': return one('name', async e => ({ data: { embeds: [await countersEmbed(base, e)] } }));
    case 'compare': {
      const list = [];
      for (const k of ORD.slice(0, 5)) {
        const q = opt(data, k);
        if (q == null || String(q).trim() === '') continue;
        const e = find(q);
        if (!e) return notFound(q);
        if (!list.includes(e)) list.push(e);
      }
      if (list.length < 2) return { private: 'Pick at least two different dinosaurs to compare.' };
      return compareAnswer(base, list);
    }
    case 'ability': {
      const emb = await abilityEmbed(base, opt(data, 'name'));
      return emb ? { data: { embeds: [emb] } } : { private: `I couldn't find an ability called ${shown(opt(data, 'name'))}. Start typing its name and pick one from the list.` };
    }
    case 'update': return updateAnswer();
    case 'changes': {
      const q = opt(data, 'name');
      if (q == null || String(q).trim() === '') return changesAnswer(base, null);
      return one('name', e => changesAnswer(base, e));
    }
    case 'records': return recordsAnswer(base, opt(data, 'category'), !!opt(data, 'mods'));
    case 'random': { const [a, b] = randomPair(); return a && b ? fightAnswer(base, a, b) : { private: 'No fight to pick right now.' }; }
    case 'build': return one('name', e => buildAnswer(base, e));
    case 'growth': return one('name', e => growthAnswer(base, e));
    case 'tournament': return tournamentAnswer(base, data);
    case 'whichdino': return whichdinoAnswer(data);
    case 'modpack': { const p = findPack(opt(data, 'name')); return p ? modpackAnswer(base, p) : { private: `I couldn't find a mod pack called ${shown(opt(data, 'name'))}. Start typing its name and pick it from the list.` }; }
    case 'guide': { const g = findGuide(opt(data, 'topic')); return g ? guideAnswer(g) : { private: `I couldn't find a guide about ${shown(opt(data, 'topic'))}. Start typing and pick one from the list.` }; }
    case 'help': return helpAnswer(appId);
    case 'where': return whereAnswer(data);
    case 'travel': return travelAnswer(data);
  }
  return { private: 'Unknown command.' };
}
// a button or menu under an answer. The answer shows just to the person who used it, with a Post in channel button
// (dx:p:<key>) that shows that same answer to everyone. <key> re-creates the exact answer: g/c/b:<h> (growth,
// counters, build), f:<a>:<b>:<stage a>:<stage b>:<how many a>:<how many b> (a fight), mc:<pack> (server config).
const num = (v, lo, hi, d) => { const n = parseInt(v, 10); return n >= lo && n <= hi ? n : d; };
async function componentWork(base, p, values) {
  const gone = { r: { private: 'That dinosaur is no longer listed. Run the command again.' } };
  if (p[0] === 'mc') {
    const pk = L.modPacks().find(x => x.s === p[1]);
    return pk ? { r: await modConfigAnswer(base, pk), key: 'mc:' + pk.s } : { r: { private: 'That mod pack is no longer listed. Run /modpack again.' } };
  }
  const e = L.byH(p[1]);
  if (!e) return gone;
  if (p[0] === 'g') return { r: await growthAnswer(base, e), key: 'g:' + e.h };
  if (p[0] === 'c') return { r: { data: { embeds: [await countersEmbed(base, e)] } }, key: 'c:' + e.h };
  if (p[0] === 'b') return { r: await buildAnswer(base, e), key: 'b:' + e.h };
  if (p[0] === 'sw' || p[0] === 'st' || p[0] === 'f') {
    const eb = L.byH(p[2]);
    if (!eb) return gone;
    let A = e, B = eb, o;
    // dx:sw:<a>:<b>:<stage a>:<stage b>:<n a>:<n b> swaps sides; dx:st:<a>:<b>:<n a>:<n b> takes the stage from the menu
    if (p[0] === 'sw') { A = eb; B = e; o = { ga: num(p[4], 1, 5, 5), gb: num(p[3], 1, 5, 5), na: num(p[6], 1, 10, 1), nb: num(p[5], 1, 10, 1) }; }
    else if (p[0] === 'st') { const g = num((values || [])[0], 1, 5, 5); o = { ga: g, gb: g, na: num(p[3], 1, 10, 1), nb: num(p[4], 1, 10, 1) }; }
    else o = { ga: num(p[3], 1, 5, 5), gb: num(p[4], 1, 5, 5), na: num(p[5], 1, 10, 1), nb: num(p[6], 1, 10, 1) };
    return { r: await fightAnswer(base, A, B, o), key: `f:${A.h}:${B.h}:${o.ga}:${o.gb}:${o.na}:${o.nb}` };
  }
  return { r: { private: 'This button is from an older version of Dinodex. Run the command again.' } };
}
const isPost = it => /^dx:p:/.test(String(((it && it.data) || {}).custom_id || ''));
async function component(it, base) {
  const data = it.data || {};
  const parts = String(data.custom_id || '').split(':');
  if (parts[0] !== 'dx') return { private: 'This button is from an older version of Dinodex. Run the command again.' };
  const post = parts[1] === 'p';
  const { r, key } = await componentWork(base, parts.slice(post ? 2 : 1), data.values);
  if (!r.data) return r;
  if (post) return { data: r.data };
  const rows = (r.data.components || []).slice(0, 4);
  const id = key ? 'dx:p:' + key : '';
  const postRow = id && id.length <= 100 ? [{ type: 1, components: [{ type: 2, style: 1, label: 'Post in channel', custom_id: id }] }] : [];
  return { privateData: Object.assign({}, r.data, { components: rows.concat(postRow) }) };
}

module.exports = { COMMANDS, MESSAGE_COMMANDS, COMMAND_LIST, LOOKUP, ADD_SERVER, ADD_ACCOUNT, autocomplete, run, component, isPost, shown, namesIn, quizPick, REC_CATS };
