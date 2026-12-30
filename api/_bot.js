'use strict';
// The Discord bot's commands: what each answer says, worked out from the site's own data and rules so every answer
// matches potdinos.com. discord.js checks Discord's signature, keeps the pace and sends these answers.
// Every handler returns { data } (shown to the channel), { private: text } or { privateData } (shown only to the
// person who asked).
const crypto = require('crypto');
const L = require('./_lib.js');
const SITE = require('./_site.json');
const NICK = require('./_nick.js');   // the nicknames the site search knows ("rex", "dasp"...), made by build.py from dx/nick.js
const STORE = require('./_store.js');   // (v30) saved choices: /main, /settings, /servermods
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
const SHOW_OPT = (name, description, required) => ({ type: 3, name, description, required: !!required, autocomplete: true, max_length: 100 });
const ORD = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth'];
const ATTACK_OPT = (name, description) => ({ type: 3, name, description, required: false, autocomplete: true, max_length: 100 });
// (v35) Fight conditions, like the site's: how many attacks land, where hits land, and an ambush
const HITS_CHOICES = [['100', 'All of them'], ['75', '3 of 4'], ['67', '2 of 3'], ['50', 'Half']].map(([value, name]) => ({ name, value }));
const HITS_OPT = (name, description) => ({ type: 3, name, description, required: false, choices: HITS_CHOICES });
const AIM_OPT = (name, description) => ({ type: 3, name, description, required: false, choices: [{ name: 'Body (×1)', value: 'body' }, { name: 'Head (×1.2)', value: 'head' }] });
const AMBUSH_OPT = { type: 3, name: 'ambush', description: 'One side lands its biggest hit before the other reacts (default: both start together)', required: false, choices: [
  ['a1', "You strike first: they're standing"], ['a2', "You strike first: they're sitting (×2 damage)"], ['a4', "You strike first: they're asleep (×4 damage)"],
  ['b1', "They strike first: you're standing"], ['b2', "They strike first: you're sitting (×2 damage)"], ['b4', "They strike first: you're asleep (×4 damage)"]].map(([value, name]) => ({ name, value })) };
const FIGHT_FOOT_C = { text: 'On paper: all attacks, with the fight conditions set; bleed damage and buffs not counted' };
// the conditions in a button's id: 5 letters, your hits and theirs (a all, b 3 of 4, c 2 of 3, d half), your aim and
// theirs (b body, h head), the ambush (0 none, p q r: you strike first on a target standing, sitting, asleep; x y z:
// they do). The default, aabb0, is left out.
const KS = [1, 0.75, 2 / 3, 0.5], AMS = { p: 'a1', q: 'a2', r: 'a4', x: 'b1', y: 'b2', z: 'b4' };
function fcOf(o) {
  return { ka: L.SKILL_K[o.ka] || (o.ka > 0 && o.ka < 1 ? o.ka : 1), kb: L.SKILL_K[o.kb] || (o.kb > 0 && o.kb < 1 ? o.kb : 1),
    za: o.za === 'head' ? 'head' : 'body', zb: o.zb === 'head' ? 'head' : 'body', am: /^[ab][124]$/.test(o.am || '') ? o.am : '' };
}
const fcOn = fc => fc.ka < 1 || fc.kb < 1 || fc.za === 'head' || fc.zb === 'head' || !!fc.am;
function fcKey(fc) {
  if (!fcOn(fc)) return '';
  const k = v => 'abcd'[Math.max(0, KS.findIndex(x => Math.abs(x - v) < 1e-9))];
  return k(fc.ka) + k(fc.kb) + fc.za[0] + fc.zb[0] + (Object.keys(AMS).find(x => AMS[x] === fc.am) || '0');
}
function fcUnkey(t) {
  t = String(t || '');
  if (!/^[a-d]{2}[bh]{2}[0pqrxyz]$/.test(t)) return fcOf({});
  return { ka: KS['abcd'.indexOf(t[0])], kb: KS['abcd'.indexOf(t[1])], za: t[2] === 'h' ? 'head' : 'body', zb: t[3] === 'h' ? 'head' : 'body', am: AMS[t[4]] || '' };
}
const fcSwap = fc => ({ ka: fc.kb, kb: fc.ka, za: fc.zb, zb: fc.za, am: fc.am ? (fc.am[0] === 'a' ? 'b' : 'a') + fc.am[1] : '' });
const fcAmb = fc => (fc.am ? { side: fc.am[0], pose: +fc.am[1] } : null);
// (v30) the damage calculator's choices, as in the Stats guide
const HIT_ZONES = [['body', 'Body (×1)', 1], ['head', 'Head (×1.2)', 1.2], ['tail', 'Tail (×0.25)', 0.25]];
const HIT_POSES = [['standing', 'Standing or moving (×1)', 1], ['sitting', 'Sitting (×2)', 2], ['sleeping', 'Sleeping (×4)', 4]];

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
    STAGE_OPT('your_stage'), STAGE_OPT('their_stage'), COUNT_OPT('how_many_of_you'), COUNT_OPT('how_many_of_them'),
    ATTACK_OPT('your_attack', 'Only this attack for you (default: all attacks)'), ATTACK_OPT('their_attack', 'Only this attack for the dinosaur you fight (default: all attacks)'),
    DINO_OPT('them2', 'Another dinosaur you fight, one on one (optional)', false), DINO_OPT('them3', 'One more, one on one (optional)', false),
    // (v34) group fights, like the site's Two groups
    DINO_OPT('ally', 'A different dinosaur on your side, which makes it a group fight (optional)', false),
    { type: 4, name: 'how_many_allies', description: 'How many of that dinosaur on your side (1 to 10, default 1)', required: false, min_value: 1, max_value: 10 },
    { type: 5, name: 'together', description: 'Them, them2 and them3 fight you together as one group, not one at a time', required: false },
    // (v35) Fight conditions
    HITS_OPT('your_hits', 'How many of your attacks land (default: all; misses mean 200 replays and a win chance)'),
    HITS_OPT('their_hits', 'How many of their attacks land (default: all)'),
    AIM_OPT('your_aim', 'Where your hits land (default: body; head ×1.2)'), AIM_OPT('their_aim', 'Where their hits land (default: body; head ×1.2)'),
    AMBUSH_OPT] },
  { name: 'counters', description: 'Who a dinosaur beats and loses to, one on one (potdinos.com fight matchups)', options: [DINO_OPT('name', 'Dinosaur name (default: your saved main)', false)] },
  // (v38)
  { name: 'grab', description: 'Who can clamp, carry, pounce on or grapple a dinosaur, and who it can grab (potdinos.com)', options: [
    DINO_OPT('name', 'Dinosaur name (default: your saved main)', false), STAGE_OPT('stage'),
    { type: 5, name: 'mods', description: 'Include modded dinosaurs (default: official only, unless /settings changed it)', required: false }] },
  { name: 'compare', description: '2 to 5 dinosaurs\' stats side by side (potdinos.com)', options: [DINO_OPT('first', 'First dinosaur'), DINO_OPT('second', 'Second dinosaur'),
    DINO_OPT('third', 'Third dinosaur (optional)', false), DINO_OPT('fourth', 'Fourth dinosaur (optional)', false), DINO_OPT('fifth', 'Fifth dinosaur (optional)', false)] },
  { name: 'ability', description: 'What an ability does and which dinosaurs have it (potdinos.com)', options: [{ type: 3, name: 'name', description: 'Ability name', required: true, autocomplete: true, max_length: 60 }] },
  { name: 'update', description: 'The latest Path of Titans update on potdinos.com' },
  { name: 'changes', description: 'Every number the latest update changed, before and after (potdinos.com patch history)', options: [DINO_OPT('name', 'Only this dinosaur, every update (optional)', false)] },
  { name: 'records', description: 'The top 10 dinosaurs in a category: fastest, toughest, hardest-hitting… (potdinos.com)', options: [
    { type: 3, name: 'category', description: 'Which record', required: true, choices: REC_CATS.map(r => ({ name: r[1], value: r[0] })) },
    { type: 5, name: 'mods', description: 'Include modded dinosaurs (default: official only, unless /settings changed it)', required: false }] },
  { name: 'random', description: 'A random fight between two dinosaurs that can meet: official ones, plus your server\'s mods' },
  { name: 'build', description: 'Every ability by slot with its Marks cost, plus subspecies (potdinos.com build planner)', options: [DINO_OPT('name', 'Dinosaur name')] },
  { name: 'growth', description: 'Health, weight, armor, stamina and speed at every growth stage (potdinos.com)', options: [DINO_OPT('name', 'Dinosaur name')] },
  { name: 'tournament', description: 'A 4 to 16 dinosaur bracket: who comes out on top? (potdinos.com tournament)', options: [
    { type: 4, name: 'size', description: 'How many dinosaurs (the rest are picked at random; default 8, or as many as you name)', required: false, choices: [4, 8, 16].map(n => ({ name: `${n} dinosaurs`, value: n })) },
    ...ORD.map((o, i) => DINO_OPT(o, `${o[0].toUpperCase() + o.slice(1)} dinosaur (optional${i ? '' : '; leave them all empty for a random field'})`, false)),
    // (v35) like the site's tournament settings
    HITS_OPT('hits', 'How many attacks every dinosaur lands (default: all; misses mean 200 replays a match)'),
    { type: 5, name: 'wounds', description: 'Winners keep their wounds into their next fight (default: off)', required: false }] },
  { name: 'whichdino', description: 'Five quick picks, then three dinosaurs that fit how you like to play (potdinos.com quiz)', options: [
    ...QUIZ_Q.map(([k, q, opts]) => ({ type: 3, name: k, description: q, required: true, choices: opts.map(([v, t, h]) => ({ name: h ? `${t} (${hintCase(h)})` : t, value: v })) })),
    { type: 5, name: 'mods', description: 'Include modded dinosaurs (default: official only, unless /settings changed it)', required: false }] },
  { name: 'modpack', description: 'A mod pack\'s dinosaurs, author, version, Mod IDs and server config (potdinos.com)', options: [{ type: 3, name: 'name', description: 'Mod pack or mod name', required: true, autocomplete: true, max_length: 60 }] },
  { name: 'map', description: 'A map picture with only what you pick: albino critters, berries, lookouts and more (potdinos.com)', options: [
    MAP_OPT(true, 'Which map'), SHOW_OPT('show', 'What to show on it: start typing (albino, berries, lookout…) and pick it from the list', true),
    SHOW_OPT('show2', 'Something else on the same picture (optional)'), SHOW_OPT('show3', 'A third thing (optional)'), SHOW_OPT('show4', 'A fourth thing (optional)'), SHOW_OPT('show5', 'A fifth thing (optional)'),
    { type: 3, name: 'region', description: 'Zoom in on one region (optional)', required: false, autocomplete: true, max_length: 60 }] },
  { name: 'where', description: 'Find a region, landmark or resource on Gondwa, Gondwa TLC, Panjura or Riparia (potdinos.com maps)', options: [
    { type: 3, name: 'place', description: 'A region, landmark or resource (berries, fish…)', required: true, autocomplete: true, max_length: 60 },
    MAP_OPT(false, 'Only this map (optional)')] },
  { name: 'travel', description: 'How long a trip between two places takes for a dinosaur (potdinos.com maps)', options: [
    MAP_OPT(true, 'Which map'),
    { type: 3, name: 'from', description: 'Starting region or landmark', required: true, autocomplete: true, max_length: 60 },
    { type: 3, name: 'to', description: 'Where you\'re going', required: true, autocomplete: true, max_length: 60 },
    DINO_OPT('dino', 'The dinosaur that travels')] },
  { name: 'guide', description: 'A potdinos.com guide: growth, combat, nesting, quests, marks and more', options: [{ type: 3, name: 'topic', description: 'What it\'s about', required: true, autocomplete: true, max_length: 60 }] },
  // (v30)
  { name: 'hit', description: 'Damage per hit after weight and armor, and hits to kill (potdinos.com damage calculator)', options: [
    DINO_OPT('attacker', 'The dinosaur that hits'), DINO_OPT('target', 'The dinosaur it hits'),
    { type: 3, name: 'attack', description: 'Which attack (default: its plain damage attack)', required: false, autocomplete: true, max_length: 100 },
    { type: 3, name: 'where', description: 'Where the hit lands (default: body)', required: false, choices: HIT_ZONES.map(z => ({ name: z[1], value: z[0] })) },
    { type: 3, name: 'target_is', description: 'What the target is doing (default: standing or moving)', required: false, choices: HIT_POSES.map(z => ({ name: z[1], value: z[0] })) },
    STAGE_OPT('attacker_stage'), STAGE_OPT('target_stage')] },
  { name: 'vote', description: 'A poll: who wins a fight? The Dinodex verdict is hidden until someone taps it', options: [
    DINO_OPT('first', 'First dinosaur'), DINO_OPT('second', 'Second dinosaur'),
    { type: 4, name: 'hours', description: 'How long the vote runs (default 1 day)', required: false, choices: [[1, '1 hour'], [4, '4 hours'], [24, '1 day'], [72, '3 days']].map(([value, name]) => ({ name, value })) }] },
  { name: 'guess', description: 'Guess the dinosaur: one hint at a time, anyone can guess', options: [
    { type: 5, name: 'mods', description: 'Include modded dinosaurs (default: official only, unless /settings changed it)', required: false }] },
  { name: 'upcoming', description: "What Alderon has announced and not released yet (potdinos.com What's coming)", options: [
    { type: 3, name: 'item', description: 'One announcement in full (optional)', required: false, autocomplete: true, max_length: 100 }] },
  { name: 'ai', description: 'The AI dinosaurs spotted on the official servers (potdinos.com wildlife guide)' },
  { name: 'fish', description: 'What eating each fish does (potdinos.com wildlife guide)', options: [
    { type: 3, name: 'fish', description: 'One fish (optional)', required: false, choices: (SITE.fish || []).slice(0, 25).map(f => ({ name: f[0].slice(0, 100), value: f[0].slice(0, 100) })) }] },
  { name: 'nest', description: "A dinosaur's nest materials and where to find the most of each (potdinos.com maps)", options: [
    DINO_OPT('dino', 'Dinosaur name'), MAP_OPT(true, 'Which map')] },
  { name: 'search', description: 'Find anything on potdinos.com: dinosaurs, abilities, mod packs, guides, pages, map places', options: [
    { type: 3, name: 'query', description: 'What to find', required: true, autocomplete: true, max_length: 100 }] },
  { name: 'howto', description: 'Ask a question and get the part of a potdinos.com guide that answers it', options: [
    { type: 3, name: 'question', description: 'Your question, like "how do I get Marks?"', required: true, autocomplete: true, max_length: 100 }] },
  { name: 'main', description: 'Save your main dinosaur: /fight, /hit and /counters can start from it', options: [
    { type: 1, name: 'set', description: 'Save your main dinosaur', options: [DINO_OPT('dino', 'Your main dinosaur'), STAGE_OPT('stage')] },
    { type: 1, name: 'show', description: 'See your saved main dinosaur' },
    { type: 1, name: 'clear', description: 'Forget your saved main dinosaur' }] },
  { name: 'settings', description: "This server's speed units and modded dinosaurs (changing them needs Manage Server)", options: [
    { type: 3, name: 'units', description: 'Speed units in this server', required: false, choices: [['game', 'Game units (cm/s), like the site'], ['kmh', 'km/h'], ['mph', 'mph']].map(([value, name]) => ({ name, value })) },
    { type: 5, name: 'mods', description: 'Modded dinosaurs on by default in /records, /whichdino, /guess, and /random without server mods', required: false },
    { type: 5, name: 'reset', description: "Forget everything saved for this server, its mods too", required: false },
    { type: 5, name: 'scores', description: 'Count /trivia and /guess wins in this server, shown with /scores', required: false }] },
  { name: 'servermods', description: "This server's own mods, for random fights, tournaments, name suggestions and answers with mods on", options: [
    { type: 1, name: 'set', description: 'Paste your server mod list link or EnabledMods lines (needs Manage Server)' },
    { type: 1, name: 'show', description: "Show this server's mods" },
    { type: 1, name: 'clear', description: "Forget this server's mods (needs Manage Server)" }] },
  // (v34)
  { name: 'alerts', description: 'Get potdinos.com update posts in a channel of this server (needs Manage Webhooks)', options: [
    { type: 5, name: 'off', description: 'Stop the update posts in this server', required: false }] },
  { name: 'trivia', description: 'A quick Path of Titans question with answer buttons: the first right answer wins' },
  { name: 'scores', description: "This server's /trivia and /guess winners (a moderator turns scores on in /settings)" },
  { name: 'quest', description: 'A quest on Gondwa, Gondwa TLC, Panjura or Riparia: what to do, where, a map link (potdinos.com)', options: [
    { type: 3, name: 'name', description: 'Quest name', required: true, autocomplete: true, max_length: 100 }, MAP_OPT(false, 'Which map (optional)')] },
  { name: 'postupdate', description: 'Post the latest potdinos.com update to your updates channel (Dinodex owner only)', default_member_permissions: '0' },
  { name: 'help', description: 'Everything Dinodex can do, and how to add it' },
];
// right-click a message → Apps → Dinodex lookup
const LOOKUP = 'Dinodex lookup';
const MESSAGE_COMMANDS = [{ type: 3, name: LOOKUP }];
const COMMAND_LIST = COMMANDS.filter(c => c.name !== 'help' && c.name !== 'postupdate').map(c => '/' + c.name).join(', ') + ' and /help';

