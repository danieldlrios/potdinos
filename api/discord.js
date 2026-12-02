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
function verify(headers, raw) {
  const sig = String(headers['x-signature-ed25519'] || '').trim(), ts = String(headers['x-signature-timestamp'] || ''), key = ENV('DISCORD_PUBLIC_KEY');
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
const send = (res, code, obj) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(obj)); };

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
  if (!ea || !eb) return { content: `I couldn't find ${!ea ? opt(data, 'you') : opt(data, 'them')}. Try the name as it appears on potdinos.com.` };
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
  const base = L.selfBase(req);
  if (req.method === 'GET') {
    const u = new URL(req.url, 'http://x');
    if (u.searchParams.get('setup') === '1') {
      const app = ENV('DISCORD_APP_ID'), token = ENV('DISCORD_BOT_TOKEN');
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      if (!app || !token) { res.statusCode = 400; return res.end('Add DISCORD_APP_ID, DISCORD_PUBLIC_KEY and DISCORD_BOT_TOKEN in Vercel (Settings > Environment Variables), redeploy, then open this page again.'); }
      try {
        const r = await fetch(`https://discord.com/api/v10/applications/${encodeURIComponent(app)}/commands`, {
          method: 'PUT', headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'DiscordBot (https://potdinos.com, 1)' },
          body: JSON.stringify(COMMANDS), signal: AbortSignal.timeout(8000) });
        const txt = await r.text();
        res.statusCode = r.ok ? 200 : 502;
        return res.end(r.ok
          ? `Done: /dino, /fight and /update are registered (new commands can take a minute to appear).\n\nAdd the bot to a server with this link:\nhttps://discord.com/oauth2/authorize?client_id=${app}&scope=applications.commands`
          : `Discord said ${r.status}: ${txt.slice(0, 400)}`);
      } catch (e) { res.statusCode = 502; return res.end('Could not reach Discord. Try again in a minute.'); }
    }
    // a quick check of the three settings, without showing them
    const key = ENV('DISCORD_PUBLIC_KEY'), app = ENV('DISCORD_APP_ID'), tok = ENV('DISCORD_BOT_TOKEN');
    const keyTxt = !key ? 'DISCORD_PUBLIC_KEY: missing' : /^[0-9a-f]{64}$/i.test(key) ? 'DISCORD_PUBLIC_KEY: OK'
      : `DISCORD_PUBLIC_KEY: set, but it should be the 64-character Public Key from General Information (this one has ${key.length} characters)`;
    const appTxt = !app ? 'DISCORD_APP_ID: missing' : /^\d{15,22}$/.test(app) ? 'DISCORD_APP_ID: OK' : 'DISCORD_APP_ID: set, but it should be the Application ID (digits only)';
    const tokTxt = tok ? 'DISCORD_BOT_TOKEN: set' : 'DISCORD_BOT_TOKEN: missing';
    res.statusCode = 200; res.setHeader('Content-Type', 'text/plain; charset=utf-8'); res.setHeader('Cache-Control', 'no-store');
    return res.end(`Path of Titans Dinodex Discord bot. Discord sends its commands here.\n\nSettings check:\n${keyTxt}\n${appTxt}\n${tokTxt}\n\nIf anything says missing, add it in Vercel (Settings > Environment Variables), then redeploy.`);
  }
  if (req.method !== 'POST') { res.statusCode = 405; return res.end(); }
  const raw = (await bodyCandidates(req)).find(b => verify(req.headers, b));
  if (!raw) { res.statusCode = 401; return res.end('invalid request signature'); }
  let it;
  try { it = JSON.parse(raw.toString('utf8')); } catch (e) { return send(res, 400, { error: 'bad json' }); }
  if (it.type === 1) return send(res, 200, { type: 1 });   // Discord's PING when the endpoint is saved
  try {
    await L.site(base, false);
    if (it.type === 4) {   // autocomplete for dinosaur names
      const focused = ((it.data && it.data.options) || []).find(o => o.focused);
      return send(res, 200, { type: 8, data: { choices: suggest(focused && focused.value) } });
    }
    if (it.type === 2) {
      const name = it.data && it.data.name;
      if (name === 'dino') {
        const e = find(opt(it.data, 'name'));
        if (!e) return send(res, 200, { type: 4, data: { content: `I couldn't find "${String(opt(it.data, 'name')).slice(0, 60)}". Try the name as it appears on potdinos.com.`, flags: 64 } });
        return send(res, 200, { type: 4, data: { embeds: [await dinoEmbed(base, e)] } });
      }
      if (name === 'fight') return send(res, 200, { type: 4, data: await fightEmbed(base, it.data) });
      if (name === 'update') {
        const v = L.mem.version || {};
        const hot = v.hotfix && (!v.patch_date || (v.hotfix_date || '') >= v.patch_date);
        const title = hot ? v.hotfix : v.patch, date = hot ? v.hotfix_date : v.patch_date, url = hot ? v.hotfix_url : v.patch_url;
        return send(res, 200, { type: 4, data: { embeds: [{ title: `Latest update: ${title || 'unknown'}`, url: url || ORIGIN, color: 0x9a5b0c,
          description: `${date ? `Released ${fmtDate(date)}. ` : ''}Every changed number is on [potdinos.com/patch-history](${ORIGIN}/patch-history).`, footer: { text: NAME } }] } });
      }
    }
    return send(res, 200, { type: 4, data: { content: 'Unknown command.', flags: 64 } });
  } catch (e) {
    return send(res, 200, { type: 4, data: { content: 'Something went wrong reading the data. Try again in a moment.', flags: 64 } });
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
module.exports.verify = verify;
