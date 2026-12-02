// Discord bot for potdinos.com: /dino, /fight and /update slash commands, answered from the site's own data.
// One-time setup (steps are in the launch guide):
//   1. Create an application at https://discord.com/developers/applications.
//   2. In Vercel: Settings > Environment Variables, add DISCORD_APP_ID, DISCORD_PUBLIC_KEY and DISCORD_BOT_TOKEN,
//      then redeploy.
//   3. In the Discord application: set Interactions Endpoint URL to https://potdinos.com/api/discord and save.
//   4. Open https://potdinos.com/api/discord?setup=1 once: it registers the commands and gives the invite link.
const crypto = require('crypto');
const L = require('./_lib.js');
const { Fight, NAME, ORIGIN, fmtNum } = L;

const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex');
// settings from Vercel, without the spaces or line breaks a copy and paste can bring along
const ENV = k => String(process.env[k] || '').trim();
function verify(headers, raw, keyIn) {
  const sig = String(headers['x-signature-ed25519'] || '').trim(), ts = String(headers['x-signature-timestamp'] || ''), key = String(keyIn || ENV('DISCORD_PUBLIC_KEY')).trim();
  if (!raw || !ts || !/^[0-9a-f]{64}$/i.test(key) || !/^[0-9a-f]{128}$/i.test(sig)) return false;
  try {
    const pub = crypto.createPublicKey({ key: Buffer.concat([ED25519_SPKI, Buffer.from(key, 'hex')]), format: 'der', type: 'spki' });
    return crypto.verify(null, Buffer.concat([Buffer.from(ts, 'utf8'), raw]), pub, Buffer.from(sig, 'hex'));
  } catch (e) { return false; }
}
// JSON written the ways servers commonly write it: compact or with a space after , and :, and with characters
// beyond ASCII either as they are or as \u escapes
function jsonText(v, spaced, ascii) {
  const str = x => { const o = JSON.stringify(x); return ascii ? o.replace(/[\u0080-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) : o; };
  if (v === null || typeof v !== 'object') return typeof v === 'string' ? str(v) : JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(x => jsonText(x, spaced, ascii)).join(spaced ? ', ' : ',') + ']';
  return '{' + Object.keys(v).filter(k => v[k] !== undefined).map(k => str(k) + (spaced ? ': ' : ':') + jsonText(v[k], spaced, ascii)).join(spaced ? ', ' : ',') + '}';
}
// The request body exactly as Discord sent it, which the signature covers. Vercel's Node.js helpers can read the
// stream before this code runs and keep only the parsed JSON in req.body (reading the stream then never ends);
// in that case the original text is rebuilt in the usual ways and the check accepts whichever one matches the
// signature. A forged request matches none of them.
function bodyCandidates(req) {
  const parsed = () => {
    let b;
    try { b = req.body; } catch (e) { b = undefined; }
    if (b == null) return [];
    if (Buffer.isBuffer(b)) return [b];
    if (typeof b === 'string') return [Buffer.from(b, 'utf8')];
    const out = [];
    for (const spaced of [false, true]) for (const ascii of [false, true]) {
      const t = jsonText(b, spaced, ascii);
      if (!out.includes(t)) out.push(t);
    }
    return out.map(t => Buffer.from(t, 'utf8'));
  };
  if (Buffer.isBuffer(req.rawBody)) return Promise.resolve([req.rawBody]);   // from the web handler below: the exact bytes
  if (req.readableEnded) return Promise.resolve(parsed());
  return new Promise(resolve => {
    const chunks = [];
    let done = false;
    const finish = raw => {
      if (done) return;
      done = true; clearTimeout(timer);
      resolve(raw && raw.length ? [raw] : parsed());
    };
    const timer = setTimeout(() => finish(null), 1200);   // Discord waits 3 seconds for an answer
    req.on('data', c => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on('end', () => finish(Buffer.concat(chunks)));
    req.on('error', () => finish(null));
  });
}
const VERSION = 'v20';
// The app as Discord describes it, looked up with the bot token: its public key settles which key signs the
// requests, even if DISCORD_PUBLIC_KEY in Vercel was copied from somewhere else.
const APP = { at: 0, info: null, err: '' };
async function discordApp(maxAge, ms) {
  const token = ENV('DISCORD_BOT_TOKEN');
  if (!token) { APP.err = 'no bot token'; return null; }
  if (APP.info && Date.now() - APP.at < maxAge) return APP.info;
  try {
    const r = await fetch('https://discord.com/api/v10/applications/@me', { headers: { Authorization: `Bot ${token}`, 'User-Agent': 'DiscordBot (https://potdinos.com, 1)' }, signal: AbortSignal.timeout(ms) });
    if (!r.ok) { APP.err = r.status === 401 ? 'Discord rejected the bot token (401)' : `Discord answered ${r.status}`; return null; }
    const j = await r.json();
    APP.info = { id: String(j.id || ''), name: String(j.name || ''), key: String(j.verify_key || '').trim(), url: String(j.interactions_endpoint_url || '') };
    APP.at = Date.now(); APP.err = '';
    return APP.info;
  } catch (e) { APP.err = 'could not reach Discord'; return null; }
}
// what happened to the last requests that reached this copy of the bot (newest first); also in Vercel's logs
const RECENT = [];
const ST = { at: 0, target: '', val: null }, SETUP = { at: 0 };   // last self-test and last setup, to keep both cheap
let served = 0;
const clock = () => { try { return new Date().toLocaleTimeString('en-US', { timeZone: 'America/New_York' }) + ' ET'; } catch (e) { return new Date().toISOString().slice(11, 19) + ' UTC'; } };
function note(entry, selfTest) {
  console.log('discord ' + JSON.stringify(Object.assign({ selfTest: !!selfTest }, entry)));
  if (selfTest) return;
  RECENT.unshift(Object.assign({ at: clock() }, entry));
  if (RECENT.length > 8) RECENT.length = 8;
}
// The status page's self-test: the bot sends its own address the two requests Discord sends when the endpoint is
// saved (a signed check and a fake), through the same public address, redirects and firewall Discord goes through.
// The test key is made from the bot token, so only this bot can sign with it, and it only ever answers the check.
function testKey() {
  const token = ENV('DISCORD_BOT_TOKEN');
  if (!token) return null;
  const seed = crypto.createHmac('sha256', token).update('potdinos self-test').digest();
  const priv = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' });
  return { priv, pub: crypto.createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex') };
}
async function selfTest(url) {
  const k = testKey();
  const body = JSON.stringify({ type: 1, id: 'self-test', application_id: ENV('DISCORD_APP_ID'), version: 1 });
  const ts = String(Math.floor(Date.now() / 1000));
  const run = async sig => {
    const t0 = Date.now();
    try {
      const r = await fetch(url, { method: 'POST', redirect: 'manual', body, signal: AbortSignal.timeout(4000), headers: {
        'Content-Type': 'application/json', 'User-Agent': 'Discord-Interactions/1.0 (+https://discord.com)',
        'X-Signature-Ed25519': sig, 'X-Signature-Timestamp': ts, 'X-Dinodex-Self-Test': '1' } });
      const text = (await r.text()).replace(/\s+/g, ' ').trim();
      return { status: r.status, type: r.headers.get('content-type') || '', location: r.headers.get('location') || '', text, ms: Date.now() - t0 };
    } catch (e) { return { error: e && e.name === 'TimeoutError' ? 'no answer within 4 seconds' : `couldn't connect (${String((e && e.cause && e.cause.code) || (e && e.message) || e).slice(0, 60)})`, ms: Date.now() - t0 }; }
  };
  const [signed, fake] = await Promise.all([
    k ? run(crypto.sign(null, Buffer.from(ts + body), k.priv).toString('hex')) : Promise.resolve(null),
    run('0'.repeat(128))]);
  return { url, signed, fake };
}
function statusHtml(head, tone, verdict, sections) {
  const e = L.esc;
  const mark = l => /PROBLEM|DOESN'T|missing|should be|Couldn't|didn't match|rejected/.test(l) ? 'bad' : /: OK|: matches|: set$|200: Discord's check/.test(l) ? 'good' : '';
  const list = lines => `<ul>${lines.map(l => `<li class="${mark(l)}">${e(l)}</li>`).join('')}</ul>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Dinodex Discord bot status</title><style>
:root{--bg:#eef1ec;--surface:#fbfcfa;--ink:#17201b;--ink-2:#4b5952;--line:#ccd6ce;--accent:#9a5b0c;--good:#2c7a4b;--bad:#b3381f;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#0d1411;--surface:#141d19;--ink:#e5ece7;--ink-2:#9db0a6;--line:#2a3832;--accent:#f0b04a;--good:#6ccf93;--bad:#ff7f63}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:20px 16px 40px}
main{max-width:640px;margin:0 auto}h1{font-size:1.35rem;margin:0}.sub{color:var(--ink-2);margin:2px 0 18px;font-size:.9rem}
h2{font-size:.78rem;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-2);margin:22px 0 6px}
.todo{background:var(--surface);border:1px solid var(--line);border-left:5px solid var(--accent);border-radius:12px;padding:12px 16px}
.todo.good{border-left-color:var(--good)}.todo.bad{border-left-color:var(--bad)}.todo h2{margin:0 0 4px}
p{margin:0;overflow-wrap:anywhere}ul{list-style:none;margin:0;padding:0;background:var(--surface);border:1px solid var(--line);border-radius:12px}
li{padding:9px 14px;border-top:1px solid var(--line);overflow-wrap:anywhere}li:first-child{border-top:0}
li.good::before{content:"\\2713\\00a0";color:var(--good);font-weight:700}li.bad{color:var(--bad)}li.bad::before{content:"\\2717\\00a0";font-weight:700}
.note{color:var(--ink-2);font-size:.85rem;margin:-2px 0 8px}.foot{color:var(--ink-2);font-size:.85rem;margin-top:18px}
</style></head><body><main>
<h1>Dinodex Discord bot</h1><p class="sub">potdinos.com/api/discord · ${e(head)}</p>
<section class="todo ${tone}"><h2>What to do</h2><p>${e(verdict)}</p></section>
${sections.map(([t, note, lines]) => `<h2>${e(t)}</h2>${note ? `<p class="note">${e(note[0].toUpperCase() + note.slice(1))}.</p>` : ''}${list(lines)}`).join('\n')}
<p class="foot">Reload this page after pressing Save Changes in Discord. Nothing secret is shown here.</p>
</main></body></html>`;
}
const isPong = r => r && r.status === 200 && /application\/json/i.test(r.type) && r.text.replace(/\s/g, '') === '{"type":1}';
function describe(r, want) {
  if (!r) return 'skipped (no bot token)';
  if (r.error) return `PROBLEM: ${r.error}`;
  const ok = want === 200 ? isPong(r) : r.status === 401;
  const what = r.location ? `${r.status}, sent on to ${r.location}` : `${r.status}${r.text ? ` "${r.text.slice(0, 60)}${r.text.length > 60 ? '…' : ''}"` : ''}`;
  return `${ok ? 'OK' : 'PROBLEM'} (${what}, ${r.ms} ms)`;
}
const send = (res, code, obj) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(obj)); };
// Guards against trolling: no answer ever pings anyone (users, roles, @everyone or @here); what someone types is
// only ever shown back to them, as code so nothing in it formats, links or pings; and one person or one channel
// can't flood the chat with answers.
const NO_PINGS = { parse: [] };
const reply = (res, data) => send(res, 200, { type: 4, data: Object.assign({ allowed_mentions: NO_PINGS }, data) });
const privately = (res, content) => reply(res, { content, flags: 64 });   // only the person who typed the command sees it
const shown = s => {
  const t = String(s == null ? '' : s).replace(/[`\\]/g, '').replace(/\s+/g, ' ').trim();
  return t ? '`' + (t.length > 40 ? t.slice(0, 40) + '…' : t) + '`' : 'that';
};
const HITS = new Map();
const LIMITS = { user: [5, 30 * 1000], channel: [30, 60 * 1000] };   // answers per person per 30 s, per channel per minute
function slowDown(it) {
  const now = Date.now();
  const user = 'u' + ((it.member && it.member.user && it.member.user.id) || (it.user && it.user.id) || '?');
  const chan = 'c' + (it.channel_id || (it.channel && it.channel.id) || '?');
  const recent = (k, ms) => (HITS.get(k) || []).filter(t => now - t < ms);
  const u = recent(user, LIMITS.user[1]), c = recent(chan, LIMITS.channel[1]);
  if (u.length >= LIMITS.user[0]) return { who: 'you', wait: Math.ceil((LIMITS.user[1] - (now - u[0])) / 1000) };
  if (c.length >= LIMITS.channel[0]) return { who: 'channel', wait: Math.ceil((LIMITS.channel[1] - (now - c[0])) / 1000) };
  u.push(now); c.push(now); HITS.set(user, u); HITS.set(chan, c);
  if (HITS.size > 2000) for (const [k, v] of HITS) if (!v.length || now - v[v.length - 1] > 60 * 1000) HITS.delete(k);
  return null;
}

const DINO_OPT = (name, description) => ({ type: 3, name, description, required: true, autocomplete: true });
const STAGE_OPT = name => ({ type: 4, name, description: 'Growth stage (default Adult)', required: false, choices: L.STAGES.map((s, i) => ({ name: s, value: i + 1 })) });
const COUNT_OPT = name => ({ type: 4, name, description: 'How many of them (1 to 10, default 1)', required: false, min_value: 1, max_value: 10 });
const COMMANDS = [
  { name: 'dino', description: 'Stats for a Path of Titans dinosaur from potdinos.com', options: [DINO_OPT('name', 'Dinosaur name')] },
  { name: 'fight', description: 'Who wins a fight between two dinosaurs (potdinos.com fight matchup)', options: [
    DINO_OPT('you', 'The dinosaur you play'), DINO_OPT('them', 'The dinosaur you fight'),
    STAGE_OPT('your_stage'), STAGE_OPT('their_stage'), COUNT_OPT('how_many_of_you'), COUNT_OPT('how_many_of_them')] },
  { name: 'update', description: 'The latest Path of Titans update on potdinos.com' },
];

const COLORS = { carnivore: 0xc0392b, herbivore: 0x2f8a4f };
// names players use in chat
const NICK = { rex: 'tyrannosaurus', trex: 'tyrannosaurus', 't-rex': 'tyrannosaurus', titan: 'tyrannotitan', ano: 'anodontosaurus', dasp: 'daspletosaurus', iggy: 'iguanodon',
  spino: 'spinosaurus', sucho: 'suchomimus', sarco: 'sarcosuchus', stego: 'stegosaurus', pachy: 'pachycephalosaurus', deino: 'deinonychus', allo: 'allosaurus',
  cerato: 'ceratosaurus', kai: 'kaiwhekea', thal: 'thalassodromeus', thalasso: 'thalassodromeus', hatz: 'hatzegopteryx', laten: 'latenivenatrix', micro: 'microraptor',
  rhamph: 'rhamphorhynchus', rhampho: 'rhamphorhynchus', eotri: 'eotriceratops', lambe: 'lambeosaurus', kentro: 'kentrosaurus', mira: 'miragaia', amarga: 'amargasaurus',
  bars: 'barsboldia', concav: 'concavenator', metri: 'metriacanthosaurus', pycno: 'pycnonemosaurus', struthi: 'struthiomimus', styraco: 'styracosaurus', tylo: 'tylosaurus',
  leeds: 'leedsichthys', eurhino: 'eurhinosaurus', alberta: 'albertaceratops', alio: 'alioramus', achillo: 'achillobator', campto: 'camptosaurus', deinoch: 'deinocheirus', mega: 'megalania' };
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
    title: c.n, url: `${ORIGIN}/dinosaurs/${c.h}`, color: COLORS[c.d] || 0x9a5b0c,
    description: `${L.dietName(c.d)} · ${L.dietName(L.HAB[c.hab] || c.hab)} · ${c.mod ? `${c.mod.pack || c.mod.name} mod (v${c.mod.v})` : 'Official'} · ${L.abilityCount(c)} abilities`,
    fields, thumbnail: icon ? { url: icon } : undefined, footer: { text: `${NAME} · game data via Potservers` },
  };
}
async function fightEmbed(base, data) {
  const ea = find(opt(data, 'you')), eb = find(opt(data, 'them'));
  if (!ea || !eb) return { missing: !ea ? opt(data, 'you') : opt(data, 'them') };
  const [A, B] = await Promise.all([L.full(base, ea.h), L.full(base, eb.h)]);
  const [uA, uB] = await Promise.all([
    L.fighter(A, { stage: opt(data, 'your_stage'), count: opt(data, 'how_many_of_you') }),
    L.fighter(B, { stage: opt(data, 'their_stage'), count: opt(data, 'how_many_of_them') }),
  ]);
  const R = Fight.sim(uA, uA.count, uB, uB.count);
  const uses = (U, u) => U.atk.filter(a => u[a.id]).sort((p, q) => u[q.id] - u[p.id]).map(a => `${a.name} ×${u[a.id]}`).join(', ') || 'none';
  const lines = [`**${L.verdict(R, uA, uB)}.**`, `Your attacks: ${uses(uA, R.a.uses)}`, `Their attacks: ${uses(uB, R.b.uses)}`];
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
  return { embeds: [{ title: `${L.who(uA)} vs ${L.who(uB)}`, url, color: R.winner === 'a' ? COLORS.herbivore : R.winner === 'b' ? COLORS.carnivore : 0x9a5b0c,
    description: lines.join('\n') + `\n\n[Full breakdown, growth stages and fight log](${url})`,
    footer: { text: 'On paper: body hits, all attacks; bleed damage, buffs and skill not counted' } }] };
}

const handler = async (req, res) => {
  const base = L.selfBase(req), cold = served++ === 0;
  if (req.method === 'GET') {
    const u = new URL(req.url, 'http://x');
    if (u.searchParams.get('setup') === '1') {
      const app = ENV('DISCORD_APP_ID'), token = ENV('DISCORD_BOT_TOKEN');
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      if (!app || !token) { res.statusCode = 400; return res.end('Add DISCORD_APP_ID, DISCORD_PUBLIC_KEY and DISCORD_BOT_TOKEN in Vercel (Settings > Environment Variables), redeploy, then open this page again.'); }
      const invite = `Add the bot to a server with this link:\nhttps://discord.com/oauth2/authorize?client_id=${app}&scope=applications.commands`;
      // anyone can open this address, so it talks to Discord at most once a minute
      if (Date.now() - SETUP.at < 60 * 1000) { res.statusCode = 200; return res.end(`Done a moment ago: /dino, /fight and /update are registered.\n\n${invite}`); }
      SETUP.at = Date.now();
      try {
        const r = await fetch(`https://discord.com/api/v10/applications/${encodeURIComponent(app)}/commands`, {
          method: 'PUT', headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'DiscordBot (https://potdinos.com, 1)' },
          body: JSON.stringify(COMMANDS), signal: AbortSignal.timeout(8000) });
        const txt = await r.text();
        res.statusCode = r.ok ? 200 : 502;
        if (!r.ok) SETUP.at = 0;
        return res.end(r.ok
          ? `Done: /dino, /fight and /update are registered (new commands can take a minute to appear).\n\n${invite}`
          : `Discord said ${r.status}: ${txt.slice(0, 400)}`);
      } catch (e) { SETUP.at = 0; res.statusCode = 502; return res.end('Could not reach Discord. Try again in a minute.'); }
    }
    // the status page: the three settings (without showing them), Discord's own view of the app, a self-test and
    // the last requests Discord sent
    const key = ENV('DISCORD_PUBLIC_KEY'), app = ENV('DISCORD_APP_ID'), tok = ENV('DISCORD_BOT_TOKEN');
    const keyOk = /^[0-9a-f]{64}$/i.test(key), appOk = /^\d{15,22}$/.test(app);
    const keyTxt = !key ? 'DISCORD_PUBLIC_KEY: missing' : keyOk ? 'DISCORD_PUBLIC_KEY: OK'
      : `DISCORD_PUBLIC_KEY: set, but it should be the 64-character Public Key from General Information (this one has ${key.length} characters)`;
    const appTxt = !app ? 'DISCORD_APP_ID: missing' : appOk ? 'DISCORD_APP_ID: OK' : 'DISCORD_APP_ID: set, but it should be the Application ID (digits only)';
    const tokTxt = tok ? 'DISCORD_BOT_TOKEN: set' : 'DISCORD_BOT_TOKEN: missing';
    // the self-test uses the address Discord should be given, whichever address this page was opened at
    const target = `${process.env.PREVIEW_BASE ? base : ORIGIN}/api/discord`;
    const fresh = !(ST.val && ST.target === target && Date.now() - ST.at < 30 * 1000);
    const [info, st] = await Promise.all([discordApp(30 * 1000, 2500), fresh ? selfTest(target) : ST.val]);
    if (fresh) Object.assign(ST, { at: Date.now(), target, val: st });
    const keyMatch = !!(info && info.key && info.key.toLowerCase() === key.toLowerCase());
    const dc = !info ? [`Couldn't ask Discord: ${APP.err || 'no answer'}`] : [
      `App: "${info.name}" (${info.id})`,
      !info.key ? 'Public Key: Discord did not say' : keyMatch ? 'Public Key: matches DISCORD_PUBLIC_KEY'
        : "Public Key: DOESN'T match DISCORD_PUBLIC_KEY (the bot now uses the app's own key from Discord)",
      info.id === app ? 'Application ID: matches DISCORD_APP_ID' : "Application ID: DOESN'T match DISCORD_APP_ID",
      `Interactions Endpoint URL saved in Discord: ${info.url || '(none yet)'}`];
    const recent = RECENT.length ? RECENT.map(r => `${r.at} · ${r.result}${r.via !== 'web handler' ? ` [${r.via}]` : ''}${r.cold ? ' [bot was starting up]' : ''}`)
      : ['(none yet on this copy of the bot)'];
    const pongAt = (RECENT.find(r => /^200: Discord's check/.test(r.result)) || {}).at;
    const sent = st.signed && st.signed.location;
    const [tone, verdict] =
      !keyOk || !appOk || !tok ? ['bad', 'Fix the settings marked below in Vercel (Settings > Environment Variables), then redeploy.']
      : !info && /401/.test(APP.err) ? ['bad', "Discord doesn't accept DISCORD_BOT_TOKEN. On the Bot page press Reset Token, paste the new token into DISCORD_BOT_TOKEN in Vercel, then redeploy."]
      : info && info.id !== app ? ['bad', `DISCORD_APP_ID isn't this app's ID. Copy Application ID from General Information of "${info.name}" into Vercel, then redeploy.`]
      : sent ? ['bad', `PROBLEM: ${target} sends requests on to ${sent}, and Discord doesn't follow that. In Discord, use the address it ends up at.`]
      : st.signed && !isPong(st.signed) ? ['bad', `PROBLEM: the bot's own test didn't get the right answer (${describe(st.signed, 200)}). Something in front of the bot is answering, such as a Vercel Firewall rule or bot protection: check Vercel > your project > Firewall.`]
      : st.fake && st.fake.status !== 401 ? ['bad', `PROBLEM: a fake request wasn't refused (${describe(st.fake, 401)}).`]
      : info && info.key && !keyMatch ? ['warn', "DISCORD_PUBLIC_KEY in Vercel isn't this app's Public Key, which is why Discord couldn't verify the address. The bot now reads the right key from Discord itself, so press Save Changes in Discord again. (Later, to tidy up, copy Public Key from General Information into DISCORD_PUBLIC_KEY in Vercel.)"]
      : pongAt ? ['good', `Discord's check reached the bot at ${pongAt} and got the right answer. If Discord still showed an error then, press Save Changes once more (the first try can be slow while Vercel starts the bot).`]
      : RECENT.length ? ['bad', `Discord's requests arrive, but none was signed with this app's key. Make sure you're saving the address in the app "${info ? info.name : '?'}", the one the bot token belongs to.`]
      : ['good', `This end is ready: the bot passes both checks Discord makes. In Discord, set Interactions Endpoint URL to exactly ${ORIGIN}/api/discord and press Save Changes, then reload this page: Discord's attempt shows up under "Recent requests from Discord". (If it doesn't, Vercel may have used another copy of the bot: Vercel > your project > Logs lists every request.)`];
    const head = `code ${VERSION}, ${'rawBody' in req ? 'web handler' : 'classic handler'}`;
    const sections = [
      ['Settings in Vercel', '', [keyTxt, appTxt, tokTxt]],
      ["Discord's view", 'asked with the bot token', dc],
      ['Self-test', `the bot just sent ${target} the two requests Discord sends when you press Save Changes`, [`Signed check: ${describe(st.signed, 200)}`, `Fake check: ${describe(st.fake, 401)}`]],
      ['Recent requests from Discord', 'newest first', recent],
    ];
    res.statusCode = 200; res.setHeader('Cache-Control', 'no-store');
    if (u.searchParams.get('format') !== 'text' && /text\/html/i.test(String(req.headers.accept || ''))) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end(statusHtml(head, tone, verdict, sections));
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.end([`Path of Titans Dinodex Discord bot (${head}). Discord sends its commands here.`, `WHAT TO DO\n${verdict}`]
      .concat(sections.map(([t, note, lines]) => `${t.toUpperCase()}${note ? ` (${note})` : ''}\n${lines.join('\n')}`)).join('\n\n'));
  }
  if (req.method !== 'POST') { res.statusCode = 405; return res.end(); }
  const via = Buffer.isBuffer(req.rawBody) ? 'web handler' : req.readableEnded ? 'parsed body' : 'stream';
  const self = req.headers['x-dinodex-self-test'] === '1';
  const cands = await bodyCandidates(req);
  let raw = cands.find(b => verify(req.headers, b)), keyFrom = 'DISCORD_PUBLIC_KEY';
  if (!raw && self) {
    const k = testKey();
    if (k) { raw = cands.find(b => verify(req.headers, b, k.pub)); if (raw) keyFrom = 'the self-test key'; }
  } else if (!raw && req.headers['x-signature-ed25519']) {
    // not signed with the key in Vercel: try the app's own key from Discord (a forged request fails both)
    const info = await discordApp(10 * 60 * 1000, 1500);
    if (info && info.key && info.key.toLowerCase() !== ENV('DISCORD_PUBLIC_KEY').toLowerCase()) {
      raw = cands.find(b => verify(req.headers, b, info.key));
      if (raw) keyFrom = "the app's key from Discord";
    }
  }
  if (!raw) {
    const signed = req.headers['x-signature-ed25519'] && req.headers['x-signature-timestamp'];
    note({ via, cold, bytes: cands[0] ? cands[0].length : 0, result: signed ? "401: signature didn't match (normal for the fake one Discord sends on purpose)" : '401: no signature' }, self);
    res.statusCode = 401; return res.end('invalid request signature');
  }
  let it;
  try { it = JSON.parse(raw.toString('utf8')); } catch (e) { note({ via, cold, result: '400: not JSON' }, self); return send(res, 400, { error: 'bad json' }); }
  if (keyFrom === 'the self-test key' && it.type !== 1) { res.statusCode = 401; return res.end('invalid request signature'); }
  note({ via, cold, result: it.type === 1 ? `200: Discord's check, answered (signed with ${keyFrom})` : `200: type ${it.type} (signed with ${keyFrom})` }, self);
  if (it.type === 1) return send(res, 200, { type: 1 });   // Discord's PING when the endpoint is saved
  try {
    await L.site(base, false);
    if (it.type === 4) {   // autocomplete for dinosaur names
      const focused = ((it.data && it.data.options) || []).find(o => o.focused);
      return send(res, 200, { type: 8, data: { choices: suggest(focused && focused.value) } });
    }
    if (it.type === 2) {
      const name = it.data && it.data.name;
      const slow = slowDown(it);
      if (slow) return privately(res, slow.who === 'you' ? `You're going a bit fast. Try again in ${slow.wait} seconds.`
        : `Dinodex has answered a lot in this channel in the last minute. Try again in ${slow.wait} seconds.`);
      const notFound = q => privately(res, `I couldn't find ${shown(q)}. Start typing a dinosaur's name and pick one from the list.`);
      if (name === 'dino') {
        const e = find(opt(it.data, 'name'));
        if (!e) return notFound(opt(it.data, 'name'));
        return reply(res, { embeds: [await dinoEmbed(base, e)] });
      }
      if (name === 'fight') {
        const f = await fightEmbed(base, it.data);
        return 'missing' in f ? notFound(f.missing) : reply(res, f);
      }
      if (name === 'update') {
        const v = L.mem.version || {};
        const hot = v.hotfix && (!v.patch_date || (v.hotfix_date || '') >= v.patch_date);
        const title = hot ? v.hotfix : v.patch, date = hot ? v.hotfix_date : v.patch_date, url = hot ? v.hotfix_url : v.patch_url;
        return reply(res, { embeds: [{ title: `Latest update: ${title || 'unknown'}`, url: url || ORIGIN, color: 0x9a5b0c,
          description: `${date ? `Released ${fmtDate(date)}. ` : ''}Every changed number is on [potdinos.com/patch-history](${ORIGIN}/patch-history).`, footer: { text: NAME } }] });
      }
    }
    return privately(res, 'Unknown command.');
  } catch (e) {
    return privately(res, 'Something went wrong reading the data. Try again in a moment.');
  }
};
// On Vercel a module that exports GET or POST runs as a web handler: it gets a standard Request whose body nothing
// has read yet, so the signature is checked against the exact bytes Discord sent. (With the classic (req, res)
// export, Vercel's helpers read and parse the body first, and the bytes are gone.) The (req, res) handler is
// still the default export for local tests and other hosts.
async function webHandler(request) {
  const u = new URL(request.url);
  const headers = {};
  request.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  if (!headers.host) headers.host = u.host;
  const rawBody = request.method === 'POST' ? Buffer.from(await request.arrayBuffer()) : null;
  const req = { method: request.method, url: u.pathname + u.search, headers, rawBody };
  return new Promise(resolve => {
    const res = {
      statusCode: 200, h: {},
      setHeader(k, v) { this.h[k] = String(v); },
      end(b) { resolve(new Response(b == null || b === '' ? null : b, { status: this.statusCode, headers: this.h })); },
    };
    handler(req, res).catch(e => { console.error(e); resolve(new Response('Something went wrong.', { status: 500 })); });
  });
}
module.exports = handler;
module.exports.GET = webHandler;
module.exports.POST = webHandler;
module.exports.COMMANDS = COMMANDS;
module.exports._reset = () => { APP.info = null; APP.at = 0; APP.err = ''; RECENT.length = 0; HITS.clear(); ST.at = 0; ST.val = null; SETUP.at = 0; };   // for tests
module.exports.verify = verify;