// ---------- names: dinosaurs (with players' nicknames), abilities, packs, guides, places ----------
const fmtDate = iso => { if (!iso) return ''; const d = new Date(iso + 'T12:00:00Z'); return isNaN(d) ? iso : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }); };
// (v30) "@main" is the person's saved main dinosaur (/main), offered first in the lists
const MAIN = '@main';
const mainOf = () => { const m = L.ctx().main; const e = m && L.byH(m.h); return e ? { e, stage: m.stage >= 1 && m.stage <= 5 ? m.stage : 5 } : null; };
function find(q) {
  const s = String(q || '').trim().toLowerCase();
  if (!s) return null;
  if (s === MAIN) { const m = mainOf(); return m ? m.e : null; }
  const idx = L.mem.index || [];
  if (NICK[s.replace(/\s+/g, '')]) { const e = idx.find(x => x.h === NICK[s.replace(/\s+/g, '')]); if (e) return e; }
  return idx.find(e => e.h === s || e.id === s) || idx.find(e => e.n.toLowerCase() === s)
    || idx.find(e => !e.mod && e.n.toLowerCase().startsWith(s)) || idx.find(e => e.n.toLowerCase().startsWith(s))
    || idx.find(e => e.n.toLowerCase().includes(s)) || null;
}
// (v30) official dinosaurs first, then this server's own mods (/servermods), then every other mod; the person's main
// dinosaur at the very top when the field takes it
function suggest(q, withMain) {
  const s = String(q || '').trim().toLowerCase();
  const own = new Set((serverMods() || []).map(e => e.h));
  const rank = e => (!e.mod ? 0 : own.has(e.h) ? 1 : 2);
  const idx = (L.mem.index || []).slice().sort((a, b) => (rank(a) - rank(b)) || a.n.localeCompare(b.n));
  let hit = s ? idx.filter(e => e.n.toLowerCase().includes(s)).sort((a, b) => (b.n.toLowerCase().startsWith(s) - a.n.toLowerCase().startsWith(s))) : idx;
  const nick = Object.keys(NICK).filter(k => s && k.startsWith(s.replace(/\s+/g, ''))).map(k => idx.find(e => e.h === NICK[k])).filter(Boolean);
  hit = [...new Set(nick.concat(hit))];
  const out = hit.slice(0, 25).map(e => ({ name: e.n.slice(0, 100), value: e.h }));
  const m = withMain && mainOf();
  if (m && (!s || m.e.n.toLowerCase().includes(s) || 'your main'.startsWith(s))) {
    out.unshift({ name: `Your main: ${m.e.n}${m.stage < 5 ? ` (${L.STAGES[m.stage - 1]})` : ''}`.slice(0, 100), value: MAIN });
    if (out.length > 25) out.length = 25;
  }
  return out;
}
// ---------- (v30) this server's dinosaurs: the official ones plus the server's own mods, when it saved a list ----------
function serverMods() {
  const list = L.ctx().serverMods;
  return Array.isArray(list) ? list.map(h => L.byH(h)).filter(e => e && e.mod) : null;
}
// what "modded dinosaurs" means here: this server's own mods when it saved a list, otherwise every mod
function modPool() { const s = serverMods(); return s && s.length ? s : (L.mem.index || []).filter(c => c.mod); }
const modsWord = () => { const s = serverMods(); return s && s.length ? "official dinosaurs and this server's mods" : 'official and modded dinosaurs'; };
// the switch for commands with a mods option: what the person picked, else this server's setting (off by default)
const modsOn = v => (v == null ? !!L.ctx().modsDefault : !!v);
// (v30) the site's picture card for a dinosaur, its speed in this server's units
const dinoPicture = h => { const u = L.ctx().units; return L.picture('/dinosaurs/' + h + (u === 'kmh' || u === 'mph' ? '?u=' + u : '')); };
// random picks: the official dinosaurs, plus this server's own mods (or every mod, when the server switched mods on)
function randomPool() {
  const off = (L.mem.index || []).filter(c => !c.mod), s = serverMods();
  return off.concat(s && s.length ? s : L.ctx().modsDefault ? modPool() : []);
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
const notFound = q => (String(q || '').trim().toLowerCase() === MAIN ? { private: "You haven't saved a main dinosaur yet. Save one with /main set, or pick a dinosaur from the list." }
  : { private: `I couldn't find ${shown(q)}. Start typing a dinosaur's name and pick one from the list.` });
const link = (text, path) => `[${plain(String(text).replace(/[[\]]/g, ''))}](${ORIGIN}${path})`;
const cms = kmh => L.speedTxt(kmh);   // (v30) in this server's speed units (cm/s unless /settings says otherwise)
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
const GROUP_SLOTS = 12;   // (v47) a group on the official servers (Alderon's Gameplay F.A.Q); community servers set their own (MaxGroupSize)
// (v47) when it came into the game and when it had its TLC, with Alderon's posts (the dates are in data/index.json)
const postDay = d => `[${fmtDate(d[0])}](${/^https:/.test(d[1]) ? d[1] : 'https://pathoftitans.com/blog/' + d[1]})`;
const datesLine = c => (c.mod || (!c.rel && !c.tlc) ? '' : [c.rel ? `Added ${postDay(c.rel)}` : '', c.tlc ? `TLC ${postDay(c.tlc)}` : 'no TLC yet'].filter(Boolean).join(' · '));
async function dinoEmbed(base, e) {
  const c = await L.full(base, e.h);
  const st = c.st || {}, sp = L.topSpeed(c), icon = (await L.icons(1200))[c.id];
  const f = (name, v, inline = true) => ({ name, value: String(v), inline });
  const fields = [f('Health', fmtNum(st.health)), f('Combat weight', fmtNum(st.combat_weight)), f('Armor', fmtNum(st.armor || 1)),
    f(sp.label[0].toUpperCase() + sp.label.slice(1) + ` (${L.speedUnit()})`, sp.v != null ? fmtNum(L.speedVal(sp.v)) : '–'),
    f('Stamina', `${fmtNum(st.stamina)} (+${fmtNum(st.stamina_recovery)}/s)`), f('Group slots', c.gs)];
  const atk = Fight.loadout(c, 'all').slice(0, 4).map(a => `${a.name} ${fmtNum(Fight.perHit(a))}`);
  if (atk.length) fields.push(f('Attacks', atk.join(' · '), false));
  return {
    title: c.n, url: `${ORIGIN}/dinosaurs/${c.h}`, color: tone(c),
    description: `${L.dietName(c.d)} · ${L.dietName(L.HAB[c.hab] || c.hab)} · ${c.mod ? `${plain(c.mod.pack || c.mod.name)} mod (v${c.mod.v})` : 'Official'} · ${L.abilityCount(c)} abilities${datesLine(c) ? '\n' + datesLine(c) : ''}`,
    fields, thumbnail: icon ? { url: icon } : undefined, footer: FOOT,
    image: { url: dinoPicture(c.h) },   // (v30) the site's card for this dinosaur
  };
}
const dinoAnswer = async (base, e) => ({ data: { embeds: [await dinoEmbed(base, e)], components: dinoButtons(e.h) } });

// ---------- /fight, /random, the Swap sides button and the Rematch menu ----------
// o: ga, gb = growth stages, na, nb = how many, aa, ab = only this attack (an id from Fight.attacksOf, as in the
// matchup page's Attacks menu; otherwise all attacks). more: (v30) up to two more dinosaurs to fight, each one on one
// like the site's matchup page with 3 or 4 dinosaurs (their stage, count and attacks follow "them").
const hitText = o => [o.dmg || !o.pierce ? fmtNum(o.dmg) : '', o.pierce ? `${fmtNum(o.pierce)} armor-piercing` : ''].filter(Boolean).join(' + ');
const attackLabel = o => `${o.name} · ${hitText(o)}${o.cd ? ` / ${fmtNum(o.cd)} s` : ''}`;
// an attack picked from the list (its id) or typed (its name), or null for all attacks
function attackOf(c, q) {
  const s = String(q == null ? '' : q).trim();
  if (!s) return null;
  const all = Fight.attacksOf(c), t = s.toLowerCase();
  return all.find(x => x.id === s) || all.find(x => x.name.toLowerCase() === t) || all.find(x => x.name.toLowerCase().startsWith(t)) || all.find(x => x.name.toLowerCase().includes(t)) || null;
}
const atkKey = id => encodeURIComponent(id || '');
const atkUnkey = k => { try { return decodeURIComponent(k || ''); } catch (e) { return ''; } };
async function fightAnswer(base, ea, eb, o, more) {
  o = o || {};
  more = (more || []).filter((e, i, a) => e && e !== ea && e !== eb && a.indexOf(e) === i).slice(0, 2);
  const F = await Promise.all([ea, eb, ...more].map(e => L.full(base, e.h)));
  const A = F[0], B = F[1];
  const xa = attackOf(A, o.aa), xb = attackOf(B, o.ab);
  const missed = [o.aa && !xa ? A.n : '', o.ab && !xb ? B.n : ''].filter(Boolean);
  // (v35) Fight conditions: yours, and theirs for every dinosaur you fight
  const fc = o.fc || fcOf({}), fk = fcKey(fc);
  const U = await Promise.all(F.map((c, i) => i === 0 ? L.fighter(c, { stage: o.ga, count: o.na, mode: xa ? xa.id : 'all', skill: fc.ka, zone: fc.za })
    : L.fighter(c, { stage: o.gb, count: o.nb, mode: i === 1 && xb ? xb.id : 'all', skill: fc.kb, zone: fc.zb })));
  const uA = U[0];
  const uses = (Uu, u, m) => (Uu.atk.filter(a => u[a.id]).sort((p, q) => u[q.id] - u[p.id]).map(a => `${a.name} ×${u[a.id]}`).join(', ') || 'none') + (m ? `, ${m} missed` : '');
  const fights = U.slice(1).map((uB, i) => {
    const R = Fight.playPair(uA, uA.count, uB, uB.count, { ambush: fcAmb(fc) });
    const lines = [`**${plain(L.verdict(R, uA, uB))}.**`, `Your attacks: ${uses(uA, R.a.uses, R.a.missed)}`, `Their attacks: ${uses(uB, R.b.uses, R.b.missed)}`];
    const M = Fight.meet(A, F[i + 1]);
    if (!M.ok) lines.push("These two can't normally meet (one lives only in the water); this assumes a fight at the water's edge.");
    else {
      const run = Fight.chase(uA, uB, 25, M.where);
      if (run) lines.push(`If you run (25 m head start): ${run.caught ? `they catch you in ${L.secs(run.t)}` : 'you get away'}.`);
    }
    return { R, uB, lines };
  });
  const g = U.map(u => u.want), n = U.map(u => u.count), q = [];
  if (g.some(x => x !== 5)) q.push('g=' + g.join(','));
  if (n.some(x => x !== 1)) q.push('n=' + n.join(','));
  const C = { skill: F.map((c, i) => (i ? fc.kb : fc.ka)), zone: F.map((c, i) => (i ? fc.zb : fc.za)), amb: fcAmb(fc), am: fc.am };
  q.push(...L.condQuery(C));
  const path = `/matchup/${F.map(c => c.h).join('/')}${q.length ? '?' + q.join('&') : ''}`;
  const url = ORIGIN + path;
  const notes = [];
  if (fk) notes.push(`Fight conditions: ${plain(L.condText(C, F.map(c => c.n), false))}.`);
  if (xa) notes.push(`You use only ${plain(attackLabel(xa))}.`);
  if (xb) notes.push(`${plain(B.n)} uses only ${plain(attackLabel(xb))}.`);
  if (missed.length) notes.push(`That attack isn't in ${plain(L.and(missed))}'s kit, so all attacks are used.`);
  const ak = (xa || xb || fk) ? `:${atkKey(xa && xa.id)}:${atkKey(xb && xb.id)}${fk ? ':' + fk : ''}` : '';
  const components = [];
  const fit = id => id.length <= 100;
  if (F.length === 2) {
    const sw = `dx:sw:${A.h}:${B.h}:${g[0]}:${g[1]}:${n[0]}:${n[1]}${ak}`;
    if (fit(sw)) components.push({ type: 1, components: [{ type: 2, style: 2, label: 'Swap sides', custom_id: sw }] });
    const st = `dx:st:${A.h}:${B.h}:${n[0]}:${n[1]}${ak}`;
    if (fit(st)) components.push({ type: 1, components: [{ type: 3, custom_id: st, placeholder: 'Rematch at another growth stage', options: L.STAGES.map((s, i) => ({ label: `Both ${s}`, value: String(i + 1) })) }] });
  } else {
    const sm = `dx:sm:${F.map(c => c.h).join(',')}:${n[0]}:${n[1]}${xa || fk ? ':' + atkKey(xa && xa.id) : ''}${fk ? ':' + fk : ''}`;
    if (fit(sm)) components.push({ type: 1, components: [{ type: 3, custom_id: sm, placeholder: 'Rematch at another growth stage', options: L.STAGES.map((s, i) => ({ label: `Everyone ${s}`, value: String(i + 1) })) }] });
  }
  // (v30) the site's own picture of this matchup; not when one attack is picked, which the picture can't show
  const image = !xa && !xb ? { url: L.picture(path) } : undefined;
  if (F.length === 2) {
    const R = fights[0].R;
    return { data: { embeds: [{ title: `${L.who(uA)} vs ${L.who(fights[0].uB)}`, url, color: R.winner === 'a' ? COLORS.herbivore : R.winner === 'b' ? COLORS.carnivore : COLORS.amber,
      description: fights[0].lines.join('\n') + (notes.length ? '\n' + notes.join(' ') : '') + `\n\n[Full breakdown, growth stages and fight log](${url})`, footer: fk ? FIGHT_FOOT_C : FIGHT_FOOT, image }], components } };
  }
  const wins = fights.filter(f => f.R.winner === 'a').length;
  return { data: { embeds: [{ title: clip(`${L.who(uA)} vs ${L.and(fights.map(f => L.who(f.uB)))}`, 250), url, color: wins === fights.length ? COLORS.herbivore : wins === 0 ? COLORS.carnivore : COLORS.amber,
    description: `One on one against each of them, like the site's fight matchup.${notes.length ? ' ' + notes.join(' ') : ''}\n\n[Full breakdown, growth stages and fight logs](${url})`,
    fields: fights.map(f => ({ name: clip(`vs ${plain(L.who(f.uB))}`, 250), value: clip(f.lines.join('\n'), 1000) })), footer: fk ? FIGHT_FOOT_C : FIGHT_FOOT, image }], components } };
}
// (v34) Two groups: es lists the dinosaurs (your side first), counts how many of each, t the side of each (1 you,
// 2 them), as the site's fight matchup takes them (/matchup/...?n=...&t=...); ga and gb are the sides' growth stages
async function groupFight(base, es, counts, t, ga, gb, aa, ab, fc) {
  const F = await Promise.all(es.map(e => L.full(base, e.h)));
  const ib = t.indexOf('2');
  const xa = attackOf(F[0], aa), xb = attackOf(F[ib], ab);
  const missed = [aa && !xa ? F[0].n : '', ab && !xb ? F[ib].n : ''].filter(Boolean);
  // (v35) Fight conditions: yours for your side, theirs for theirs
  fc = fc || fcOf({});
  const fk = fcKey(fc);
  const U = await Promise.all(F.map((c, i) => L.fighter(c, { stage: t[i] === '1' ? ga : gb, count: counts[i], mode: i === 0 && xa ? xa.id : i === ib && xb ? xb.id : 'all',
    skill: t[i] === '1' ? fc.ka : fc.kb, zone: t[i] === '1' ? fc.za : fc.zb })));
  const G = L.groups(F, U, t);
  if (!G) return { private: 'Something went wrong setting up that group fight. Try again.' };
  const R = Fight.play(G.a, G.b, { ambush: fcAmb(fc) });
  const uses = (Uu, u, m) => (Uu.atk.filter(a => u[a.id]).sort((p, q) => u[q.id] - u[p.id]).map(a => `${a.name} ×${u[a.id]}`).join(', ') || 'no hits landed') + (m ? `, ${m} missed` : '');
  const did = (S, list) => list.map((g, k) => `${plain(L.who(g.U))}: ${g.U.atk.length ? uses(g.U, S.kinds[k].uses, S.kinds[k].missed) : 'no damaging attack listed'}`).join('\n');
  const sa = L.groupSlots(G.a), sb = L.groupSlots(G.b);
  const lines = [`**${plain(L.groupVerdict(R, G))}.**`, '', '**Your side**', did(R.a, G.a), '**Their side**', did(R.b, G.b), '',
    `Group slots (adult): your side ${sa}, their side ${sb}${sa > GROUP_SLOTS || sb > GROUP_SLOTS ? ` (a group on the official servers has ${GROUP_SLOTS})` : ''}.`,
    'Each side hits the first enemy still standing, in the order you listed them.'];
  const apart = [];
  for (const a of G.a) for (const b of G.b) if (!Fight.meet(a.c, b.c).ok) apart.push(`${a.c.n} and ${b.c.n}`);
  if (apart.length) lines.push(`Some can't normally meet (${plain(L.and(apart))}); this assumes a fight at the water's edge.`);
  if (xa) lines.push(`${plain(F[0].n)} uses only ${plain(attackLabel(xa))}.`);
  if (xb) lines.push(`${plain(F[ib].n)} uses only ${plain(attackLabel(xb))}.`);
  if (missed.length) lines.push(`That attack isn't in ${plain(L.and(missed))}'s kit, so all attacks are used.`);
  const C = { skill: F.map((c, i) => (t[i] === '1' ? fc.ka : fc.kb)), zone: F.map((c, i) => (t[i] === '1' ? fc.za : fc.zb)), amb: fcAmb(fc), am: fc.am };
  if (fk) lines.push(`Fight conditions: ${plain(L.condText(C, F.map(c => c.n), true))}.`);
  const g = U.map(u => u.want), n = U.map(u => u.count), q = [];
  if (g.some(x => x !== 5)) q.push('g=' + g.join(','));
  if (n.some(x => x !== 1)) q.push('n=' + n.join(','));
  q.push('t=' + t);
  q.push(...L.condQuery(C));
  const path = `/matchup/${F.map(c => c.h).join('/')}?${q.join('&')}`;
  const url = ORIGIN + path;
  const components = [];
  const gs = `dx:gs:${F.map(c => c.h).join(',')}:${n.join(',')}:${t}${fk ? ':' + fk : ''}`;
  if (gs.length <= 100) components.push({ type: 1, components: [{ type: 3, custom_id: gs, placeholder: 'Rematch at another growth stage', options: L.STAGES.map((s, i) => ({ label: `Everyone ${s}`, value: String(i + 1) })) }] });
  return { data: { embeds: [{ title: clip(`${L.sideWho(G.a)} vs ${L.sideWho(G.b)}`, 250), url, color: R.winner === 'a' ? COLORS.herbivore : R.winner === 'b' ? COLORS.carnivore : COLORS.amber,
    description: clip(lines.join('\n'), 3800) + `\n\n[Full breakdown, fight log and Watch the fight](${url})`, footer: fk ? FIGHT_FOOT_C : FIGHT_FOOT,
    image: !xa && !xb ? { url: L.picture(path) } : undefined }], components } };
}
function randomPair() {
  const pool = randomPool();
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

// ---------- (v38) /grab: the site's "Who can grab whom" ----------
async function grabAnswer(base, e, stage, mods) {
  const c = await L.full(base, e.h);
  const rows = (await L.abilities(base, false)).concat(mods || c.mod ? await L.abilities(base, true) : []);
  const G = Fight.grabIndex(rows), notes = [];
  let sc = null;
  if (stage < 5) {
    const cv = await L.curves(c.id || c.h.replace(/-/g, '_'));
    sc = cv ? Fight.stageScaler(cv, stage) : null;
    if (!sc) { notes.push("Potservers' growth numbers didn't load, so this shows an adult."); stage = 5; }
  }
  const k = (...n) => { const v = sc ? sc(...n) : null; return v == null ? 1 : v; };
  const cw = Math.round((c.st.combat_weight || 0) * k('Combat weight')), n0 = v => Math.round(v).toLocaleString('en-US');
  const pool = (L.mem.index || []).filter(o => !o.mod).concat(mods ? modPool() : []).filter((o, i, a) => o.h !== c.h && G[o.h] && a.indexOf(o) === i);
  const shore = o => (Fight.meet(c, o).ok ? '' : ', at the shore');
  const top = o => { const x = G[o.h].hold; return x.max + (x.boost ? x.boost.by : 0); };
  const hold = pool.filter(o => G[o.h].hold).sort((a, b) => top(b) - top(a)), can = o => Fight.grabs(G[o.h].hold, cw);
  const upTo = o => { const x = G[o.h].hold; return can(o) === 'boost' || (can(o) === 'no' && x.boost) ? `up to ${n0(x.max + x.boost.by)} with ${plain(x.boost.name)}` : `up to ${n0(x.max)}`; };
  const need = x => (x.min == null ? '' : `, ${n0(x.min)} and up`);
  const latch = pool.filter(o => G[o.h].latch || G[o.h].grapple).sort((a, b) => a.n.localeCompare(b.n)), g1 = o => G[o.h].latch || G[o.h].grapple;
  const list = a => (a.length ? fitList(a) : 'None');
  const who = `${stage < 5 ? L.STAGES[stage - 1].toLowerCase() + ' ' : ''}${plain(c.n)}`;
  const fields = [
    { name: `Can hold it (${hold.filter(o => can(o) !== 'no').length})`, value: list(hold.filter(o => can(o) !== 'no').map(o => `${plain(o.n)} (${plain(G[o.h].hold.name)}, ${upTo(o)}${shore(o)})`)) },
    { name: `Can latch on (${latch.filter(o => Fight.grabs(g1(o), cw) === 'yes').length})`, value: list(latch.filter(o => Fight.grabs(g1(o), cw) === 'yes').map(o => `${plain(o.n)} (${plain(g1(o).name)}${need(g1(o))}${shore(o)})`)) },
    { name: "Can't grab it", value: list(hold.filter(o => can(o) === 'no').map(o => `${plain(o.n)} (${upTo(o)})`).concat(latch.filter(o => Fight.grabs(g1(o), cw) === 'no').map(o => `${plain(o.n)} (${n0(g1(o).min)} and up)`))) },
  ];
  // what it can grab itself, official adults
  const mine = G[c.h] || {}, adults = (L.mem.index || []).filter(o => !o.mod && o.h !== c.h).sort((a, b) => b.st.combat_weight - a.st.combat_weight || a.n.localeCompare(b.n));
  const reach = g => fitList(adults.filter(o => Fight.grabs(g, o.st.combat_weight) !== 'no').map(o => plain(o.n)), 900) || 'no official adult';
  if (mine.hold) {
    const m = Object.assign({}, mine.hold, { max: mine.hold.max * k('Carry capacity') });
    fields.push(m.max < 1 ? { name: clip(`Its ${m.name}`, 250), value: "Can't hold anything at this age." } : { name: clip(`Its ${m.name}: up to ${n0(m.max)}${m.boost ? ` (${n0(m.max + m.boost.by)} with ${m.boost.name})` : ''}`, 250), value: reach(m) });
  }
  const up = mine.grapple ? Object.assign({}, mine.grapple, { min: mine.grapple.min * k(mine.grapple.name + ' min combat weight') }) : mine.latch;
  if (up) fields.push({ name: clip(up.min == null ? `Its ${up.name}: no weight limit in the game data` : `Its ${up.name}: ${n0(up.min)} combat weight and up`, 250), value: up.min == null ? 'It can latch onto any of them.' : reach(up) });
  const icon = (await L.icons(800))[c.id];
  return { data: { embeds: [{ title: `Who can grab ${c.n}?`, url: `${ORIGIN}/grab/${c.h}${stage < 5 || (mods && !c.mod) ? '?' + [stage < 5 ? 'g=' + stage : '', mods && !c.mod ? 'mods=1' : ''].filter(Boolean).join('&') : ''}`, color: tone(c),
    description: [`${/^[aeiou]/i.test(who) ? 'An' : 'A'} ${who} has **${n0(cw)}** combat weight. Clamps and carries only work up to a weight; some pounces and grapples need a target that's heavy enough.${mine.hold || up ? ' The dinosaurs it can grab are adults.' : ''}`].concat(notes).join('\n'),
    fields, thumbnail: icon ? { url: icon } : undefined, footer: FOOT }] } };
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
  const ga = sa.v != null ? L.speedVal(sa.v) : null, gb = sb.v != null ? L.speedVal(sb.v) : null;
  if (sa.k === sb.k) row(`Top speed, ${sa.label} (${L.speedUnit()})`, ga, gb, 1);
  else lines.push(`Top speed (${L.speedUnit()}): ${sa.label} ${fmtNum(ga)} vs ${sb.label} ${fmtNum(gb)}`);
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
    ['Top speed', (c, i) => sp[i].v != null ? L.speedVal(sp[i].v) : null, sameSpeed ? 1 : 0, (c, i) => ` ${L.speedUnit()}${sameSpeed ? '' : ` (${sp[i].label})`}`],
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
  const desc = first && first[6] ? plainPlural(first[6]).trim() : '';
  const url = `${ORIGIN}/abilities?q=${encodeURIComponent(pick.n)}${off.length ? '' : '&mods=1'}`;
  return {
    title: pick.n.slice(0, 250), url, color: COLORS.amber,
    description: (desc ? plain(desc.length > 700 ? desc.slice(0, 700).trimEnd() + '…' : desc) + '\n\n' : '') + `[Exact numbers for every dinosaur](${url})`,
    fields, footer: FOOT,
  };
}

// ---------- (v30) the site's own words: [[Name]] links, sources, guide sections ----------
function nameLink(n) {
  const idx = L.mem.index || [], t = String(n).toLowerCase();
  const e = idx.find(x => !x.mod && x.n.toLowerCase() === t) || idx.find(x => x.n.toLowerCase() === t);
  return e ? link(n, '/dinosaurs/' + e.h) : plain(n);
}
// text written for the site's Game updates and What's coming pages: plain words, [[Name]] a link to that dinosaur
const updText = t => String(t || '').split(/(\[\[[^\]]+\]\])/).map(x => (/^\[\[.+\]\]$/.test(x) ? nameLink(x.slice(2, -2)) : plain(x))).join('');
// guide text, already markdown (build.py made it from the guide's HTML): only the [[Name]] links are left to make
const guideText = t => String(t || '').replace(/\[\[([^\]]+)\]\]/g, (m, n) => nameLink(n));
const noLinks = t => String(t || '').replace(/\[\[([^\]]+)\]\]/g, '$1');
const srcText = src => (src || []).map(([l, u]) => (u ? `[${plain(l).replace(/[[\]]/g, '')}](${u})` : plain(l))).join(' · ');
const SECTIONS = SITE.sections || [];
const sectionOf = (g, h) => SECTIONS.find(x => x.g === g && x.h === h) || null;
// markdown cut at a paragraph (or a line) before max characters, so no link or list item is cut in half
function cutText(t, max) {
  t = String(t || '');
  if (t.length <= max) return t;
  let cut = t.lastIndexOf('\n\n', max);
  if (cut < max * 0.5) cut = t.lastIndexOf('\n', max);
  if (cut < max * 0.5) cut = t.lastIndexOf(' ', max);
  return t.slice(0, cut > 0 ? cut : max).trimEnd() + '\n…';
}

// ---------- /update (v30: with the news from the Game updates page) and /changes: the Patch history page ----------
function updateAnswer() {
  const v = L.mem.version || {};
  const hot = v.hotfix && (!v.patch_date || (v.hotfix_date || '') >= v.patch_date);
  const title = hot ? v.hotfix : v.patch, date = hot ? v.hotfix_date : v.patch_date, url = hot ? v.hotfix_url : v.patch_url;
  const when = u => (u.day ? fmtDate(u.day) : u.when || '');
  const fields = (SITE.updates || []).slice(0, 3).map(u => {
    const lines = [[when(u), u.plat].filter(Boolean).map(plain).join(' · ')].filter(Boolean).concat(u.pts.map(x => '- ' + updText(x)));
    if (u.note) lines.push(`*${plain(u.note)}*`);
    return { name: clip(`${u.t}${u.sub ? ` · ${u.sub}` : ''}`, 250), value: fitList(lines, 1000, '\n') };
  });
  return { data: { embeds: [{ title: `Latest update: ${title || 'unknown'}`, url: url || ORIGIN, color: COLORS.amber,
    description: `${date ? `Released ${fmtDate(date)}. ` : ''}Every changed number is on [potdinos.com/patch-history](${ORIGIN}/patch-history), or ask /changes. The latest from the site's Game updates page:`
      + `\n\n[Every update](${ORIGIN}/updates) · [What's coming](${ORIGIN}/upcoming)`,
    fields, footer: { text: NAME } }] } };
}

// ---------- (v30) /upcoming: the What's coming page ----------
function upcomingItems() {
  const out = [];
  for (const g of SITE.upcoming || []) for (const x of g.items || []) out.push(Object.assign({ g: g.g }, x));
  return out;
}
function suggestUpcoming(q) {
  const s = String(q || '').trim().toLowerCase();
  const all = upcomingItems();
  const hit = s ? all.filter(x => x.t.toLowerCase().includes(s) || x.d.toLowerCase().includes(s)).sort((a, b) => b.t.toLowerCase().includes(s) - a.t.toLowerCase().includes(s)) : all;
  return hit.slice(0, 25).map(x => ({ name: `${x.t} (${x.st})`.slice(0, 100), value: x.t.slice(0, 100) }));
}
function upcomingAnswer(q) {
  const s = String(q || '').trim().toLowerCase();
  const tail = `[What's coming](${ORIGIN}/upcoming) · [Game updates](${ORIGIN}/updates)`;
  if (s) {
    const all = upcomingItems();
    const x = all.find(i => i.t.toLowerCase() === s) || all.find(i => i.t.toLowerCase().startsWith(s)) || all.find(i => i.t.toLowerCase().includes(s));
    if (!x) return { private: `I couldn't find ${shown(q)} in What's coming. Start typing and pick one from the list.` };
    return { data: { embeds: [{ title: x.t, url: `${ORIGIN}/upcoming`, color: COLORS.amber,
      description: `**${plain(x.st)}** · ${plain(x.g)}\n\n${updText(x.d)}\n\nSource: ${srcText(x.src)}${x.more ? `\n${link(x.more[1], x.more[0])}` : ''}\n\n${tail}`,
      footer: { text: `${NAME} · plans change: these are Alderon's intentions, not promises` } }] } };
  }
  return { data: { embeds: [{ title: "What's coming", url: `${ORIGIN}/upcoming`, color: COLORS.amber,
    description: `What Alderon Games has announced for Path of Titans and not released yet, with what it last said about each and when. Plans change, so treat these as Alderon's intentions, not promises. Ask /upcoming with an item for the details.\n\n${tail}`,
    fields: (SITE.upcoming || []).map(g => ({ name: clip(g.g, 250), value: fitList(g.items.map(x => `**${plain(x.t)}** · ${plain(x.st)}`), 1000, '\n') })),
    footer: { text: NAME } }] } };
}

// ---------- (v30) /ai and /fish: the AI wildlife & fish guide ----------
function aiAnswer() {
  const s = sectionOf('wildlife', 'AI dinosaurs');
  if (!s) return { private: 'The AI dinosaurs part of the guide is missing right now. See potdinos.com/guides/wildlife.' };
  return { data: { embeds: [{ title: 'AI dinosaurs on the official servers', url: `${ORIGIN}/guides/wildlife`, color: COLORS.amber,
    description: cutText(guideText(s.md), 3200) + `\n\n${link('AI wildlife & fish guide', '/guides/wildlife')} · ${link('Game updates', '/updates')}`,
    footer: { text: NAME } }] } };
}
function fishAnswer(which) {
  const rows = SITE.fish || [], sec = sectionOf('wildlife', 'Fish');
  const s = String(which || '').trim().toLowerCase();
  const general = sec ? sec.md.split('\n').filter(l => /^- /.test(l) && !/^- \*\*/.test(l)) : [];
  if (s) {
    const r = rows.find(x => x[0].toLowerCase() === s) || rows.find(x => x[0].toLowerCase().startsWith(s));
    if (!r) return { private: `I couldn't find a fish called ${shown(which)}. Pick one from the list.` };
    const same = rows.filter(x => x !== r && x[1] === r[1]).map(x => plain(x[0]));
    return { data: { embeds: [{ title: r[0], url: `${ORIGIN}/guides/wildlife`, color: COLORS.amber,
      description: `**${plain(r[0])}** when eaten: ${plain(r[1])}.${same.length ? ` ${L.and(same)} give${same.length === 1 ? 's' : ''} the same buff.` : ''}${general.length ? '\n\n' + general.map(guideText).join('\n') : ''}\n\n${link('Every fish', '/guides/wildlife')}`,
      footer: { text: NAME } }] } };
  }
  return { data: { embeds: [{ title: 'Fish, and what eating them does', url: `${ORIGIN}/guides/wildlife`, color: COLORS.amber,
    description: cutText(sec ? guideText(sec.md) : rows.map(r => `- **${plain(r[0])}**: ${plain(r[1])}`).join('\n'), 3400) + `\n\n${link('AI wildlife & fish guide', '/guides/wildlife')}`,
    footer: { text: NAME } }] } };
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
// (v38) a mod whose version went up without a single number or text changing
const onlyVersion = d => !!d.ver && !d.add && !d.gone && !['st', 'ab', 'tx', 'sub', 'lost', 'start'].some(k => (d[k] || []).length);
function changeLines(d) {
  const out = [];
  if (d.add) out.push(`New on Potservers${d.ver && d.ver[1] != null ? ` (mod version ${d.ver[1]})` : ''}`);
  if (d.gone) out.push('No longer listed');
  if (d.ver && !d.add) out.push(`Mod version ${d.ver[0]} → ${d.ver[1]}`);
  for (const [k, o, n] of d.st || []) out.push(`${statLabel(k)} ${statShow(k, o)} → ${statShow(k, n)}`);
  for (const [a, m, o, n, u] of d.ab || []) out.push(o == null ? `${a}: ${m} ${mShow(n, u)} (new number)` : n == null ? `${a}: ${m} ${mShow(o, u)} (no longer listed)` : `${a}: ${m} ${mShow(o, u)} → ${mShow(n, u)}`);
  for (const [nm, what, o, n] of d.sub || []) out.push(`Subspecies ${nm} ${what === 'cost' ? `cost ${o} → ${n} Marks` : what === 'added' || what === 'removed' ? what : `now reads “${n}”`}`);
  if ((d.start || []).length) out.push(`Now ${d.start.length === 1 ? 'a starter ability' : 'starter abilities'}: ${d.start.join(', ')}`);
  if ((d.lost || []).length) out.push(`No longer in the kit: ${d.lost.join(', ')}`);
  if ((d.tx || []).length) out.push(`Ability text changed: ${d.tx.map(t => t[0]).join(', ')}`);
  return out.map(plain);
}
async function changesAnswer(base, e) {
  const H = await L.history(base);
  if (!Array.isArray(H) || !H.length) return { private: 'No changes are recorded yet.' };
  const fields = [];
  let used = 0, budget = 5000;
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
    if (fields.length + chunks.length > 24 || used + need > budget) {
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
  const x = L.latestUpdate(H);
  // (v33) Discord counts the title, description, field names and values and the footer together, 6,000 at most: a long
  // note (Patch 55687's) leaves less room for the fields. 140 covers the "N more dinosaurs" line and the link.
  budget = Math.min(5000, 5900 - (clip(x.title || 'Latest changes', 250).length + fmtDate(x.date).length + (x.note ? plain(clip(x.note, 900)).length + 3 : 0) + 140 + FOOT.text.length));
  const list = (x.dinos || []).filter(d => !d.mod).concat((x.dinos || []).filter(d => d.mod && !onlyVersion(d))), newer = (x.dinos || []).filter(onlyVersion).length;
  let skipped = 0;
  for (const d of list) if (!add(plain(d.n) + (d.mod ? ` (${plain(d.mod)} mod)` : ''), changeLines(d))) skipped++;
  const desc = `${fmtDate(x.date)}${x.note ? ` · ${plain(clip(x.note, 900))}` : ''}${skipped ? `\n\n${skipped} more dinosaur${skipped === 1 ? '' : 's'} changed: see the full list.` : ''}${newer && !/new version number/.test(x.note || '') ? `\n\n${newer} mod${newer === 1 ? '' : 's'} only got a new version number.` : ''}\n\n${link('Every number, before and after', '/patch-history')}`;
  return { data: { embeds: [{ title: clip(x.title || 'Latest changes', 250), url: `${ORIGIN}/patch-history`, color: COLORS.amber, description: desc, fields, footer: FOOT }] } };
}

// ---------- /records: the Records page, top 10 in a category ----------
async function recordsAnswer(base, key, mods) {
  const cat = REC_CATS.find(r => r[0] === key) || REC_CATS[0];
  const pool = (L.mem.index || []).filter(c => !c.mod).concat(mods ? modPool() : []);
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
    description: `${cat[5] ? cat[5] + '\n\n' : ''}${lines.join('\n') || 'No dinosaur has this number.'}\n\nAdult stats from the current game data, ${mods ? modsWord() : 'official dinosaurs only'}.`,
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
  return { data: { embeds: [{ title: `${c.n} build`, url: `${ORIGIN}/build/${c.h}`, color: tone(c), image: { url: L.picture('/build/' + c.h) },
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
  const fill = L.randomField(target - found.length, found.map(e => e.h), randomPool());
  const F = await Promise.all(found.concat(fill).map(e => L.full(base, e.h)));
  if (F.length < 4) return { private: 'A tournament needs at least 4 dinosaurs.' };
  // (v35) Hits that land and Wounds carry over, like the site's tournament settings
  const o = { skill: L.SKILL_K[opt(data, 'hits')] || 1, wounds: opt(data, 'wounds') === true };
  const B = L.playBracket(F, o);
  const fin = B.rounds[B.rounds.length - 1].ms[0], ru = fin.w === fin.a ? fin.b : fin.a;
  const url = `${ORIGIN}/tournament/${F.map(c => c.h).join('/')}${L.tourQuery(o)}`;
  // with misses: how often the winner won its match's replays; with wounds: the health each one started with
  const won = m => Fight.ofReplays(m.odds[m.w === m.a ? 'a' : 'b'], m.odds.n);
  const from = (m, c) => { const f = m.start[c === m.a ? 0 : 1]; return o.wounds && f < 0.9995 ? ` (from ${L.pct(f)})` : ''; };
  const fields = B.rounds.map(R => ({ name: R.name, value: fitList(R.ms.map(m => {
    const lost = m.w === m.a ? m.b : m.a;
    return `**${plain(m.w.n)}**${from(m, m.w)} beat ${plain(lost.n)}${from(m, lost)} · ${L.pct(m.left)} left, ${L.secs(m.r.end)}${m.odds ? ` · won ${won(m)}` : ''}${m.tie ? (m.odds ? ' · even odds, decided on combat weight' : ' · a draw, decided on health left') : ''}${!m.meet ? ' · shoreline fight' : ''}`;
  }).concat(R.byes && R.byes.length ? [`Byes into the next round: ${R.byes.map(c => plain(c.n)).join(', ')}`] : []), 1000, '\n') }));
  const icon = (await L.icons(800))[B.champ.id];
  const set = [o.skill < 1 ? `${{ 75: '3 of 4', 67: '2 of 3', 50: 'half' }[L.skillCode(o.skill)]} of the attacks land, so every match is replayed ${Fight.REPLAYS} times and goes to whoever wins more` : '', o.wounds ? 'winners keep their wounds into their next fight' : ''].filter(Boolean);
  return { data: { embeds: [{ title: `${B.champ.n} wins the tournament`, url, color: tone(B.champ), image: { url: L.picture(url.slice(ORIGIN.length)) },
    description: [`${F.length}-dinosaur tournament: adult against adult, one on one, all attacks.${set.length ? ` ${set.join('; ').replace(/^./, ch => ch.toUpperCase())}.` : ''}${fill.length ? ` Picked at random: ${L.and(fill.map(c => plain(c.n)))}.` : ''}`,
      `**Champion: ${plain(B.champ.n)}**, with ${B.wins} win${B.wins === 1 ? '' : 's'}. Final: beat ${plain(ru.n)}${fin.odds ? ` in ${won(fin)}, typically` : ''} with ${L.pct(fin.left)} health left in ${L.secs(fin.r.end)}${fin.tie ? (fin.odds ? ' (even odds, decided on combat weight)' : ' (a draw, decided on health left)') : ''}.`,
      `[See the bracket and every fight](${url})`].join('\n\n'),
    fields, thumbnail: icon ? { url: icon } : undefined, footer: set.length ? FIGHT_FOOT_C : FIGHT_FOOT }] } };
}

// ---------- /whichdino: "Which dinosaur should I play?" ----------
function quizPick(A, mods, from) {
  const pool = from || (L.mem.index || []).filter(c => mods || !c.mod);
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
  if (A.group === 'big' || A.group === 'small') out.push(`Takes ${c.gs} group slot${c.gs === 1 ? '' : 's'} of ${GROUP_SLOTS}`);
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
  const mods = modsOn(opt(data, 'mods'));
  const list = quizPick(A, mods, (L.mem.index || []).filter(c => !c.mod).concat(mods ? modPool() : []));
  const RANK = ['Best match', 'Also great', 'Worth a try'];
  return { data: { embeds: [{ title: 'Which dinosaur should I play?', url: `${ORIGIN}/quiz`, color: COLORS.amber,
    description: `${said.join(' · ')}\n\n${list.length ? "Picked from your answers using each dinosaur's adult stats. Any dinosaur can be fun; these just fit how you said you like to play." : 'No dinosaur fits all of those answers. Try "Anywhere" or "I don\'t mind".'}`,
    fields: list.map((x, i) => ({ name: `${RANK[i]}: ${plain(x.c.n)}`, value: quizWhy(x, A, mods).map(t => '• ' + t).join('\n') + `\n${link('Stats and abilities', '/dinosaurs/' + x.c.h)} · ${link('Plan a build', '/build/' + x.c.h)}` })),
    footer: { text: `${NAME} · ${mods ? modsWord() : 'official dinosaurs'}` } }] } };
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
  return { data: { components: [{ type: 1, components: btns }], embeds: [{ title: `${p.n} ${p.one ? 'mod' : 'mod pack'}`, url: `${ORIGIN}/mods/${p.s}`, color: COLORS.amber, image: { url: L.picture('/mods/' + p.s) },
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
    ['Fights', '/fight who wins (stages, groups, one attack, up to 3 opponents; ally and together make two groups; hits that land, aim and ambush for real-fight conditions) · /hit damage per hit and hits to kill · /counters who it beats and loses to · /grab who can clamp, carry or pounce on it · /random a surprise matchup · /tournament a 4 to 16 bracket, with misses and wounds if you like · /vote a poll with the verdict hidden'],
    ['Maps and the world', '/map a map picture with only what you pick · /where a region, landmark or resource · /quest a quest: what to do and where · /travel trip times · /nest where your nest materials are · /ai the AI dinosaurs · /fish what eating each fish does'],
    ['News and guides', '/update the latest patch and news · /upcoming what Alderon has announced · /howto ask a question, get the guide part that answers it · /guide any guide · /search anything on the site'],
    ['More', '/whichdino the "Which dinosaur should I play?" quiz · /guess guess the dinosaur · /trivia a quick question · /scores this server\'s winners · /modpack Mod IDs and server config'],
    ['Saved choices', '/main your main dinosaur, first in the lists · /settings this server\'s speed units, modded dinosaurs and scores · /servermods this server\'s own mods · /alerts update posts in a channel'],
    ['Right-click a message', `Apps → ${LOOKUP}: finds the dinosaurs named in it and answers with stats, the fight or a comparison.`],
    ['Tips', 'Start typing a name and pick it from the list; nicknames like rex, titan, ano and dasp work. Buttons under answers show the result just to you, with a Post in channel button to share it; a /guess game\'s and a /trivia question\'s buttons are for everyone. Nothing the bot says ever pings anyone.'],
  ];
  const add = appId ? `[Add to a server](${ADD_SERVER(appId)}) · [Add to my account](${ADD_ACCOUNT(appId)}) · ` : '';
  return { data: { embeds: [{ title: 'Dinodex: Path of Titans in Discord', url: `${ORIGIN}/discord`, color: COLORS.amber,
    description: `Every answer comes from potdinos.com's current game data and links to the full page.\n\n${add}[Everything it can do](${ORIGIN}/discord)`,
    fields: groups.map(([name, value]) => ({ name, value })), footer: { text: `${NAME} · unofficial fan project` } }] } };
}

// ---------- maps: /where and /travel ----------
// the small print under a map answer
const mapFoot = rough => ({ text: `${NAME} · ${rough ? "from the in-game map and players' reports, good to about 20 m" : 'map data via Potservers'}` });
async function loadedMaps(ids, ms) {
  const got = await Promise.all(ids.map(id => Promise.race([L.mapData(id), new Promise(r => setTimeout(() => r(null), ms))]).catch(() => null)));
  return got.filter(Boolean);
}
function placesOf(d, kinds) {
  const out = d.regions.map(r => ({ d, t: 'r', id: r.id, name: r.name, x: r, what: 'region' }))
    .concat(d.landmarks.map(l => ({ d, t: 'l', id: l.id, name: l.name, x: l, what: 'landmark' })));
  if (kinds) for (const m of d.markers) out.push({ d, t: 'k', id: m.id, name: m.name, x: m, what: `${m.pts.length} spot${m.pts.length === 1 ? '' : 's'}` });
  // (v42) spots with a name of their own: "White Cliffs lake", "Dried Lake Waystone"
  for (const m of d.markers) if (m.names) m.names.forEach((n, i) => { if (n) out.push({ d, t: 's', id: `${m.id}:${i}`, name: n, x: { m, i, p: m.pts[i], w: m.w[i], rough: m.rough, note: [m.notes[i], m.about].filter(Boolean).join(' ') }, what: m.one }); });
  return out;
}
const flat = t => String(t || '').toLowerCase().replace(/[\s'’-]+/g, '');   // (v41) names without spaces and apostrophes
function suggestPlaces(maps, q, kinds) {
  const s = flat(q);
  let all = [];
  for (const d of maps) all = all.concat(placesOf(d, kinds));
  const hit = (s ? all.filter(p => flat(p.name).includes(s)) : all)
    .sort((a, b) => (s ? flat(b.name).startsWith(s) - flat(a.name).startsWith(s) : 0) || (a.t === 's') - (b.t === 's') || a.name.localeCompare(b.name) || L.MAP_IDS.indexOf(a.d.id) - L.MAP_IDS.indexOf(b.d.id));
  return hit.slice(0, 25).map(p => ({ name: `${p.name} (${p.d.name}, ${p.what})`.slice(0, 100), value: `${p.d.id}|${p.t}|${p.id}`.slice(0, 100) }));
}
// a place picked from the list ("gondwa|r|hoodoo-hills") or typed by name
function findPlaces(maps, q, kinds) {
  const v = String(q || '').trim();
  const m = /^([a-z-]+)\|([rlks])\|(.{1,80})$/.exec(v);
  if (m) {
    const d = maps.find(x => x.id === m[1]);
    const p = d && placesOf(d, kinds).find(x => x.t === m[2] && x.id === m[3]);
    return p ? [p] : [];
  }
  const s = flat(v);
  if (!s) return [];
  let all = [];
  for (const d of maps) all = all.concat(placesOf(d, kinds));
  for (const test of [p => flat(p.name) === s, p => flat(p.name).startsWith(s), p => flat(p.name).includes(s)]) {
    const hit = all.filter(test);
    if (hit.length) return hit;
  }
  return [];
}
const mapPath = p => p.t === 's' ? `/maps/${p.d.id}/item/${encodeURIComponent(p.x.m.id)}/${Math.round(p.x.w[0])},${Math.round(p.x.w[1])}`
  : `/maps/${p.d.id}/${p.t === 'r' ? 'region' : p.t === 'l' ? 'landmark' : 'kinds'}/${encodeURIComponent(p.id)}`;
// (v41) rough positions, read off the in-game map, have no height, so there is nothing to teleport to
const aboutLine = w => w ? [`Coordinates: about ${L.worldText(w.slice(0, 2).map(n => Math.round(n / 1000) * 1000 || 0))}`] : [];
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
    const kinds = hits.filter(h => h.t === 'k' && flat(h.name) === flat(p.name));
    const fields = kinds.map(k => {
      const cnt = new Map();
      for (const pt of k.x.pts) { const r = L.regionAt(k.d, pt); if (r) cnt.set(r.name, (cnt.get(r.name) || 0) + 1); }
      const most = [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([n, c]) => `${plain(n)} (${c})`);
      if (k.x.names) { const l = k.x.names.filter(Boolean).map(plain).join('; '); return { name: `${k.d.name}: ${k.x.pts.length} spot${k.x.pts.length === 1 ? '' : 's'}`, value: `${l.length > 700 ? l.slice(0, l.lastIndexOf('; ', 700)) + '…' : l}. [Show them on the map](${ORIGIN}${mapPath(k)})` }; }
      return { name: `${k.d.name}: ${k.x.pts.length} spot${k.x.pts.length === 1 ? '' : 's'}`, value: `${most.length ? `Most in ${most.join(', ')}. ` : ''}[Show them on the map](${ORIGIN}${mapPath(k)})` };
    });
    return { data: { embeds: [{ title: plain(p.name), url: ORIGIN + mapPath(p), color: COLORS.amber,
      description: `${plain(p.x.catName)} on ${L.and(kinds.map(k => L.theMap(k.d.id)))}. The map link turns this layer on, with search and found tracking.`, fields, footer: mapFoot(kinds.every(k => k.x.rough)) }] } };
  }
  const lines = [];
  if (p.t === 'r') {
    lines.push(`A region of ${L.theMap(d.id)}.`, ...(p.x.rough ? aboutLine : coordLines)(p.x.w));
    if (p.x.tp) lines.push(`Name in commands such as /goto and /teleport: \`${p.x.tp}\` (players report that the jump can end in the water or under the ground)`);
    // (v44) lakes, caves, Waystones and Home Caves first, then the resources
    const count = d.markers.map(m => [m, m.pts.filter(pt => L.regionAt(d, pt) === p.x).length]).filter(x => x[1]), isPlace = m => m.rough || /^(waystone|homecave)$/.test(flat(m.name));
    const near = count.filter(([m]) => isPlace(m));
    if (near.length) lines.push(`Here: ${near.map(([m, n]) => (n > 1 ? `${plain(m.name)} ×${n}` : plain(m.one || m.name))).join(' · ')}`);
    const lms = d.landmarks.filter(l => p.x.poly.length > 2 && L.regionAt(d, l.p) === p.x).map(l => plain(l.name));
    if (lms.length) lines.push(`Landmarks here: ${lms.join(', ')}`);
    const res = count.filter(([m]) => !isPlace(m)).sort((a, b) => b[1] - a[1]);
    if (res.length) lines.push(`Resources here: ${res.slice(0, 8).map(([m, c]) => `${plain(m.name)} ×${c}`).join(' · ')}${res.length > 8 ? `, and ${res.length - 8} more kinds on the map page` : ''}`);
  } else if (p.t === 's') {
    const r = L.regionAt(d, p.x.p);
    lines.push(`${plain(p.x.m.one)} on ${L.theMap(d.id)}${r && !p.name.includes(r.name) ? `, in ${plain(r.name)}` : ''}.`, ...(p.x.rough ? aboutLine : coordLines)(p.x.w));
    if (p.x.note) lines.push(plain(p.x.note));
  } else {
    const r = L.regionAt(d, p.x.p);
    lines.push(`A landmark ${r ? `in ${plain(r.name)}, ` : ''}on ${L.theMap(d.id)}.`, ...(p.x.rough ? aboutLine : coordLines)(p.x.w));
    if (p.x.note) lines.push(plain(p.x.note));
  }
  const also = hits.slice(1).filter(h => h.t === p.t && h.d !== d && flat(h.name) === flat(p.name));   // (v41) Gondwa and the Gondwa TLC share many names
  lines.push('', `[Open it on the ${d.name} map](${ORIGIN}${mapPath(p)})`);
  if (also.length) lines.push(`Also on: ${also.map(h => `[${h.d.name}](${ORIGIN}${mapPath(h)})`).join(', ')}`);
  return { data: { embeds: [{ title: `${plain(p.name)} · ${d.name}`, url: ORIGIN + mapPath(p), color: COLORS.amber, description: lines.join('\n'), footer: mapFoot(p.x.rough) }] } };
}
function tripTime(m, plan) {
  if (!plan || !(plan.fast > 0)) return null;
  if (!isFinite(plan.T) || m <= plan.fast * plan.T) return m / plan.fast;
  return plan.T + (m - plan.fast * plan.T) / plan.sus;
}
async function travelAnswer(data) {
  const id = opt(data, 'map');
  if (!L.MAP_IDS.includes(id)) return { private: 'Pick a map: Gondwa, Gondwa TLC, Panjura or Riparia.' };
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
    footer: mapFoot(A.x.rough && B.x.rough) }] } };
}

// ---------- (v44) /map: a picture of a map with just the things someone picks ----------
// api/og.js draws it from the same live positions as the site's maps. What can be on it: every item type, a whole group of them ("All
// Mushrooms"), the landmarks and the region names, up to five things, and the whole map or one region up close.
const SHOW_FIRST = ['albinocritterquest', 'berries', 'lookoutpoint', 'waystone', 'homecave', 'fish', 'carrion', 'waterrestorepoint', 'burrow', 'npcnest', 'questnpc', 'deliverypoint', 'regionnames', 'landmarks'];
const SHOWS = ['show', 'show2', 'show3', 'show4', 'show5'];
const wordsOf = s => String(s || '').toLowerCase().replace(/['’]/g, '').split(/[^a-z0-9]+/).filter(Boolean).map(w => w.replace(/ies$/, 'y').replace(/(.{3})s$/, '$1'));
const spotCount = n => `${n.toLocaleString('en-US')} spot${n === 1 ? '' : 's'}`;
function showList(d) {
  const groups = new Map();
  for (const m of d.markers) groups.set(m.cat, (groups.get(m.cat) || []).concat(m));
  return [{ t: 'regions', n: 'Region names', s: '' }].concat(d.landmarks.length ? [{ t: 'landmarks', n: 'Landmarks', s: String(d.landmarks.length) }] : [],
    d.markers.map(m => ({ t: m.id, n: m.name, s: spotCount(m.pts.length), own: !!m.rough })),
    [...groups.values()].filter(g => g.length > 1).map(g => ({ t: 'all-' + g[0].catName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), n: 'All ' + g[0].catName, s: `${g.length} kinds, ${spotCount(g.reduce((n, m) => n + m.pts.length, 0))}` })));
}
// the best matches first: the same name, one that starts like it, one with all of the words, one with some of them ("lookout tree": Lookout Point)
function showHits(d, q, taken) {
  const s = flat(q), w = wordsOf(q), first = x => { const i = SHOW_FIRST.indexOf(flat(x.n)); return i < 0 ? 99 : i; };
  const score = x => {
    const n = flat(x.n), v = wordsOf(x.n);
    if (!s) return 0;
    if (x.t === String(q).trim() || n === s) return 0;
    if (n.startsWith(s)) return 1;
    if (w.length && w.every(a => v.some(b => b.startsWith(a)))) return 2;
    if (n.includes(s)) return 3;
    const i = w.findIndex(a => a.length > 2 && v.some(b => b.startsWith(a)));
    return i < 0 ? 99 : 4 + i / 10;
  };
  return showList(d).filter(x => !(taken || []).includes(x.t)).map(x => [score(x), x]).filter(a => a[0] < 99)
    .sort((a, b) => a[0] - b[0] || first(a[1]) - first(b[1]) || !!b[1].own - !!a[1].own /* "lake": the lakes before Lake Sponge */ || a[1].n.startsWith('All ') - b[1].n.startsWith('All ') || a[1].n.localeCompare(b[1].n)).map(a => a[1]);
}
// while a map is still loading: things that the maps have, by name
const SHOW_WAIT = ['Albino Critter Quest', 'Berries', 'Lookout Point', 'Waystone', 'Homecave', 'Fish', 'Landmarks', 'Region names'];
const suggestShow = (d, q, taken) => !d ? SHOW_WAIT.filter(x => (flat(x).startsWith(flat(q)) || wordsOf(x).some(w => w.startsWith(flat(q)))) && !(taken || []).includes(x)).map(x => ({ name: x, value: x })) : showHits(d, q, taken).slice(0, 25).map(x => ({ name: clip(x.s ? `${x.n} (${x.s})` : x.n, 100), value: x.t.slice(0, 100) }));
function regionHits(d, q) {
  const s = flat(q);
  return d.regions.filter(r => !s || flat(r.id) === s || flat(r.name).includes(s)).sort((a, b) => (s ? flat(b.name).startsWith(s) - flat(a.name).startsWith(s) : 0) || a.name.localeCompare(b.name));
}
// has the picture drawn before the answer goes out, so that Discord finds it ready; false when it can't be drawn now
async function drawNow(url) {
  try {
    const r = await fetch(process.env.PREVIEW_BASE ? url.replace(ORIGIN, L.selfBase()) : url, { redirect: 'manual', signal: AbortSignal.timeout(9000), headers: { 'User-Agent': 'potdinos.com (+https://potdinos.com)' } });
    const good = r.status === 200 && /^image\//.test(r.headers.get('content-type') || '');
    await r.arrayBuffer();
    return good;
  } catch (e) { return false; }
}
async function mapAnswer(data) {
  const id = opt(data, 'map');
  if (!L.MAP_IDS.includes(id)) return { private: 'Pick a map: Gondwa, Gondwa TLC, Panjura or Riparia.' };
  const d = (await loadedMaps([id], 8000))[0];
  if (!d) return { private: "Potservers' map data isn't answering right now. Try again in a minute." };
  const ids = [];
  for (const k of SHOWS) {
    const q = String(opt(data, k) == null ? '' : opt(data, k)).trim();
    if (!q) continue;
    // "berries, fish" typed into one field counts as two things
    const known = showHits(d, q)[0], parts = /[,+]/.test(q) && !(known && (known.t === q || flat(known.n) === flat(q))) ? q.split(/[,+]/).map(x => x.trim()).filter(Boolean) : [q];
    for (const p of parts) {
      const hit = showHits(d, p)[0];
      if (!hit) return { private: `I couldn't find ${shown(p)} on ${L.theMap(id)}. Start typing and pick it from the list.` };
      if (!ids.includes(hit.t)) ids.push(hit.t);
    }
  }
  const rq = String(opt(data, 'region') || '').trim(), region = rq ? L.mapRegion(d, rq) || regionHits(d, rq)[0] : null;
  if (rq && !region) return { private: `I couldn't find a region called ${shown(rq)} on ${L.theMap(id)}. Start typing and pick it from the list.` };
  const things = ids.filter(t => t !== 'regions');
  if (things.length > L.MAP_LAYERS) return { private: `A map picture can show up to ${L.MAP_LAYERS} things at once. Leave some out.` };
  const W = L.mapLayers(d, ids), n = l => L.spotsWithin(d, region, l.pts).length, marks = W.marks ? L.spotsWithin(d, region, d.landmarks.map(l => l.p)).length : 0;
  const names = W.list.map(l => (l.kinds > 1 ? 'All ' : '') + l.name).concat(W.marks ? ['Landmarks'] : []), inIt = region ? ` in ${plain(region.name)}` : '';
  if (names.length && !W.list.some(n) && !marks) return { private: `${L.and(names.map(plain))}: nothing${inIt} on ${L.theMap(id)}.${region ? ' Leave the region out to see the whole map.' : ''}` };
  const path = `/maps/${id}` + (things.length ? `/kinds/${ids.map(encodeURIComponent).join(',')}${region ? '/' + encodeURIComponent(region.id) : ''}` : region ? `/region/${encodeURIComponent(region.id)}` : '');
  const what = !names.length ? (region ? '' : `${d.regions.length} regions.`) : W.list.length === 1 && !W.marks ? `${spotCount(n(W.list[0]))}${W.list[0].kinds > 1 ? ` of ${W.list[0].kinds} kinds` : ''}${inIt}.`
    : W.list.map(l => `${plain(l.name)}: ${n(l).toLocaleString('en-US')}`).concat(W.marks ? [`Landmarks: ${marks}`] : []).join(' · ') + (region ? `\nOnly the ones${inIt} are counted.` : '');
  const rough = W.list.filter(l => l.rough).map(l => plain(l.name)), image = L.mapPicture(path, d.at);
  if (!(await drawNow(image))) return { private: `The picture couldn't be drawn just now. Try again in a minute, or [open the map](${ORIGIN}${path}).` };
  return { data: { embeds: [{ title: clip(`${d.name}${region ? `, ${region.name}` : ''}${names.length ? `: ${L.and(names)}` : ''}`, 250), url: ORIGIN + path, color: COLORS.amber,
    description: [what, W.list.length === 1 && W.list[0].kinds === 1 && !W.marks ? L.kindAbout(W.list[0].name) : '', rough.length ? `${L.and(rough)}: read off the in-game map, good to about 20 m.` : '', `[Open it on potdinos.com](${ORIGIN}${path}) for coordinates, search and found tracking. ${W.list.length && W.list.every(l => l.rough) && !W.marks ? 'Map picture' : 'Map and positions'} via [Potservers](https://potservers.net).`].filter(Boolean).join('\n'),
    image: { url: image }, footer: { text: NAME } }] } };
}

// ---------- (v30) /nest: a dinosaur's nest materials and where the most of each are ----------
async function nestAnswer(base, e, mapId) {
  if (!L.MAP_IDS.includes(mapId)) return { private: 'Pick a map: Gondwa, Gondwa TLC, Panjura or Riparia.' };
  const c = await L.full(base, e.h);
  const mats = (c.nest || []).filter(Boolean);
  const icon = (await L.icons(800))[c.id];
  if (!mats.length) return { data: { embeds: [{ title: `${c.n}: nest`, url: `${ORIGIN}/dinosaurs/${c.h}`, color: tone(c), description: `No nest materials are listed for ${plain(c.n)}.`, thumbnail: icon ? { url: icon } : undefined, footer: FOOT }] } };
  const maps = await loadedMaps([mapId], 8000);
  if (!maps.length) return { private: "Potservers' map data isn't answering right now. Try again in a minute." };
  const d = maps[0];
  const marker = id => d.markers.find(x => x.id === id);
  const nameOf = id => { const m = marker(id); return m ? m.name : id.charAt(0).toUpperCase() + id.slice(1); };
  const fields = mats.map(id => {
    const m = marker(id);
    if (!m || !m.pts.length) return { name: plain(nameOf(id)), value: `None on ${L.theMap(d.id)}.` };
    const cnt = new Map();
    for (const pt of m.pts) { const r = L.regionAt(d, pt); if (r) cnt.set(r, (cnt.get(r) || 0) + 1); }
    const top = [...cnt.entries()].sort((a, b) => b[1] - a[1] || a[0].name.localeCompare(b[0].name)).slice(0, 3);
    const lines = [top.length ? `Most in ${top.map(([r, k]) => `${plain(r.name)} (${k})`).join(', ')}` : 'Spread across the map'];
    if (top[0] && top[0][0].w) lines.push(`${plain(top[0][0].name)}: \`${L.teleportText(top[0][0].w)}\``);
    return { name: clip(`${plain(m.name)}: ${m.pts.length} spot${m.pts.length === 1 ? '' : 's'}`, 250), value: lines.join('\n') };
  });
  const kinds = `/maps/${d.id}/kinds/${mats.map(encodeURIComponent).join(',')}`;
  return { data: { embeds: [{ title: `${c.n}'s nest on ${L.theMap(d.id)}`, url: ORIGIN + kinds, color: tone(c),
    description: `${plain(c.n)}'s nest needs ${L.and(mats.map(id => plain(nameOf(id).toLowerCase())))}. The regions with the most of each on ${L.theMap(d.id)}, and the center of the best one for /teleport on servers that allow it.\n\n[Show them all on the ${d.name} map](${ORIGIN}${kinds})`,
    fields, thumbnail: icon ? { url: icon } : undefined, footer: { text: `${NAME} · map data via Potservers` } }] } };
}

// ---------- (v30) /search: one box for everything, like the site's search ----------
const PAGES = [['Records', '/records', 'records'], ['Ability finder', '/abilities', 'abilities'], ['Fight matchup', '/matchup', 'matchup'],
  ['Matchup chart', '/matchups', 'matchups'], ['Who can grab whom', '/grab', 'grab'], ['Stat rankings', '/rankings', 'rankings'],
  ['Tournament', '/tournament', 'tournament'], ['Build planner', '/build', 'build'], ['Patch history', '/patch-history', 'patch-history'],
  ['Game updates', '/updates', 'updates'], ["What's coming", '/upcoming', 'upcoming'], ['Mod packs', '/mods', 'mods'],
  ['Server mod list', '/server-mods', 'server-mods'], ['Quiz: which dinosaur should I play?', '/quiz', 'quiz'], ['Tools', '/tools', 'tools'],
  ['Discord bot', '/discord', 'discord'], ['Guides', '/guides', 'guides'], ['Credits and legal', '/credits', 'credits'], ['Contact', '/contact', 'contact'],
  ['Gondwa map', '/maps/gondwa', 'm:gondwa'], ['Gondwa TLC map', '/maps/gondwa-tlc', 'm:gondwa-tlc'], ['Panjura map', '/maps/panjura', 'm:panjura'], ['Riparia map', '/maps/riparia', 'm:riparia']];
// (v32) the game's plural markup that Potservers keeps in a few texts: "2 2|plural(one=stack,other=stacks)" reads "2 stacks"
function plainPlural(t) {
  const pick = (n, one, other) => Number(n) === 1 ? one : other;
  return String(t || '').replace(/(-?\d+(?:\.\d+)?)\s+\1\|plural\(one=([^,()]*),other=([^()]*)\)/g, (m, n, one, other) => `${n} ${pick(n, one, other)}`)
    .replace(/(-?\d+(?:\.\d+)?)\|plural\(one=([^,()]*),other=([^()]*)\)/g, (m, n, one, other) => pick(n, one, other));
}
const pageDesc = k => (k.startsWith('m:') ? ((SITE.maps || {})[k.slice(2)] || {}).desc : (SITE.pages || {})[k]) || '';
function pageAnswer(path) {
  const p = PAGES.find(x => x[1] === path);
  if (!p) return { private: "That page isn't on the list. Start typing and pick one." };
  return { data: { embeds: [{ title: p[0], url: ORIGIN + p[1], color: COLORS.amber, description: `${plain(pageDesc(p[2]))}\n\n[Open it on potdinos.com](${ORIGIN}${p[1]})`, footer: { text: NAME } }] } };
}
// the maps already loaded on this copy of the bot (suggestions must be quick); the others start loading for next time
function mapsAtHand() {
  const out = [];
  for (const id of L.MAP_IDS) { const m = L.mem.maps.get(id); if (m && m.d) out.push(m.d); else L.mapData(id).catch(() => {}); }
  return out;
}
function suggestAll(q) {
  const s = String(q || '').trim().toLowerCase();
  const out = [];
  const push = (name, value) => { if (out.length < 25 && !out.some(o => o.value === value)) out.push({ name: name.slice(0, 100), value: value.slice(0, 100) }); };
  for (const c of suggest(q).slice(0, s ? 8 : 5)) push(`Dinosaur: ${c.name}`, 'd|' + c.value);
  if (!s) { for (const p of PAGES.slice(0, 8)) push(`Page: ${p[0]}`, 't|' + p[1]); return out; }
  for (const p of suggestPack(q).slice(0, 4)) push(`Mod pack: ${p.name}`, 'p|' + p.value);
  for (const a of suggestAbility(q).slice(0, 4)) push(`Ability: ${a.name}`, 'a|' + a.value);
  for (const g of suggestGuide(q).slice(0, 3)) push(`Guide: ${g.name}`, 'g|' + g.value);
  for (const p of PAGES.filter(p => p[0].toLowerCase().includes(s)).slice(0, 3)) push(`Page: ${p[0]}`, 't|' + p[1]);
  for (const p of suggestPlaces(mapsAtHand(), q, true)) push(`Place: ${p.name}`, 'm|' + p.value);
  return out;
}
async function searchAnswer(base, q) {
  const v = String(q || '').trim();
  const m = /^([dapgtm])\|(.{1,98})$/.exec(v);
  const sorry = { private: `I couldn't find ${shown(q)}. Start typing and pick something from the list.` };
  if (m) {
    const [, t, x] = m;
    if (t === 'd') { const e = L.byH(x) || find(x); return e ? dinoAnswer(base, e) : notFound(x); }
    if (t === 'a') { const emb = await abilityEmbed(base, x); return emb ? { data: { embeds: [emb] } } : sorry; }
    if (t === 'p') { const p = findPack(x); return p ? modpackAnswer(base, p) : sorry; }
    if (t === 'g') { const g = findGuide(x); return g ? guideAnswer(g) : sorry; }
    if (t === 't') return pageAnswer(x);
    return whereAnswer({ options: [{ name: 'place', value: x }] });
  }
  if (!v) return sorry;
  // typed, not picked: an exact name first (dinosaur, mod pack, ability, guide, page), then the closest match
  const s = v.toLowerCase(), idx = L.mem.index || [];
  const nick = NICK[s.replace(/\s+/g, '')];
  const exact = (nick && L.byH(nick)) || idx.find(e => !e.mod && e.n.toLowerCase() === s) || idx.find(e => e.n.toLowerCase() === s || e.h === s);
  if (exact) return dinoAnswer(base, exact);
  const pk = L.modPacks().find(p => p.n.toLowerCase() === s);
  if (pk) return modpackAnswer(base, pk);
  if (abilityNames().has(s)) { const emb = await abilityEmbed(base, v); if (emb) return { data: { embeds: [emb] } }; }
  const gd = GUIDES.find(g => g.t.toLowerCase() === s);
  if (gd) return guideAnswer(gd);
  const pg = PAGES.find(p => p[0].toLowerCase() === s);
  if (pg) return pageAnswer(pg[1]);
  const e = find(v);
  if (e) return dinoAnswer(base, e);
  const p2 = findPack(v);
  if (p2) return modpackAnswer(base, p2);
  const g2 = findGuide(v);
  if (g2) return guideAnswer(g2);
  const emb = await abilityEmbed(base, v);
  if (emb) return { data: { embeds: [emb] } };
  const pl = findPlaces(await loadedMaps(L.MAP_IDS, 1500), v, true);
  if (pl.length) return whereAnswer({ options: [{ name: 'place', value: v }] });
  return sorry;
}

// ---------- (v30) /howto: the part of a guide that answers a question ----------
const STOP = new Set(('a an and are as at be been by can could do does doing did for from get gets got have has how i if in into is it its me my of on or '
  + 'should so than that the their them then there these they this to up use using want what when where which who why will with would you your').split(' '));
const qWords = q => String(q || '').toLowerCase().replace(/[^a-z0-9\s'-]/g, ' ').split(/\s+/).map(w => w.replace(/'s$/, '').replace(/^'+|'+$/g, '')).filter(w => w.length > 1 && !STOP.has(w));
const stemOf = w => (w.length > 4 ? w.replace(/(ing|es|s)$/, '') : w);
// what a question word usually means in the guides' headings ("how do I get Marks" is about Earning Marks); these only
// break ties: they add a little when a heading has them and never make a part match on their own
const ALSO = { get: ['earn'], gets: ['earn'], got: ['earn'], farm: ['earn'], gain: ['earn'], obtain: ['earn'], make: ['earn'],
  buy: ['spend', 'unlock'], purchase: ['spend', 'unlock'], heal: ['recover', 'rest'], recover: ['rest'] };
// (v47) words that point to one guide: what a word means, and what a device needs
const TOWARD = { mean: 'words', means: 'words', meaning: 'words', slang: 'words', nickname: 'words', nicknames: 'words', ram: 'get-the-game', memory: 'get-the-game', specs: 'get-the-game', requirements: 'get-the-game', steam: 'get-the-game', price: 'get-the-game',
  penalty: 'growth', die: 'growth', dying: 'growth', king: 'game-modes' };
const timesIn = (t, w) => (w.length > 3 ? t.split(w).length - 1 : (t.match(new RegExp('(?:^|[^a-z0-9])' + w.replace(/[^a-z0-9]/g, '.'), 'g')) || []).length);   // a short word only at the start of one
function rankSections(q) {
  const raw = String(q || '').toLowerCase().replace(/[^a-z0-9\s'-]/g, ' ').split(/\s+/);
  const ws = qWords(q).map(stemOf);
  const soft = [...new Set(raw.flatMap(w => ALSO[w] || []))].filter(w => !ws.includes(w));
  if (!ws.length) return [];
  const toward = new Set(raw.map(w => TOWARD[w]).filter(Boolean));
  if (raw.some(w => /^(?:when|released?|added)$/.test(w)) && raw.some(w => { const e = w.length > 5 && L.byH(w); return e && !e.mod; })) toward.add('release-dates');   // "when did tylosaurus come out"
  return SECTIONS.map((x, i) => {
    const h = x.h.toLowerCase(), gt = x.gt.toLowerCase(), t = x.md.toLowerCase();
    let score = 0, hit = 0;
    for (const w of ws) {
      const n = timesIn(t, w), nh = timesIn(h, w), ng = timesIn(gt, w);
      if (nh) score += 6;
      if (ng) score += 3;
      score += Math.min(n, 4);
      if (n || nh || ng) hit++;
    }
    if (hit && toward.has(x.g)) score += 9;
    if (hit) for (const w of soft) { if (h.includes(w)) score += 3; else if (gt.includes(w)) score += 1; }
    return { x, i, hit, s: score + hit * 4 };
  }).filter(r => r.hit > 0).sort((a, b) => b.s - a.s || a.i - b.i);
}
const sectionName = x => (x.h === x.gt ? x.gt : `${x.gt}: ${x.h}`);
function suggestHowto(q) {
  const s = String(q || '').trim();
  const list = s ? rankSections(s).slice(0, 25) : SECTIONS.slice(0, 25).map((x, i) => ({ x, i }));
  return list.map(r => ({ name: sectionName(r.x).slice(0, 100), value: 's|' + r.i }));
}
function howtoAnswer(q) {
  const v = String(q || '').trim();
  const m = /^s\|(\d{1,4})$/.exec(v);
  let pick = m ? SECTIONS[+m[1]] : null, others = [];
  if (!pick) {
    const r = rankSections(v);
    if (!r.length) return { private: `No guide part answers ${shown(q)}. Try other words, or start typing and pick one from the list.` };
    pick = r[0].x; others = r.slice(1, 3).map(y => y.x);
  }
  // (v47) "when did tylosaurus come out": that dinosaur's dates, not the whole list
  const said = m || pick.g !== 'release-dates' ? [] : [...new Set(v.toLowerCase().split(/[^a-z]+/))].map(w => L.byH(w)).filter(e => e && !e.mod);
  const dates = said.map(e => `**${link(e.n, '/dinosaurs/' + e.h)}**: ${datesLine(e) || 'came in a demo in 2019 or 2020, and has had no TLC yet'}`).join('\n');
  return { data: { embeds: [{ title: clip(pick.h === pick.gt ? pick.gt : pick.h, 250), url: `${ORIGIN}/guides/${pick.g}`, color: COLORS.amber,
    description: (dates || cutText(guideText(pick.md), 3300)) + `\n\n${link('Read the whole guide', '/guides/' + pick.g)}${others.length ? ' · Also: ' + others.map(o => link(sectionName(o), '/guides/' + o.g)).join(' · ') : ''}`,
    footer: { text: `From the ${pick.gt} guide on potdinos.com` } }] } };
}

// ---------- (v30) /hit: the damage calculator in the Stats guide ----------
const NO_HEAD_RX = /no extra damage from head attacks/i;
function headProof(c) {
  let hit = null;
  const walk = list => { for (const ab of list || []) { if (!hit && ab[4] && NO_HEAD_RX.test(ab[5] || '')) hit = ab[1]; walk(ab[7]); } };
  walk(c && c.ab);
  return hit;
}
async function hitAnswer(base, eA, eD, o) {
  const [A, D] = await Promise.all([L.full(base, eA.h), L.full(base, eD.h)]);
  // (v38) the same attacks as /fight, each with its normal and its armor-piercing part
  const opts = Fight.attacksOf(A);
  if (!opts.length) return { private: `${plain(A.n)} has no attack with a damage number.` };
  const q = String(o.attack == null ? '' : o.attack).trim();
  const a = q ? attackOf(A, q) : opts.find(x => !x.variant) || opts[0];
  if (!a) return { private: `${shown(q)} isn't one of ${plain(A.n)}'s attacks. Start typing and pick one from the list.` };
  const sa = o.sa >= 1 && o.sa <= 5 ? o.sa : 5, sd = o.sd >= 1 && o.sd <= 5 ? o.sd : 5;
  const [cvA, cvD] = await Promise.all([sa < 5 ? L.curves(A.id || A.h.replace(/-/g, '_')) : null, sd < 5 ? L.curves(D.id || D.h.replace(/-/g, '_')) : null]);
  const scA = sa < 5 ? Fight.stageScaler(cvA, sa) : null, scD = sd < 5 ? Fight.stageScaler(cvD, sd) : null;
  const notes = [];
  if ((sa < 5 && !scA) || (sd < 5 && !scD)) notes.push("Potservers' growth numbers didn't load, so adult numbers are used.");
  const stA = scA ? sa : 5, stD = scD ? sd : 5;
  const uA = Fight.unit(A, { scaler: scA, stage: stA, mode: a.id }), uD = Fight.unit(D, { scaler: scD, stage: stD });
  const x = uA.atk[0] || a, cwA = uA.cw, cwD = uD.cw, hp = uD.hp;
  const Z = HIT_ZONES.find(z => z[0] === o.where) || HIT_ZONES[0], P = HIT_POSES.find(z => z[0] === o.pose) || HIT_POSES[0];
  let zone = Z[2];
  const shield = zone === 1.2 ? headProof(D) : null;
  if (shield) { zone = 1; notes.push(`${plain(D.n)}'s ${plain(shield)} means no extra damage from head hits.`); }
  const arm = uD.armor || 1;
  // (v38) armor-piercing damage skips the target's armor and combat weight
  const dmg = (x.dmg * (cwA / cwD) / arm + x.pierce) * zone * P[2];
  const hits = dmg > 0 && hp ? Math.ceil(hp / dmg - 1e-9) : null;
  const who = (c, st) => `${st < 5 ? L.STAGES[st - 1] : 'Adult'} ${plain(c.n)}`;
  const part = `${fmtNum(x.dmg)} × (${fmtNum(cwA)} ÷ ${fmtNum(cwD)})${arm !== 1 ? ` ÷ ${fmtNum(arm)} armor` : ''}`, more = `${zone !== 1 ? ` × ${zone}` : ''}${P[2] !== 1 ? ` × ${P[2]}` : ''}`;
  const sum = !x.pierce ? part : !x.dmg ? `${fmtNum(x.pierce)} armor-piercing` : more ? `(${part} + ${fmtNum(x.pierce)} armor-piercing)` : `${part} + ${fmtNum(x.pierce)} armor-piercing`;
  const formula = `${sum}${more} = **${fmtNum(dmg)}**`;
  const lines = [`${who(A, stA)}'s **${plain(a.name)}** on ${/^[AEIOU]/.test(who(D, stD)) ? 'an' : 'a'} ${who(D, stD).replace(/^Adult/, 'adult').replace(/^(Hatchling|Juvenile|Adolescent|Sub-Adult)/, x => x.toLowerCase())}${Z[0] !== 'body' ? `, ${Z[0]} hit` : ''}${P[0] !== 'standing' ? `, ${P[0]}` : ''}:`,
    `**${fmtNum(dmg)} damage per hit**${hp ? ` · ${fmtNum(dmg / hp * 100)}% of its ${fmtNum(hp)} health` : ''}${hits ? ` · **${hits.toLocaleString('en-US')} hit${hits === 1 ? '' : 's'}** to bring it down` : ''}`,
    formula];
  if (x.pierce) lines.push('Armor-piercing damage is the same against every target: it skips armor and combat weight.');
  const g = [stA, stD];
  const mu = `/matchup/${A.h}/${D.h}${g.some(x => x !== 5) ? '?g=' + g.join(',') : ''}`;
  const icon = (await L.icons(800))[A.id];
  return { data: { embeds: [{ title: clip(`${A.n}: ${a.name} on ${D.n}`, 250), url: `${ORIGIN}/guides/stats`, color: tone(A),
    description: lines.concat(notes).join('\n') + `\n\nBase damage × your combat weight ÷ the target's, × where it lands × what the target is doing, ÷ the target's armor (the community wiki's formula). Bleed, buffs and abilities aren't counted.\n\n[Damage calculator](${ORIGIN}/guides/stats) · [Who wins a fight](${ORIGIN}${mu})`,
    thumbnail: icon ? { url: icon } : undefined, footer: { text: `${NAME} · one hit on paper` } }] } };
}
function suggestCalcAttacks(c, q) {
  const s = String(q || '').trim().toLowerCase();
  const opts = Fight.attacksOf(c);
  return (s ? opts.filter(x => x.name.toLowerCase().includes(s)) : opts).slice(0, 25).map(x => ({ name: `${x.name}: ${hitText(x)}`.slice(0, 100), value: x.id.slice(0, 100) }));
}
function suggestFightAttacks(c, q) {
  const s = String(q || '').trim().toLowerCase();
  const opts = Fight.attacksOf(c);
  return (s ? opts.filter(x => x.name.toLowerCase().includes(s)) : opts).slice(0, 25).map(x => ({ name: `Only ${attackLabel(x)}`.slice(0, 100), value: x.id.slice(0, 100) }));
}

// ---------- (v30) /vote: a Discord poll with the Dinodex verdict hidden in a spoiler ----------
async function voteAnswer(base, ea, eb, hours) {
  if (ea === eb) return { private: 'Pick two different dinosaurs.' };
  const [A, B] = await Promise.all([L.full(base, ea.h), L.full(base, eb.h)]);
  const [uA, uB] = await Promise.all([L.fighter(A, {}), L.fighter(B, {})]);
  const R = Fight.sim(uA, 1, uB, 1);
  const h = [1, 4, 24, 72].includes(hours) ? hours : 24;
  return { data: {
    content: `**Who wins: ${plain(A.n)} or ${plain(B.n)}?** Adult against adult, one on one. Vote below.\nThe Dinodex verdict is hidden here, tap to see it: ||${plain(L.verdict(R, uA, uB))}.||\nFull breakdown: <${ORIGIN}/matchup/${A.h}/${B.h}>`,
    poll: { question: { text: clip(`Who wins: ${A.n} or ${B.n}?`, 300) }, answers: [A, B].map(c => ({ poll_media: { text: clip(c.n, 55) } })), duration: h, allow_multiselect: false, layout_type: 1 },
  } };
}

// ---------- (v30) saved choices: /main, /settings, /servermods ----------
const userIdOf = it => String((it && it.member && it.member.user && it.member.user.id) || (it && it.user && it.user.id) || '');
// Manage Server or Administrator, from the permissions Discord sends with the command
function canManage(it) {
  try { const p = BigInt((it && it.member && it.member.permissions) || '0'); return (p & 0x20n) !== 0n || (p & 0x8n) !== 0n; } catch (e) { return false; }
}
const SAVE_OFF = "Saving isn't switched on for Dinodex yet, so it can't remember this.";
const SAVE_FAIL = "Dinodex couldn't reach its database just now. Try again in a minute.";
const subOf = data => { const o = ((data && data.options) || [])[0]; return o && o.type === 1 ? o : null; };
async function mainAnswer(it) {
  const sc = subOf(it.data), uid = userIdOf(it);
  if (!sc) return { private: 'Use /main set, /main show or /main clear.' };
  if (!STORE.on()) return { private: SAVE_OFF };
  if (sc.name === 'show') {
    const m = mainOf();
    return { private: m ? `Your main dinosaur: **${plain(m.e.n)}**${m.stage < 5 ? ` (${L.STAGES[m.stage - 1]})` : ''}. Pick "Your main" at the top of the list in /fight, /hit and more; /counters with no name shows yours.` : "You haven't saved a main dinosaur. Save one with /main set." };
  }
  if (sc.name === 'clear') return { private: (await STORE.put('user', uid, null)) ? 'Done: your main dinosaur is forgotten.' : SAVE_FAIL };
  const q = opt(sc, 'dino'), e = find(q);
  if (!e) return notFound(q);
  const stage = num(opt(sc, 'stage'), 1, 5, 5);
  return { private: (await STORE.put('user', uid, { main: e.h, stage })) ? `Saved: your main dinosaur is **${plain(e.n)}**${stage < 5 ? ` (${L.STAGES[stage - 1]})` : ''}. It's at the top of the list as "Your main" in /fight, /hit and more, and /counters with no name shows yours.` : SAVE_FAIL };
}
const UNIT_NAME = { game: 'game units (cm/s), like the site', kmh: 'km/h', mph: 'mph' };
// what the server's choices do, as randomPool, modPool and modsOn use them
function settingsText(c) {
  const n = Array.isArray(c.list) ? c.list.length : 0, on = !!c.mods;
  const rand = n ? `official dinosaurs and this server's ${n} modded dinosaur${n === 1 ? '' : 's'}` : on ? 'official and modded dinosaurs' : 'official dinosaurs only';
  return `Speeds: ${UNIT_NAME[c.units] || UNIT_NAME.game}. Modded dinosaurs in /records, /whichdino and /guess: ${on ? 'on' : 'off'} unless someone picks otherwise${n && on ? " (this server's mods)" : ''}. /random and /tournament: ${rand}. Server mods: ${n ? `${n} saved (/servermods show)` : 'none saved'}. Scores for /trivia and /guess: ${c.scores ? 'on (see /scores)' : 'off'}.`;
}
// a server's saved choices, keeping only what differs from the defaults; nothing left means nothing is kept
function tidyGuild(o) {
  const x = Object.assign({}, o);
  if (!UNIT_NAME[x.units] || x.units === 'game') delete x.units;
  if (!x.mods) delete x.mods;
  if (!x.scores) delete x.scores;
  if (!Array.isArray(x.list) || !x.list.length) delete x.list;
  return Object.keys(x).length ? x : null;
}
async function settingsAnswer(it) {
  if (!it.guild_id) return { private: 'Server settings only work in a server.' };
  if (!STORE.on()) return { private: SAVE_OFF };
  const data = it.data || {}, units = opt(data, 'units'), mods = opt(data, 'mods'), reset = opt(data, 'reset') === true, scores = opt(data, 'scores');
  const cur = (await STORE.get('guild', it.guild_id)) || {};
  if (units == null && mods == null && scores == null && !reset) return { private: `This server's Dinodex settings. ${settingsText(cur)}` };
  if (!canManage(it)) return { private: 'Changing these needs the Manage Server permission.' };
  if (reset) { await clearScores(it.guild_id); return { private: (await STORE.put('guild', it.guild_id, null)) ? `Done: everything saved for this server is forgotten, scores too. ${settingsText({})}` : SAVE_FAIL }; }
  const next = Object.assign({}, cur);
  if (UNIT_NAME[units]) next.units = units;
  if (mods != null) next.mods = !!mods;
  // (v34) turning scores off forgets them
  if (scores != null) { next.scores = !!scores; if (!scores) await clearScores(it.guild_id); }
  const keep = tidyGuild(next);
  return { private: (await STORE.put('guild', it.guild_id, keep)) ? `Saved for this server. ${settingsText(keep || {})}` : SAVE_FAIL };
}
function serverModsEmbed(list) {
  const packs = new Map();
  for (const e of list) { const k = L.modKey(e); packs.set(k, (packs.get(k) || 0) + 1); }
  const d = `/server-mods?d=${list.map(e => e.h).join(',')}`;
  return { title: "This server's mods", url: d.length < 1800 ? ORIGIN + d : `${ORIGIN}/server-mods`, color: COLORS.amber,
    description: `${list.length} modded dinosaur${list.length === 1 ? '' : 's'} from ${packs.size} mod${packs.size === 1 ? '' : 's'}: ${[...packs.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${plain(k)} (${n})`).join(', ')}. /random, /tournament, name suggestions, and /records, /whichdino and /guess with mods use these here.`,
    fields: [{ name: 'Dinosaurs', value: fitList(list.map(e => link(e.n, '/dinosaurs/' + e.h))) }], footer: FOOT };
}
async function servermodsAnswer(it) {
  const sc = subOf(it.data);
  if (!it.guild_id) return { private: "A server's mods only work in a server." };
  if (!STORE.on()) return { private: SAVE_OFF };
  if (!sc || sc.name === 'show') {
    const list = serverMods();
    return list && list.length ? { data: { embeds: [serverModsEmbed(list)] } } : { private: "This server hasn't saved its mods. Someone with Manage Server can add them with /servermods set." };
  }
  if (!canManage(it)) return { private: 'Changing this needs the Manage Server permission.' };
  if (sc.name === 'clear') {
    const cur = Object.assign({}, (await STORE.get('guild', it.guild_id)) || {});
    delete cur.list;
    return { private: (await STORE.put('guild', it.guild_id, tidyGuild(cur))) ? "Done: this server's mods are forgotten. Random picks use official dinosaurs again." : SAVE_FAIL };
  }
  return { modal: { custom_id: 'dx:sv', title: "This server's mods", components: [{ type: 18, label: 'Server mod list link or EnabledMods lines',
    description: 'From potdinos.com/server-mods (Copy link), or your GameUserSettings.ini mod lines',
    component: { type: 4, custom_id: 'list', style: 2, required: true, max_length: 4000, placeholder: 'https://potdinos.com/server-mods?d=… or EnabledMods="UGC_M_…_SK"' } }] } };
}
// what was pasted: a potdinos.com server mod list link (d=<dinosaurs>, add=<pack>), pack pages, or the Mod IDs from
// GameUserSettings.ini lines
async function serverModsSave(it, base, text) {
  if (!it.guild_id) return { private: "A server's mods only work in a server." };
  if (!canManage(it)) return { private: 'Changing this needs the Manage Server permission.' };
  if (!STORE.on()) return { private: SAVE_OFF };
  const t = String(text || '').slice(0, 6000), hs = new Set();
  for (const m of t.matchAll(/[?&]d=([a-z0-9,%-]+)/gi)) { let x = m[1]; try { x = decodeURIComponent(x); } catch (e) { /* as written */ } for (const h of x.split(',')) if (L.byH(h.trim().toLowerCase())) hs.add(h.trim().toLowerCase()); }
  for (const m of t.matchAll(/(?:[?&]add=|\/mods\/)([a-z0-9-]+)/gi)) { const p = L.modPacks().find(x => x.s === m[1].toLowerCase()); if (p) p.d.forEach(c => hs.add(c.h)); }
  const ids = new Set([...t.matchAll(/UGC_M_[A-Z0-9]{6,16}_SK/g)].map(m => m[0]));
  if (ids.size) {
    let M = null;
    try { M = await L.mods(base); } catch (e) { return { private: 'The mod IDs could not load. Try again in a moment.' }; }
    for (const [h, v] of Object.entries(M || {})) if (v && ids.has(v[1])) hs.add(h);
  }
  const list = [...hs].map(h => L.byH(h)).filter(e => e && e.mod).sort((a, b) => a.n.localeCompare(b.n)).slice(0, 300);
  if (!list.length) return { private: "I couldn't find any modded dinosaurs in that. Paste the link from potdinos.com/server-mods (Copy link) or your EnabledMods lines." };
  const cur = (await STORE.get('guild', it.guild_id)) || {};
  if (!(await STORE.put('guild', it.guild_id, tidyGuild(Object.assign({}, cur, { list: list.map(e => e.h) }))))) return { private: SAVE_FAIL };
  return { privateData: { embeds: [Object.assign(serverModsEmbed(list), { title: "Saved: this server's mods" })] } };
}

// ---------- (v30) /guess: guess the dinosaur, one hint at a time ----------
// The answer travels in the buttons, sealed with a key made from the bot token, so it can't be read from them.
function guessKey(nonce) {
  const sec = process.env.DISCORD_BOT_TOKEN || 'dinodex-local';
  return Buffer.concat([crypto.createHmac('sha256', sec).update('guess1:' + nonce).digest(), crypto.createHmac('sha256', sec).update('guess2:' + nonce).digest()]);
}
function seal(h, nonce) {
  const key = guessKey(nonce), body = Buffer.from(h, 'utf8');
  const chk = crypto.createHmac('sha256', key).update(body).digest().subarray(0, 3);
  const msg = Buffer.concat([body, chk]);
  if (msg.length > key.length) return null;
  return Buffer.from(msg.map((x, i) => x ^ key[i])).toString('base64url');
}
function unseal(enc, nonce) {
  try {
    const key = guessKey(nonce), b = Buffer.from(String(enc || ''), 'base64url');
    if (b.length < 4 || b.length > key.length) return null;
    const msg = Buffer.from(b.map((x, i) => x ^ key[i]));
    const body = msg.subarray(0, msg.length - 3), chk = msg.subarray(msg.length - 3);
    const want = crypto.createHmac('sha256', key).update(body).digest().subarray(0, 3);
    return crypto.timingSafeEqual(chk, want) ? body.toString('utf8') : null;
  } catch (e) { return null; }
}
const baseName = n => String(n || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
const HAB_PHRASE = { land: 'lives on land', semi: 'lives on land and in the water', aquatic: 'lives in the water', flyer: 'flies' };
// a game's hints, in order; the ability hint is picked from the game's code, so every player sees the same one
function guessHints(e, nonce) {
  const st = e.st || {}, sp = L.topSpeed(e);
  const parts = baseName(e.n).toLowerCase().split(/[^a-z]+/).filter(w => w.length >= 4);
  const abs = [...new Set(e.an || [])].filter(a => a && !parts.some(w => a.toLowerCase().includes(w)) && !/^(bite|bark|call|roar|growl|attack|balanced|stamina|hypercarnivore|carnivore|herbivore|omnivore|diet|scent|sniff|rest|sit|sleep)$/i.test(a));
  const n = parseInt(crypto.createHash('sha256').update(String(nonce)).digest('hex').slice(0, 8), 16);
  const ab = abs.length ? abs[n % abs.length] : null;
  const letters = baseName(e.n).replace(/[^A-Za-z]/g, '');
  return [
    `It's ${e.d === 'herbivore' ? 'a herbivore' : e.d === 'carnivore' ? 'a carnivore' : 'a dinosaur'} that ${HAB_PHRASE[e.hab] || 'lives on land'}${e.mod ? ', from a mod' : ''}.`,
    `It takes ${e.gs} group slot${e.gs === 1 ? '' : 's'} and has ${e.na || L.abilityCount(e)} abilities.`,
    `As an adult it has ${fmtNum(st.health)} health and ${fmtNum(st.combat_weight)} combat weight.`,
    `Its top ${sp.label} speed is ${cms(sp.v)}, and its armor is ${fmtNum(st.armor || 1)}.`,
    ab ? `One of its abilities is ${plain(ab)}.` : `It heals ${fmtNum(st.heal_rate)} health a second.`,
    `Its name starts with ${plain(letters.charAt(0))} and has ${letters.length} letters.`,
  ];
}
const GUESS_MAX = 6;
const guessId = (op, g) => `dx:gx:${op}:${g.nonce}:${g.enc}:${g.n}:${g.pool}`;
function guessCard(g) {
  const hints = guessHints(g.e, g.nonce).slice(0, g.n);
  return { embeds: [{ title: 'Guess the dinosaur', url: `${ORIGIN}/dinosaurs`, color: COLORS.amber,
    description: hints.map((h, i) => `**Hint ${i + 1}:** ${h}`).join('\n') + '\n\nPress **Guess** to answer. Anyone here can play.',
    footer: { text: `${NAME} · ${g.pool === 'm' ? modsWord() : 'official dinosaurs'}` } }],
  components: [{ type: 1, components: [
    { type: 2, style: 1, label: 'Guess', custom_id: guessId('q', g) },
    { type: 2, style: 2, label: g.n >= GUESS_MAX ? 'No more hints' : 'Next hint', custom_id: guessId('h', g), disabled: g.n >= GUESS_MAX },
    { type: 2, style: 2, label: 'Give up', custom_id: guessId('a', g) }] }] };
}
function guessStart(mods) {
  const pool = (L.mem.index || []).filter(c => !c.mod).concat(mods ? modPool() : []);
  const e = pool[Math.floor(Math.random() * pool.length)];
  if (!e) return { private: 'No dinosaurs to pick from right now.' };
  const nonce = crypto.randomBytes(5).toString('base64url'), enc = seal(e.h, nonce);
  if (!enc) return { private: 'Something went wrong starting the game. Try again.' };
  return { data: guessCard({ e, nonce, enc, n: 1, pool: mods ? 'm' : 'o' }) };
}
function guessState(p) {
  const [nonce, enc, n, pool] = p;
  const h = unseal(enc, nonce), e = h && L.byH(h);
  return e ? { e, nonce, enc, n: num(n, 1, GUESS_MAX, 1), pool: pool === 'm' ? 'm' : 'o' } : null;
}
async function guessReveal(base, g, by) {
  const c = await L.full(base, g.e.h), icon = (await L.icons(800))[c.id];
  const hints = guessHints(g.e, g.nonce).slice(0, g.n);
  return { embeds: [{ title: by ? `It's ${c.n}!` : `It was ${c.n}`, url: `${ORIGIN}/dinosaurs/${c.h}`, color: tone(c),
    description: `${by ? `<@${by}> got it after ${g.n} hint${g.n === 1 ? '' : 's'}.` : `Nobody got it after ${g.n} hint${g.n === 1 ? '' : 's'}.`}\n\n${hints.map((h, i) => `**Hint ${i + 1}:** ${h}`).join('\n')}\n\n${link(`${c.n}: stats and abilities`, '/dinosaurs/' + c.h)}`,
    thumbnail: icon ? { url: icon } : undefined, image: { url: dinoPicture(c.h) }, footer: FOOT }],
  components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Play again', custom_id: `dx:gx:n:${g.pool}` }] }] };
}
async function guessComponent(base, it, p) {
  const op = p[0];
  if (op === 'n') return guessStart(p[1] === 'm');
  const g = guessState(p.slice(1));
  if (!g) return { private: 'This game is from an older version of Dinodex. Start a new one with /guess.' };
  if (op === 'h') return { update: guessCard(Object.assign(g, { n: Math.min(GUESS_MAX, g.n + 1) })) };
  if (op === 'a') return { update: await guessReveal(base, g, null) };
  if (op === 'q') return { modal: { custom_id: `dx:gm:${g.nonce}:${g.enc}:${g.n}:${g.pool}`, title: 'Guess the dinosaur', components: [{ type: 18, label: 'Which dinosaur is it?',
    component: { type: 4, custom_id: 'guess', style: 1, required: true, max_length: 60, placeholder: 'A name or a nickname, like rex or dasp' } }] } };
  return { private: 'This button is from an older version of Dinodex. Start a new game with /guess.' };
}
async function guessSubmit(base, it, p, text) {
  const g = guessState(p);
  if (!g) return { private: 'This game is from an older version of Dinodex. Start a new one with /guess.' };
  const e = find(text);
  if (!e) return { private: `I don't know a dinosaur called ${shown(text)}. Try its full name or a nickname.` };
  if (e.h !== g.e.h && baseName(e.n).toLowerCase() !== baseName(g.e.n).toLowerCase()) return { private: `Not ${plain(e.n)}. Keep guessing, or press Next hint.` };
  // (v34) a win counts once per game, when this server has scores on
  if (userIdOf(it)) await addWin(it, 'gx:' + g.nonce);
  return { update: await guessReveal(base, g, userIdOf(it) || null) };
}

// ---------- (v34) scores: /trivia and /guess wins, per server, when a moderator turned them on ----------
// Kept as two sorted lists per server (this month and all time) with each winner's Discord user ID; the month's list
// expires after about ten weeks. /settings scores:False or reset deletes them.
const scoresOn = () => !!L.ctx().scores;
const monthKey = () => new Date().toISOString().slice(0, 7);
async function addWin(it, game) {
  const gid = it && it.guild_id, uid = userIdOf(it);
  if (!gid || !uid || !scoresOn() || !STORE.on()) return false;
  try {
    // the first right answer only, even when two arrive at once
    if ((await STORE.raw(['SET', STORE.key('won', game), uid, 'NX', 'EX', '86400'])) !== 'OK') return false;
    const m = STORE.key('score', gid, monthKey());
    await Promise.all([STORE.raw(['ZINCRBY', STORE.key('score', gid, 'all'), '1', uid]), STORE.raw(['ZINCRBY', m, '1', uid])]);
    await STORE.raw(['EXPIRE', m, String(70 * 86400)]);
    return true;
  } catch (e) { return false; }
}
async function clearScores(gid) {
  if (!gid || !STORE.on()) return;
  const d = new Date(), prev = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7), prev2 = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 2, 1)).toISOString().slice(0, 7);
  try { await STORE.raw(['DEL', STORE.key('score', gid, 'all'), STORE.key('score', gid, monthKey()), STORE.key('score', gid, prev), STORE.key('score', gid, prev2)]); } catch (e) { /* nothing more to do */ }
}
async function scoresAnswer(it) {
  if (!it.guild_id) return { private: 'Scores are kept per server. Use /scores in a server.' };
  if (!STORE.on()) return { private: SAVE_OFF };
  if (!scoresOn()) return { private: 'Scores are off in this server. Someone with Manage Server can turn them on with /settings scores: True. Then every /trivia and /guess win counts.' };
  let all, month;
  try { [all, month] = await Promise.all([STORE.raw(['ZREVRANGE', STORE.key('score', it.guild_id, 'all'), '0', '9', 'WITHSCORES']), STORE.raw(['ZREVRANGE', STORE.key('score', it.guild_id, monthKey()), '0', '9', 'WITHSCORES'])]); }
  catch (e) { return { private: SAVE_FAIL }; }
  const rows = l => { const out = []; for (let i = 0; i + 1 < (l || []).length; i += 2) if (/^\d{15,22}$/.test(l[i])) out.push(`${out.length + 1}. <@${l[i]}> · ${l[i + 1]} win${l[i + 1] === '1' ? '' : 's'}`); return out.join('\n') || 'No wins yet.'; };
  const mname = new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return { data: { embeds: [{ title: 'Scores in this server', color: COLORS.amber, description: 'Wins from /trivia and /guess. The first right answer wins each game.',
    fields: [{ name: `This month (${mname})`, value: rows(month) }, { name: 'All time', value: rows(all) }], footer: FOOT }] } };
}

// ---------- (v34) /trivia: a question made from the site's numbers, with answer buttons ----------
// The question comes from a random code: the buttons carry the code, and the same code always makes the same
// question, so nothing needs to be stored to check an answer. The code is mixed with a secret first, so the answer
// can't be worked out from the buttons. One try each (when saving is on); the first right answer wins.
function triviaRng(nonce) {
  const sec = process.env.DISCORD_BOT_TOKEN || 'dinodex-local';
  let a = crypto.createHmac('sha256', sec).update('trivia:' + nonce).digest().readUInt32LE(0);
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const TRIVIA_STATS = [
  ['has the most health', c => c.st.health, v => fmtNum(v)],
  ['has the highest combat weight', c => c.st.combat_weight, v => fmtNum(v)],
  ['has the most armor', c => c.st.armor, v => fmtNum(v)],
  ['is the fastest on land', c => (c.hab !== 'aquatic' && c.st.sprint_speed ? c.st.sprint_speed : null), v => cms(v)],
  ['takes the most group slots', c => c.gs, v => `${v} slot${v === 1 ? '' : 's'}`],
  ['recovers stamina the fastest', c => c.st.stamina_recovery, v => `${fmtNum(v)} a second`],
];
function triviaQuestion(nonce) {
  const rnd = triviaRng(nonce), pool = (L.mem.index || []).filter(c => !c.mod);
  if (pool.length < 8) return null;
  const pick = (list, n) => { const a = list.slice(), out = []; while (out.length < n && a.length) out.push(a.splice(Math.floor(rnd() * a.length), 1)[0]); return out; };
  const shuffle = list => pick(list, list.length);
  for (let tries = 0; tries < 60; tries++) {
    const kind = Math.floor(rnd() * 5);
    if (kind === 0) {
      const [q, get, fmt] = TRIVIA_STATS[Math.floor(rnd() * TRIVIA_STATS.length)];
      const opts = pick(pool.filter(c => get(c) != null), 4);
      if (opts.length < 4) continue;
      const top = Math.max(...opts.map(get));
      if (opts.filter(c => get(c) === top).length !== 1) continue;
      const win = opts.find(c => get(c) === top);
      return { q: `Which of these ${q}?`, opts: opts.map(c => c.n), ans: opts.indexOf(win),
        why: `**${win.n}** ${q}: ${fmt(top)}. The others: ${opts.filter(c => c !== win).map(c => `${c.n} ${fmt(get(c))}`).join(', ')}.` };
    }
    if (kind === 1) {
      const c = pool[Math.floor(rnd() * pool.length)];
      const owners = a => pool.filter(x => (x.an || []).includes(a));
      const rare = (c.an || []).filter(a => owners(a).length <= 2);
      if (!rare.length) continue;
      const a = rare[Math.floor(rnd() * rare.length)];
      const others = pick(pool.filter(x => !(x.an || []).includes(a)), 3);
      if (others.length < 3) continue;
      const opts = shuffle([c, ...others]), also = owners(a).filter(x => x !== c);
      return { q: `Which of these dinosaurs has the ability ${a}?`, opts: opts.map(x => x.n), ans: opts.indexOf(c),
        why: `**${c.n}** has ${a}.${also.length ? ` So does ${L.and(also.map(x => x.n))}.` : ''}` };
    }
    if (kind === 2) {
      const want = rnd() < 0.5 ? 'herbivore' : 'carnivore', other = want === 'herbivore' ? 'carnivore' : 'herbivore';
      const [c] = pick(pool.filter(x => x.d === want), 1), others = pick(pool.filter(x => x.d === other), 3);
      if (!c || others.length < 3) continue;
      const opts = shuffle([c, ...others]);
      return { q: `Which of these is a ${want}?`, opts: opts.map(x => x.n), ans: opts.indexOf(c), why: `**${c.n}** is the ${want}. ${L.and(others.map(x => x.n))} ${others.length === 1 ? 'is a' : 'are'} ${other}${others.length === 1 ? '' : 's'}.` };
    }
    if (kind === 3) {
      const c = pool[Math.floor(rnd() * pool.length)], n = c.gs;
      if (!(n >= 1 && n <= 5)) continue;
      const nums = shuffle([n, ...pick([1, 2, 3, 4, 5].filter(x => x !== n), 3)]);
      return { q: `How many group slots does an adult ${c.n} take?`, opts: nums.map(String), ans: nums.indexOf(n), why: `An adult **${c.n}** takes **${n}** group slot${n === 1 ? '' : 's'}. Younger ones take fewer.` };
    }
    const [hab, phrase] = rnd() < 0.5 ? ['flyer', 'can fly'] : ['aquatic', 'lives only in the water'];
    const [c] = pick(pool.filter(x => x.hab === hab), 1), others = pick(pool.filter(x => x.hab === 'land'), 3);
    if (!c || others.length < 3) continue;
    const opts = shuffle([c, ...others]);
    return { q: `Which of these ${phrase}?`, opts: opts.map(x => x.n), ans: opts.indexOf(c), why: `**${c.n}** ${phrase}. The others live on land.` };
  }
  return null;
}
const TRIVIA_FOOT = { text: `${NAME} · from current game data` };
function triviaStart() {
  const nonce = crypto.randomBytes(6).toString('base64url'), Q = triviaQuestion(nonce);
  if (!Q) return { private: 'No question to ask right now. Try again in a moment.' };
  return { data: { embeds: [{ title: 'Trivia', color: COLORS.amber, description: `**${plain(Q.q)}**\n\nTap your answer. ${STORE.on() ? 'One try each; the' : 'The'} first right answer wins.`, footer: TRIVIA_FOOT }],
    components: [{ type: 1, components: Q.opts.map((o, i) => ({ type: 2, style: 2, label: clip(o, 80), custom_id: `dx:tv:a:${nonce}:${i}` })) },
      { type: 1, components: [{ type: 2, style: 2, label: 'Show the answer', custom_id: `dx:tv:r:${nonce}` }] }] } };
}
function triviaDone(Q, by) {
  return { embeds: [{ title: by ? 'Trivia: got it!' : 'Trivia: the answer', color: by ? COLORS.herbivore : COLORS.amber,
    description: `**${plain(Q.q)}**\n\n${Q.why}\n\n${by ? `<@${by}> got it first.` : 'Nobody got it this time.'}`, footer: TRIVIA_FOOT }],
    components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Next question', custom_id: 'dx:tv:n' }] }] };
}
async function triviaComponent(it, p) {
  if (p[0] === 'n') return triviaStart();
  const nonce = String(p[1] || ''), Q = /^[\w-]{6,16}$/.test(nonce) ? triviaQuestion(nonce) : null;
  if (!Q) return { private: 'This question is from an older version of Dinodex. Start a new one with /trivia.' };
  if (p[0] === 'r') return { update: triviaDone(Q, null) };
  const pick = num(p[2], 0, 3, -1), uid = userIdOf(it);
  if (pick < 0) return { private: 'Start a new question with /trivia.' };
  // one try each (when saving is on)
  if (STORE.on() && uid) {
    try { if ((await STORE.raw(['SET', STORE.key('try', nonce, uid), '1', 'NX', 'EX', '86400'])) !== 'OK') return { private: "You've already answered this one. Wait for the next question." }; }
    catch (e) { /* without the database, any number of tries */ }
  }
  if (pick !== Q.ans) return { private: `Not quite: it isn't ${plain(Q.opts[pick])}.${STORE.on() ? ' That was your one try for this question.' : ''}` };
  // the first right answer: counted once, even when two arrive together
  if (STORE.on() && uid) {
    let first = true;
    try { first = (await STORE.raw(['SET', STORE.key('first', nonce), uid, 'NX', 'EX', '86400'])) === 'OK'; } catch (e) { first = true; }
    if (!first) return { private: 'Right, but someone got there first.' };
    await addWin(it, 'tv:' + nonce);
  }
  return { update: triviaDone(Q, uid || null) };
}

// ---------- (v34) /alerts: potdinos.com update posts in a server's channel ----------
// A moderator picks the channel on Discord's own screen (the webhook.incoming sign-in); Discord makes a webhook there
// for Dinodex and api/discord.js keeps it. /postupdate then posts to every one. /alerts off deletes them.
const ALERTS_KEY = 'dinodex:alerts';
const ALERTS_REDIRECT = `${ORIGIN}/api/discord`;
const alertsOn = () => STORE.on() && !!String(process.env.DISCORD_CLIENT_SECRET || '').trim();
function alertsSig(t) { return crypto.createHmac('sha256', process.env.DISCORD_BOT_TOKEN || 'dinodex-local').update('alerts:' + t).digest('base64url').slice(0, 22); }
function alertsState() { const t = Date.now().toString(36) + '.' + crypto.randomBytes(6).toString('base64url'); return t + '.' + alertsSig(t); }
function alertsStateOk(st) {
  const m = /^([0-9a-z]{6,12})\.([\w-]{6,12})\.([\w-]{22})$/.exec(String(st || ''));
  if (!m || Date.now() - parseInt(m[1], 36) > 60 * 60e3) return false;
  const want = alertsSig(m[1] + '.' + m[2]);
  return crypto.timingSafeEqual(Buffer.from(want), Buffer.from(m[3]));
}
const ALERTS_URL = (appId, gid) => `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(appId)}&response_type=code&scope=webhook.incoming&redirect_uri=${encodeURIComponent(ALERTS_REDIRECT)}&state=${alertsState()}${gid ? '&guild_id=' + encodeURIComponent(gid) : ''}`;
// every channel that signed up: [{ id, token, g, c, at }]
async function alertTargets() {
  if (!STORE.on()) return [];
  const raw = await STORE.raw(['HGETALL', ALERTS_KEY], 3000);
  const out = [];
  for (let i = 0; i + 1 < (raw || []).length; i += 2) { try { const v = JSON.parse(raw[i + 1]); if (v && /^\d{15,22}$/.test(v.id) && /^[\w-]{30,100}$/.test(v.token)) out.push(v); } catch (e) { /* skip */ } }
  return out;
}
const alertDrop = id => STORE.raw(['HDEL', ALERTS_KEY, String(id)]).catch(() => null);
const canWebhooks = it => { try { const p = BigInt((it && it.member && it.member.permissions) || '0'); return (p & 0x20000000n) !== 0n || (p & 0x20n) !== 0n || (p & 0x8n) !== 0n; } catch (e) { return false; } };
async function alertsAnswer(it, appId) {
  if (!it.guild_id) return { private: 'Update posts go to a channel in a server. Use /alerts in the server that should get them.' };
  if (!alertsOn()) return { private: "Update posts aren't switched on for Dinodex yet." };
  let mine;
  try { mine = (await alertTargets()).filter(x => x.g === it.guild_id); } catch (e) { return { private: SAVE_FAIL }; }
  if (opt(it.data, 'off') === true) {
    if (!canWebhooks(it)) return { private: 'Stopping update posts needs the Manage Webhooks or Manage Server permission.' };
    if (!mine.length) return { private: "This server doesn't get update posts." };
    await Promise.all(mine.map(x => fetch(`https://discord.com/api/v10/webhooks/${x.id}/${x.token}`, { method: 'DELETE', signal: AbortSignal.timeout(5000) }).catch(() => null).then(() => alertDrop(x.id))));
    return { private: `Done: no more update posts here (${mine.length} channel${mine.length === 1 ? '' : 's'} removed).` };
  }
  const where = mine.length ? `Update posts go to ${mine.map(x => `<#${x.c}>`).join(', ')}.` : "This server doesn't get update posts yet.";
  return { privateData: { content: `${where} Choose a channel and Discord adds a Dinodex webhook there; every time potdinos.com posts an update, it shows up in that channel. Picking a channel needs the Manage Webhooks permission. To stop them, use /alerts off: True.`,
    components: [{ type: 1, components: [{ type: 2, style: 5, label: mine.length ? 'Add another channel' : 'Choose a channel', url: ALERTS_URL(appId, it.guild_id) }] }] } };
}

// ---------- (v34) /quest: the quests on the official maps, from Potservers (the same data as the map pages) ----------
// The list has every quest's id, name, type and map; one quest's details (what to do, where, solo or group) load when
// it's asked for. Quest ids can be longer than Discord allows in a suggestion, so suggestions carry a short key.
const QUESTS = { list: null, at: 0, tlc: [], have: '', byKey: new Map(), detail: new Map() };
const PS_API = 'https://potservers.net/api/v1';
const QUEST_SHARE = { personal: 'Personal', group: 'Group', local_world: 'Local world', survival: 'Survival' };
const questKey = id => crypto.createHash('sha1').update(String(id)).digest('base64url').slice(0, 12);
const capWords = t => String(t || '').replace(/_/g, ' ').replace(/^\w/, ch => ch.toUpperCase());
// (v44) Where a quest is. Potservers' quest list has a name, a type and a map, and many quests share all three ("Algae" ten times on the
// Gondwa TLC). Their ids say more: ..._group_any_young_grove_bp_quest_gondwa_young_grove_gather_algae is a group quest in Young Grove. Some
// ids have an older name of the place; QUEST_OLD has the region that such a quest's own entry gives (looked up on Dec 26 to 30, 2026), and
// QUEST_SPOT a place that is no region (v46). QUEST_AT is for single quests whose id names another place than they are in (v47). find: a function from a region's plain name to the region. The same code is in index.html and
// api/_bot.js; /api/check?quests=<map> compares it with the quests' own entries.
const QUEST_OLD = {
  gondwa: { hoodoohill: 'Hoodoo Expanse', grasslandlake: 'Green Valley', tyrantsgorge: 'Hunters Thicket', worldsedgefall: 'Triad Falls',
    mudflat: 'The Mudflats', snakevalley: 'Snake Gully', sickleclawvalley: 'Titans Pass', mire: 'Sharptooth Marsh', craterpond: 'Impact Crater', highland: 'Desolate Pass' },
  panjura: { ampitheaterlake: 'Amphitheater Lake', riverlandpeak2: 'Riverland Peak', cliffsidepitbranche: 'Cliffside Pit', hilltophavenpond: 'Hilltop Haven' },
  riparia: { treeoverlook: 'Big Tree Overlook', lignite: 'Stillwater Bog', ligniteforest: 'Stillwater Bog', sandaria: 'Dry Fang Canyon', mudflatsvenule: 'Mudflats', redwoodmeander: 'Redwoods', windtunnelexpres: 'Wind Tunnels',
    fernprairie: 'Hollow Hills', greenfield: 'Black Fern Hills', wetlandreed: 'Coastland Swamp',
    coralbeak: 'Palm Islands', rainbowreef: 'Stonebed Shoal', cascadiapoint: 'Cliff Edge Falls', rotwoodbog: 'Big Tree Overlook', cycadiastagnum: 'Volcano Islands' },
};
const QUEST_SPOT = { riparia: { floodedcave: 'Flooded Cave' } };
const QUEST_AT = { blueprints_quests_riparia_group_any_coastal_bluffs_bp_quest_riparia_coastalbluffs_gather_dried_kelp_group: 'Mudflats' };
const plainPlace = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/s$/, '');
function questWhere(q, map, find) {
  const id = String(q.id), old = QUEST_OLD[map] || {}, spots = QUEST_SPOT[map] || {};
  const at = [/_bp_quest_(?:(?:riparia|gondwa|panjura|island)_)?(\w+?)_(?:gather|deliver|mosquito)_/, /_(?:group_any|local_world)_(\w+?)_bp_quest_/].map(re => (re.exec(id) || [])[1]).concat(q.name).map(plainPlace).filter(Boolean);
  let r = (map && QUEST_AT[id] && find(plainPlace(QUEST_AT[id]))) || null;
  if (map) for (const k of at) r = r || (old[k] && find(plainPlace(old[k]))) || find(k) || null;
  return { r, spot: at.map(k => spots[k]).find(Boolean) || '', how: [/_group_any_/.test(id) ? 'Group' : /_local_world_/.test(id) ? 'Local world' : '', (/_(aquatic|flyer)(?:_|$)/.exec(id) || [])[1]].filter(Boolean).join(', ') };
}

// the region of every quest, from the maps that are loaded (the Gondwa TLC's names are always at hand), and what tells quests with the same name apart
function placeQuests(list) {
  const maps = mapsAtHand() /* the others load for the next time */, have = maps.map(d => d.id).join() + '|' + QUESTS.tlc.length;
  if (QUESTS.have === have) return list;
  QUESTS.have = have;
  const by = {};
  for (const id of L.MAP_IDS) { const d = maps.find(x => x.id === id), names = d ? d.regions.flatMap(r => [[plainPlace(r.id), r.name], [plainPlace(r.name), r.name]]) : id === 'gondwa-tlc' ? QUESTS.tlc.map(n => [plainPlace(n), n]) : []; by[id] = new Map(names); }
  const seen = {}, total = {}, key = q => [q.n.toLowerCase(), q.map, q.type].join('|'), full = q => [key(q), q.where, q.how, ''].join('|');
  for (const q of list) { const w = questWhere(q, q.map, k => (by[q.map] || new Map()).get(k)); q.where = w.r ? (plainPlace(w.r) !== plainPlace(q.n) ? w.r : '') : w.spot; q.how = w.how; }
  for (const q of list) for (const t of [key(q), full(q)]) total[t] = (total[t] || 0) + 1;
  // the same name, map, type and place more than once: numbered in Potservers' order (#1, #2…). all: how many share name, map and type; num: which one of those
  for (const q of list) { const t = full(q), a = key(q); seen[t] = (seen[t] || 0) + 1; seen[a] = (seen[a] || 0) + 1; q.of = total[t]; q.nth = seen[t]; q.all = total[a]; q.num = seen[a]; }
  return list;
}
async function questList(ms) {
  if (QUESTS.list && Date.now() - QUESTS.at < 60 * 60e3) return placeQuests(QUESTS.list);
  const [j, x] = await Promise.all([L.getJSON(PS_API + '/quests', ms || 2500), L.mapExtra('gondwa-tlc', 1500)]);
  const raw = (Array.isArray(j) ? j : j && j.data) || [];
  const list = raw.filter(q => q && q.id && q.name && !L.modQuest(q)).map(q => ({ id: String(q.id), name: String(q.name), n: String(q.name), type: String(q.type || ''), map: L.fromPs(q.map), k: questKey(q.id) }));
  QUESTS.tlc = ((x && x.regions) || []).map(r => r[0]); QUESTS.have = '';
  Object.assign(QUESTS, { list, at: Date.now(), byKey: new Map(list.map(q => [q.k, q])) });
  return placeQuests(list);
}
async function questDetail(id) {
  const hit = QUESTS.detail.get(id);
  if (hit && Date.now() - hit.at < 60 * 60e3) return hit.v;
  const j = await L.getJSON(PS_API + '/quests/' + encodeURIComponent(id), 2500);
  const v = (j && j.data) || j || null;
  if (QUESTS.detail.size > 300) QUESTS.detail.clear();
  QUESTS.detail.set(id, { at: Date.now(), v });
  return v;
}
const questLabel = q => [q.n, q.map ? L.MAP_NAMES[q.map] : 'any map', q.where, q.how, q.where ? '' : capWords(q.type) || 'quest', q.of > 1 ? `#${q.nth}` : ''].filter(Boolean).join(' · ');
function findQuests(list, q, mapId) {
  const t = String(q || '').trim().toLowerCase();
  const pool = list.filter(x => !mapId || x.map === mapId || !x.map);
  if (!t) return pool.slice().sort((a, b) => a.n.localeCompare(b.n));
  const words = t.split(/\s+/);   // (v44) "algae young grove" and "young grove" too
  const score = x => { const n = x.n.toLowerCase(), all = `${n} ${x.where} ${x.how}`.toLowerCase().replace(/['’]/g, ''); return n === t ? 0 : n.startsWith(t) ? 1 : n.split(/\s+/).some(w => w.startsWith(t)) ? 2 : n.includes(t) ? 3 : words.every(w => all.includes(w.replace(/['’]/g, ''))) ? 4 : 9; };
  return pool.map(x => [score(x), x]).filter(a => a[0] < 9).sort((a, b) => a[0] - b[0] || a[1].n.localeCompare(b[1].n) || (a[1].map || '~').localeCompare(b[1].map || '~') || a[1].where.localeCompare(b[1].where) || a[1].how.localeCompare(b[1].how) || a[1].nth - b[1].nth).map(a => a[1]);
}
async function suggestQuests(q, mapId) {
  let list;
  try { list = await questList(2000); } catch (e) { return []; }
  return findQuests(list, q, L.MAP_IDS.includes(mapId) ? mapId : '').slice(0, 25).map(x => ({ name: clip(questLabel(x), 100), value: 'q:' + x.k }));
}
async function questAnswer(q, mapId) {
  let list;
  try { list = await questList(2500); } catch (e) { return { private: "Dinodex couldn't reach Potservers for the quest list just now. Try again in a minute." }; }
  const s = String(q || '').trim();
  const hit = (s.startsWith('q:') && QUESTS.byKey.get(s.slice(2))) || findQuests(list, s, L.MAP_IDS.includes(mapId) ? mapId : '')[0];
  if (!hit || !s) return { private: `I couldn't find a quest called ${shown(s)}. Start typing its name and pick one from the list.` };
  let d = null;
  try { d = await questDetail(hit.id); } catch (e) { d = null; }
  const mapName = hit.map ? L.MAP_NAMES[hit.map] : 'Any map';
  const url = `${ORIGIN}/maps/${hit.map || 'gondwa'}/quest/${encodeURIComponent(hit.id)}`;
  const meta = [capWords(hit.type), d && d.share && (QUEST_SHARE[d.share] || capWords(d.share)), d && d.location && d.location.name, mapName, d && d.mod && 'Mod quest'].filter(Boolean).map(x => plain(String(x)));
  const lines = [`**${meta.join(' · ')}**`];
  if (d && d.description) lines.push(plain(clip(d.description, 400)));
  const tasks = d && Array.isArray(d.tasks) ? d.tasks : [];
  if (tasks.length) {
    lines.push('', '**To do**');
    for (const t of tasks.slice(0, 12)) {
      const items = (t.items || []).map(it => `${it.count ? it.count + ' × ' : ''}${plain(it.name || '')}${it.diet ? ` (${plain(it.diet)})` : ''}`).join(', ');
      lines.push(`- ${plain(clip(t.description || t.name || capWords(t.type), 200))}${t.count && !items ? ` (${t.count})` : ''}${items ? `: ${items}` : ''}`);
    }
  } else if (!d) lines.push('', "The quest's details couldn't load from Potservers just now; the map page has them.");
  if (hit.all > 1) lines.push('', `${hit.map ? L.theMap(hit.map).replace(/^the/, 'The') : mapName} has ${hit.all} ${capWords(hit.type).toLowerCase() || ''} quests called ${plain(hit.n)}; this is ${hit.where ? `the one in ${plain(hit.where)}${hit.of > 1 ? `, #${hit.nth}` : ''}` : `#${hit.num}`}${hit.how ? ` (${hit.how})` : ''}. The others are in the list when you type the name.`.replace('  ', ' '));
  lines.push('', `[See it on the ${mapName === 'Any map' ? 'Gondwa' : mapName} map](${url})`);
  return { data: { embeds: [{ title: clip(hit.n, 250), url, color: COLORS.amber, description: clip(lines.join('\n'), 3800), footer: { text: `${NAME} · quest data via Potservers` } }] } };
}

// ---------- (v30) /postupdate: the draft the owner edits before it's posted ----------
async function postDraft(base) {
  const lines = ['**potdinos.com has been updated!**', ''];
  const u = (SITE.updates || [])[0];
  if (u) lines.push('**New on the website**', `- **${noLinks(u.t)}:** ${noLinks(u.pts[0] || '')}`, '');
  let H = null;
  try { H = L.latestUpdate(await L.history(base)); } catch (e) { /* the numbers part is an extra */ }
  if (H && Array.isArray(H.dinos) && H.dinos.length) {
    const off = H.dinos.filter(d => !d.mod).map(d => d.n), md = H.dinos.filter(d => d.mod && !onlyVersion(d)), nv = H.dinos.filter(onlyVersion).length;
    const who = off.concat(md.length > 6 ? [`${md.length} modded dinosaurs`] : md.map(d => `${d.n} (mod)`));
    lines.push('**New numbers**', `- **${H.title} (${fmtDate(H.date)}):** ${who.length ? `${L.and(who)} changed.` : ''}${nv ? ` ${nv} ${who.length ? 'more ' : ''}mod${nv === 1 ? '' : 's'} only got a new version number.` : ''} <${ORIGIN}/patch-history>`, '');
  }
  lines.push(`See everything new: <${ORIGIN}/updates>`);
  return lines.join('\n').slice(0, 2000);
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
const DINO_FIELDS = new Set(['name', 'you', 'them', 'them2', 'them3', 'ally', 'dino', 'attacker', 'target', ...ORD]);
const MAIN_FIELDS = new Set(['name', 'you', 'attacker', 'dino', 'first']);
// a command's options, also when they sit under a subcommand (/main set)
const optsOf = data => { const o = (data && data.options) || []; return o[0] && (o[0].type === 1 || o[0].type === 2) ? (o[0].options || []) : o; };
// what to suggest while someone types; null when the list needs data that is still loading
async function autocomplete(it, base) {
  const data = it.data || {}, cmd = data.name;
  const list = optsOf(data), flat = { options: list };
  const focused = list.find(o => o.focused);
  const q = focused && typeof focused.value === 'string' ? focused.value.slice(0, 100) : '';
  const field = focused && focused.name;
  if (cmd === 'ability') return suggestAbility(q);
  if (cmd === 'modpack') return suggestPack(q);
  if (cmd === 'guide') return suggestGuide(q);
  if (cmd === 'upcoming') return suggestUpcoming(q);
  if (cmd === 'search') return suggestAll(q);
  if (cmd === 'howto') return suggestHowto(q);
  if (cmd === 'quest' && field === 'name') return suggestQuests(q, opt(flat, 'map'));
  if (cmd === 'map') {   // (v44) what the chosen map has, without what is picked already
    const want = opt(flat, 'map'), d = (await loadedMaps([L.MAP_IDS.includes(want) ? want : 'gondwa-tlc'], 2000))[0];
    if (field === 'region') return !d ? [] : regionHits(d, q).slice(0, 25).map(r => ({ name: clip(r.name, 100), value: r.id.slice(0, 100) }));
    return suggestShow(d, q, list.filter(o => o !== focused && SHOWS.includes(o.name)).map(o => String(o.value)));
  }
  if (cmd === 'where' || (cmd === 'travel' && (field === 'from' || field === 'to'))) {
    const want = opt(flat, 'map');
    const maps = await loadedMaps(L.MAP_IDS.includes(want) ? [want] : L.MAP_IDS, 2000);
    return suggestPlaces(maps, q, cmd === 'where');
  }
  // (v30) attacks: the chosen dinosaur's own, as the site's Attacks menu (/fight) or damage calculator (/hit) lists them
  if ((cmd === 'fight' && (field === 'your_attack' || field === 'their_attack')) || (cmd === 'hit' && field === 'attack')) {
    const e = find(opt(flat, cmd === 'hit' ? 'attacker' : field === 'your_attack' ? 'you' : 'them'));
    if (!e) return [];
    const c = await L.full(base, e.h);
    return cmd === 'hit' ? suggestCalcAttacks(c, q) : suggestFightAttacks(c, q);
  }
  if (DINO_FIELDS.has(field)) return suggest(q, cmd !== 'main' && MAIN_FIELDS.has(field));
  return [];
}
// the stage for a dinosaur option: the one picked, else the saved main's when "Your main" was picked
const stageFor = (data, dinoField, stageField) => { const g = opt(data, stageField); if (g) return g; const m = mainOf(); return m && String(opt(data, dinoField) || '').trim().toLowerCase() === MAIN ? m.stage : undefined; };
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
      const more = [];
      for (const k of ['them2', 'them3']) {
        const q = opt(data, k);
        if (q == null || String(q).trim() === '') continue;
        const e = find(q);
        if (!e) return notFound(q);
        more.push(e);
      }
      const fo = { ga: stageFor(data, 'you', 'your_stage'), gb: opt(data, 'their_stage'), na: opt(data, 'how_many_of_you'), nb: opt(data, 'how_many_of_them'),
        aa: opt(data, 'your_attack'), ab: opt(data, 'their_attack'),
        // (v35) Fight conditions
        fc: fcOf({ ka: opt(data, 'your_hits'), kb: opt(data, 'their_hits'), za: opt(data, 'your_aim'), zb: opt(data, 'their_aim'), am: opt(data, 'ambush') }) };
      // (v34) a group fight: an ally on your side, or them2/them3 together with them
      const allyQ = opt(data, 'ally'), together = opt(data, 'together') === true;
      const hasAlly = allyQ != null && String(allyQ).trim() !== '';
      if (hasAlly || (together && more.length)) {
        const ally = hasAlly ? find(allyQ) : null;
        if (hasAlly && !ally) return notFound(allyQ);
        const sideA = [ea], nA = [num(fo.na, 1, 10, 1)];
        if (ally) { if (ally === ea) nA[0] = Math.min(10, nA[0] + num(opt(data, 'how_many_allies'), 1, 10, 1)); else { sideA.push(ally); nA.push(num(opt(data, 'how_many_allies'), 1, 10, 1)); } }
        const sideB = [eb].concat(more).filter((e, i, a) => a.indexOf(e) === i);
        if (sideB.some(e => sideA.includes(e))) return { private: "Pick different dinosaurs for each side: one dinosaur can't be on both sides of a group fight." };
        if (sideA.length + sideB.length > 4) return { private: "A group fight can have up to 4 different dinosaurs, like the site's fight matchup. Leave one out." };
        if (sideA.length + sideB.length < 3) return fightAnswer(base, ea, eb, Object.assign(fo, { na: nA[0] }));
        const nb = num(fo.nb, 1, 10, 1);
        return groupFight(base, sideA.concat(sideB), nA.concat(sideB.map(() => nb)), sideA.map(() => 1).concat(sideB.map(() => 2)).join(''), fo.ga, fo.gb, fo.aa, fo.ab, fo.fc);
      }
      return fightAnswer(base, ea, eb, fo, more);
    }
    case 'counters': {
      const q = opt(data, 'name');
      if (q == null || String(q).trim() === '') { const m = mainOf(); return m ? { data: { embeds: [await countersEmbed(base, m.e)] } } : { private: 'Pick a dinosaur, or save your main dinosaur with /main set so /counters shows yours.' }; }
      return one('name', async e => ({ data: { embeds: [await countersEmbed(base, e)] } }));
    }
    case 'grab': {
      const q = opt(data, 'name'), m = mainOf(), none = q == null || String(q).trim() === '';
      const e = none ? m && m.e : find(q);
      if (!e) return none ? { private: 'Pick a dinosaur, or save your main dinosaur with /main set so /grab shows yours.' } : notFound(q);
      return grabAnswer(base, e, (none && m && !opt(data, 'stage') ? m.stage : stageFor(data, 'name', 'stage')) || 5, modsOn(opt(data, 'mods')));
    }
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
    case 'records': return recordsAnswer(base, opt(data, 'category'), modsOn(opt(data, 'mods')));
    case 'random': { const [a, b] = randomPair(); return a && b ? fightAnswer(base, a, b) : { private: 'No fight to pick right now.' }; }
    case 'build': return one('name', e => buildAnswer(base, e));
    case 'growth': return one('name', e => growthAnswer(base, e));
    case 'tournament': return tournamentAnswer(base, data);
    case 'whichdino': return whichdinoAnswer(data);
    case 'modpack': { const p = findPack(opt(data, 'name')); return p ? modpackAnswer(base, p) : { private: `I couldn't find a mod pack called ${shown(opt(data, 'name'))}. Start typing its name and pick it from the list.` }; }
    case 'guide': { const g = findGuide(opt(data, 'topic')); return g ? guideAnswer(g) : { private: `I couldn't find a guide about ${shown(opt(data, 'topic'))}. Start typing and pick one from the list.` }; }
    case 'help': return helpAnswer(appId);
    case 'map': return mapAnswer(data);
    case 'where': return whereAnswer(data);
    case 'travel': return travelAnswer(data);
    // (v30)
    case 'hit': {
      const ea = find(opt(data, 'attacker')), ed = find(opt(data, 'target'));
      if (!ea || !ed) return notFound(!ea ? opt(data, 'attacker') : opt(data, 'target'));
      return hitAnswer(base, ea, ed, { attack: opt(data, 'attack'), where: opt(data, 'where'), pose: opt(data, 'target_is'), sa: stageFor(data, 'attacker', 'attacker_stage'), sd: opt(data, 'target_stage') });
    }
    case 'vote': {
      const ea = find(opt(data, 'first')), eb = find(opt(data, 'second'));
      if (!ea || !eb) return notFound(!ea ? opt(data, 'first') : opt(data, 'second'));
      return voteAnswer(base, ea, eb, opt(data, 'hours'));
    }
    case 'guess': return guessStart(modsOn(opt(data, 'mods')));
    case 'upcoming': return upcomingAnswer(opt(data, 'item'));
    case 'ai': return aiAnswer();
    case 'fish': return fishAnswer(opt(data, 'fish'));
    case 'nest': return one('dino', e => nestAnswer(base, e, opt(data, 'map')));
    case 'search': return searchAnswer(base, opt(data, 'query'));
    case 'howto': return howtoAnswer(opt(data, 'question'));
    case 'main': return mainAnswer(it);
    case 'settings': return settingsAnswer(it);
    case 'servermods': return servermodsAnswer(it);
    case 'quest': return questAnswer(opt(data, 'name'), opt(data, 'map'));
    case 'trivia': return triviaStart();
    case 'scores': return scoresAnswer(it);
    case 'alerts': return alertsAnswer(it, appId);
  }
  return { private: 'Unknown command.' };
}
// a button or menu under an answer. The answer shows just to the person who used it, with a Post in channel button
// (dx:p:<key>) that shows that same answer to everyone. <key> re-creates the exact answer: g/c/b:<h> (growth,
// counters, build), f:<a>:<b>:<stage a>:<stage b>:<how many a>:<how many b>[:<attack a>:<attack b>] (a fight),
// fm:<a>,<b>,<c>[,<d>]:<stage you>:<stage them>:<how many you>:<how many them>[:<attack>] (v30: a fight with 3 or 4
// dinosaurs), mc:<pack> (server config). (v30) The guessing game's buttons (dx:gx:...) change the game itself.
const num = (v, lo, hi, d) => { const n = parseInt(v, 10); return n >= lo && n <= hi ? n : d; };
async function componentWork(base, p, values) {
  const gone = { r: { private: 'That dinosaur is no longer listed. Run the command again.' } };
  if (p[0] === 'mc') {
    const pk = L.modPacks().find(x => x.s === p[1]);
    return pk ? { r: await modConfigAnswer(base, pk), key: 'mc:' + pk.s } : { r: { private: 'That mod pack is no longer listed. Run /modpack again.' } };
  }
  if (p[0] === 'sm' || p[0] === 'fm') {
    // (v30) 3 or 4 dinosaurs: dx:sm:<list>:<n you>:<n them>[:<attack>] takes the stage from the menu
    const es = String(p[1] || '').split(',').map(h => L.byH(h));
    if (es.length < 3 || es.length > 4 || es.some(e => !e)) return gone;
    let o;
    if (p[0] === 'sm') { const g = num((values || [])[0], 1, 5, 5); o = { ga: g, gb: g, na: num(p[2], 1, 10, 1), nb: num(p[3], 1, 10, 1), aa: atkUnkey(p[4]), fc: fcUnkey(p[5]) }; }
    else o = { ga: num(p[2], 1, 5, 5), gb: num(p[3], 1, 5, 5), na: num(p[4], 1, 10, 1), nb: num(p[5], 1, 10, 1), aa: atkUnkey(p[6]), fc: fcUnkey(p[7]) };
    // (v35) the Fight conditions ride along at the end
    const fk = fcKey(o.fc);
    return { r: await fightAnswer(base, es[0], es[1], o, es.slice(2)), key: `fm:${es.map(e => e.h).join(',')}:${o.ga}:${o.gb}:${o.na}:${o.nb}${o.aa || fk ? ':' + atkKey(o.aa) : ''}${fk ? ':' + fk : ''}` };
  }
  // (v34) group fights: dx:gs:<list>:<counts>:<sides> takes the stage from the menu; gf:...:<stage> re-creates it
  if (p[0] === 'gs' || p[0] === 'gf') {
    const es = String(p[1] || '').split(',').map(h => L.byH(h)), ns = String(p[2] || '').split(',').map(x => num(x, 1, 10, 1)), t = String(p[3] || '');
    if (es.length < 3 || es.length > 4 || es.some(e => !e) || ns.length !== es.length || t.length !== es.length || !/^1[12]+$/.test(t) || !t.includes('2')) return gone;
    const g = p[0] === 'gs' ? num((values || [])[0], 1, 5, 5) : num(p[4], 1, 5, 5);
    // (v35) the Fight conditions: dx:gs:...:<conditions>, gf:...:<stage>:<conditions>
    const fc = fcUnkey(p[0] === 'gs' ? p[4] : p[5]), fk = fcKey(fc);
    return { r: await groupFight(base, es, ns, t, g, g, null, null, fc), key: `gf:${es.map(e => e.h).join(',')}:${ns.join(',')}:${t}:${g}${fk ? ':' + fk : ''}` };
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
    // dx:sw:<a>:<b>:<stage a>:<stage b>:<n a>:<n b>[:<attack a>:<attack b>] swaps sides;
    // dx:st:<a>:<b>:<n a>:<n b>[:<attack a>:<attack b>] takes the stage from the menu
    // (v35) and, last, the Fight conditions (fcKey); Swap sides swaps them too
    if (p[0] === 'sw') { A = eb; B = e; o = { ga: num(p[4], 1, 5, 5), gb: num(p[3], 1, 5, 5), na: num(p[6], 1, 10, 1), nb: num(p[5], 1, 10, 1), aa: atkUnkey(p[8]), ab: atkUnkey(p[7]), fc: fcSwap(fcUnkey(p[9])) }; }
    else if (p[0] === 'st') { const g = num((values || [])[0], 1, 5, 5); o = { ga: g, gb: g, na: num(p[3], 1, 10, 1), nb: num(p[4], 1, 10, 1), aa: atkUnkey(p[5]), ab: atkUnkey(p[6]), fc: fcUnkey(p[7]) }; }
    else o = { ga: num(p[3], 1, 5, 5), gb: num(p[4], 1, 5, 5), na: num(p[5], 1, 10, 1), nb: num(p[6], 1, 10, 1), aa: atkUnkey(p[7]), ab: atkUnkey(p[8]), fc: fcUnkey(p[9]) };
    const fk = fcKey(o.fc);
    const ak = o.aa || o.ab || fk ? `:${atkKey(o.aa)}:${atkKey(o.ab)}${fk ? ':' + fk : ''}` : '';
    return { r: await fightAnswer(base, A, B, o), key: `f:${A.h}:${B.h}:${o.ga}:${o.gb}:${o.na}:${o.nb}${ak}` };
  }
  return { r: { private: 'This button is from an older version of Dinodex. Run the command again.' } };
}
const isPost = it => /^dx:p:/.test(String(((it && it.data) || {}).custom_id || ''));
// what pressing a button or picking from a menu does. Most answers show just to the person who pressed, with a
// Post in channel button; (v30) the guessing game's buttons change the game for everyone (update), open the guess
// window (modal) or start a new game in the channel (data)
async function component(it, base) {
  const data = it.data || {};
  const parts = String(data.custom_id || '').split(':');
  if (parts[0] !== 'dx') return { private: 'This button is from an older version of Dinodex. Run the command again.' };
  if (parts[1] === 'gx') return guessComponent(base, it, parts.slice(2));
  if (parts[1] === 'tv') return triviaComponent(it, parts.slice(2));
  const post = parts[1] === 'p';
  const { r, key } = await componentWork(base, parts.slice(post ? 2 : 1), data.values);
  if (!r.data) return r;
  if (post) return { data: r.data };
  const rows = (r.data.components || []).slice(0, 4);
  const id = key ? 'dx:p:' + key : '';
  const postRow = id && id.length <= 100 ? [{ type: 1, components: [{ type: 2, style: 1, label: 'Post in channel', custom_id: id }] }] : [];
  return { privateData: Object.assign({}, r.data, { components: rows.concat(postRow) }) };
}
// (v30) a window someone filled in: the guessing game's guess (dx:gm:...) or a server's mod list (dx:sv)
function modalValues(data) {
  const out = {};
  const walk = list => { for (const c of list || []) { if (!c) continue; if (c.custom_id && typeof c.value === 'string') out[c.custom_id] = c.value; if (c.component) walk([c.component]); walk(c.components); } };
  walk(data && data.components);
  return out;
}
async function modal(it, base) {
  const data = it.data || {}, v = modalValues(data);
  const parts = String(data.custom_id || '').split(':');
  if (parts[0] === 'dx' && parts[1] === 'gm') return guessSubmit(base, it, parts.slice(2), v.guess);
  if (parts[0] === 'dx' && parts[1] === 'sv') return serverModsSave(it, base, v.list);
  return { private: 'This window is from an older version of Dinodex. Run the command again.' };
}
module.exports = { questWhere, plainPlace, COMMANDS, MESSAGE_COMMANDS, COMMAND_LIST, LOOKUP, ADD_SERVER, ADD_ACCOUNT, autocomplete, run, component, modal, isPost, shown, namesIn, quizPick, REC_CATS,
  alertTargets, alertDrop, alertsOn, alertsStateOk, ALERTS_URL, ALERTS_KEY, ALERTS_REDIRECT, triviaQuestion,
  postDraft, headProof, guessHints, seal, unseal, rankSections, modalValues, HIT_ZONES, HIT_POSES };
