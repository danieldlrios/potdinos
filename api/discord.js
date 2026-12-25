// Discord bot for potdinos.com: 35 slash commands and the "Dinodex lookup" right-click command (the answers are in
// _bot.js), answered from the site's own data. This file checks Discord's signature, keeps the pace, answers in two
// steps when an answer is slow, and serves the setup and status pages. (v30) Answers go out as cards (_v2.js), saved
// choices come from a small database (_store.js, optional) and the owner can post updates to a channel (/postupdate).
// One-time setup (steps are in the launch guide):
//   1. Create an application at https://discord.com/developers/applications.
//   2. In Vercel: Settings > Environment Variables, add DISCORD_APP_ID, DISCORD_PUBLIC_KEY and DISCORD_BOT_TOKEN,
//      then redeploy.
//   3. In the Discord application: set Interactions Endpoint URL to https://potdinos.com/api/discord and save.
//   4. Open https://potdinos.com/api/discord?setup=1 once: it registers the commands and gives the invite links.
//      Open it again after an update that adds or changes commands. For "Add to my account", tick User Install in
//      the Developer Portal (Installation) first.
//   (v30, optional) 5. Saved choices (/main, /settings, /servermods): in Vercel, Storage (or Marketplace) > Upstash for
//      Redis > connect it to this project, then redeploy. 6. Update posts (/postupdate): in your announcement channel,
//      Edit Channel > Integrations > Webhooks > New Webhook > Copy Webhook URL, and add it in Vercel as
//      DINODEX_UPDATES_WEBHOOK, then redeploy. 7. DINODEX_CLASSIC=1 switches the cards back to the older embeds.
const crypto = require('crypto');
const L = require('./_lib.js');
const STORE = require('./_store.js');
const { toV2 } = require('./_v2.js');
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
const VERSION = 'v43';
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
    APP.info = { id: String(j.id || ''), name: String(j.name || ''), key: String(j.verify_key || '').trim(), url: String(j.interactions_endpoint_url || ''),
      types: Object.keys((j && j.integration_types_config) || {}).map(Number).filter(n => n === 0 || n === 1),
      // Discord's own approximate install counts (v27)
      guilds: Number.isFinite(j.approximate_guild_count) ? j.approximate_guild_count : null,
      users: Number.isFinite(j.approximate_user_install_count) ? j.approximate_user_install_count : null,
      // (v30) who may use /postupdate: the app's owner (or its team's owner)
      owner: String((j.team && j.team.owner_user_id) || (j.owner && j.owner.id) || '') };
    APP.at = Date.now(); APP.err = '';
    return APP.info;
  } catch (e) { APP.err = 'could not reach Discord'; return null; }
}
// (v38) the commands Discord has now, so the status page can say when a new one still has to be registered
const REG = { at: 0, names: null };
async function registeredNames(ms) {
  const token = ENV('DISCORD_BOT_TOKEN'), app = ENV('DISCORD_APP_ID');
  if (!token || !/^\d{15,22}$/.test(app)) return null;
  if (REG.names && Date.now() - REG.at < 60e3) return REG.names;
  try {
    const r = await fetch(`https://discord.com/api/v10/applications/${app}/commands`, { headers: { Authorization: `Bot ${token}`, 'User-Agent': 'DiscordBot (https://potdinos.com, 1)' }, signal: AbortSignal.timeout(ms) });
    if (!r.ok) return null;
    const j = await r.json();
    if (!Array.isArray(j)) return null;
    REG.names = j.map(c => String(c.name || '')); REG.at = Date.now();
    return REG.names;
  } catch (e) { return null; }
}
// what happened to the last requests that reached this copy of the bot (newest first); also in Vercel's logs
const RECENT = [];
const ST = { at: 0, target: '', val: null }, SETUP = { at: 0, msg: '' };   // last self-test and last setup, to keep both cheap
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
// (v34) the page a moderator lands on after picking a channel for update posts (or the reason it didn't work)
function smallPage(title, text, tone) {
  const e = L.esc;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${e(title)} · Dinodex</title><style>
:root{--bg:#eef1ec;--surface:#fbfcfa;--ink:#17201b;--ink-2:#4b5952;--line:#ccd6ce;--accent:#9a5b0c;--good:#2c7a4b;--bad:#b3381f;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#0d1411;--surface:#141d19;--ink:#e5ece7;--ink-2:#9db0a6;--line:#2a3832;--accent:#f0b04a;--good:#6ccf93;--bad:#ff7f63}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:28px 16px}
main{max-width:560px;margin:0 auto;background:var(--surface);border:1px solid var(--line);border-left:5px solid var(--${tone === 'good' ? 'good' : tone === 'bad' ? 'bad' : 'accent'});border-radius:14px;padding:18px 20px}
h1{font-size:1.3rem;margin:0 0 8px}p{margin:0 0 10px;overflow-wrap:anywhere}a{color:var(--accent)}
</style></head><body><main><h1>${e(title)}</h1>${text.map(t => `<p>${e(t)}</p>`).join('')}<p><a href="${ORIGIN}/discord">Back to Dinodex in Discord</a></p></main></body></html>`;
}
// the moderator picked a channel: swap the code for the webhook Discord made there, keep it, and say hello in it
async function alertsReturn(u) {
  if (u.searchParams.get('error')) return ['Nothing was changed', ['You left the channel picker, so no update posts were set up. Use /alerts in your server to try again.'], ''];
  if (!B.alertsStateOk(u.searchParams.get('state'))) return ['This link has expired', ['Use /alerts in your server, or the button on potdinos.com/discord, to get a fresh one.'], 'bad'];
  if (!B.alertsOn()) return ["Update posts aren't switched on", ["Dinodex can't keep update channels right now."], 'bad'];
  const code = String(u.searchParams.get('code') || '');
  if (!/^[\w-]{10,100}$/.test(code)) return ['Something went wrong', ['Discord sent back an unexpected answer. Try again from /alerts.'], 'bad'];
  let j = null;
  try {
    const r = await fetch('https://discord.com/api/v10/oauth2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'DiscordBot (https://potdinos.com, 1)' },
      body: new URLSearchParams({ client_id: ENV('DISCORD_APP_ID'), client_secret: ENV('DISCORD_CLIENT_SECRET'), grant_type: 'authorization_code', code, redirect_uri: B.ALERTS_REDIRECT }).toString(), signal: AbortSignal.timeout(8000) });
    j = await r.json().catch(() => null);
    if (!r.ok) j = null;
  } catch (e) { j = null; }
  const w = j && j.webhook;
  if (!w || !/^\d{15,22}$/.test(String(w.id)) || !/^[\w-]{30,100}$/.test(String(w.token))) return ["Discord didn't finish setting it up", ['Try again from /alerts in your server. If it keeps happening, the Dinodex owner may need to check the bot settings.'], 'bad'];
  const hook = { id: String(w.id), token: String(w.token), g: String(w.guild_id || u.searchParams.get('guild_id') || ''), c: String(w.channel_id || ''), at: new Date().toISOString().slice(0, 10) };
  const drop = () => fetch(`https://discord.com/api/v10/webhooks/${hook.id}/${hook.token}`, { method: 'DELETE', signal: AbortSignal.timeout(5000) }).catch(() => null);
  let all;
  try { all = await B.alertTargets(); } catch (e) { await drop(); return ["Dinodex couldn't save it", ['Its database didn\'t answer. Try again in a minute.'], 'bad']; }
  const here = all.filter(x => x.g === hook.g && x.c !== hook.c);
  if (here.length >= 3) { await drop(); return ['This server already has 3 update channels', ['Use /alerts off: True in your server first, then pick the channel again.'], 'bad']; }
  if (all.length >= 2000) { await drop(); return ['Dinodex has too many update channels', ['It can\'t add more right now.'], 'bad']; }
  // the same channel picked again: the new webhook replaces the old one
  const old = all.filter(x => x.g === hook.g && x.c === hook.c);
  try {
    await STORE.raw(['HSET', B.ALERTS_KEY, hook.id, JSON.stringify(hook)]);
    for (const x of old) { await B.alertDrop(x.id); await fetch(`https://discord.com/api/v10/webhooks/${x.id}/${x.token}`, { method: 'DELETE', signal: AbortSignal.timeout(5000) }).catch(() => null); }
  } catch (e) { await drop(); return ["Dinodex couldn't save it", ['Its database didn\'t answer. Try again in a minute.'], 'bad']; }
  await discordCall(`https://discord.com/api/v10/webhooks/${hook.id}/${hook.token}`, 'POST', { content: `This channel now gets potdinos.com update posts from Dinodex. To stop them, someone with Manage Webhooks can use /alerts off: True, or delete the Dinodex webhook in this channel's settings (Integrations).`, allowed_mentions: NO_PINGS });
  return ['Update posts are on', ['The channel you picked will get a short post each time potdinos.com has an update. A welcome message is already there.', 'To stop them, use /alerts off: True in your server, or delete the Dinodex webhook in the channel\'s settings (Integrations).'], 'good'];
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

const B = require('./_bot.js');   // what each command answers
const PUSH = require('./_push.js');   // (v34) potdinos.com notifications
const { COMMANDS, MESSAGE_COMMANDS, COMMAND_LIST, LOOKUP } = B;

// ---------- answering: at once when the answer is quick, in two steps when it isn't ----------
// Discord waits 3 seconds for an answer. A slow one (a cold start, data still loading, a 16-dinosaur tournament)
// first gets Discord's "Dinodex is thinking…", and that message is then edited into the answer as soon as it's
// ready. waitUntil keeps the function running after the first reply; this is the same lookup @vercel/functions'
// waitUntil does. Without it (local tests, other hosts) a slow answer says to try again, as before.
const LATE = Symbol('late');
const inTime = (p, ms) => Promise.race([p, new Promise(r => setTimeout(() => r(LATE), Math.max(0, ms)))]);
function laterOK() {
  try { const c = globalThis[Symbol.for('@vercel/request-context')]; const x = c && c.get && c.get(); return x && typeof x.waitUntil === 'function' ? x : null; } catch (e) { return null; }
}
const hook = (it, tail) => `https://discord.com/api/v10/webhooks/${encodeURIComponent(it.application_id)}/${encodeURIComponent(it.token)}${tail}`;
async function discordCall(url, method, body) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'User-Agent': 'DiscordBot (https://potdinos.com, 1)' },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(8000) });
      if (r.status === 429) { const j = await r.json().catch(() => ({})); await new Promise(z => setTimeout(z, Math.min(5000, (+j.retry_after || 1) * 1000))); continue; }
      if (r.status >= 500) { await new Promise(z => setTimeout(z, 800)); continue; }
      return r.ok;
    } catch (e) { await new Promise(z => setTimeout(z, 500)); }
  }
  return false;
}
// (v30) answers go out as cards (Components V2) unless DINODEX_CLASSIC=1; an answer too big for a card stays an embed
const cardsOn = () => ENV('DINODEX_CLASSIC') !== '1';
const card = d => (d && cardsOn() && toV2(d)) || d;
const msgOf = r => Object.assign({ allowed_mentions: NO_PINGS }, card(r.data || r.privateData || r.update) || { content: r.private || 'Something went wrong. Try again in a moment.' });
const userOf = it => String((it && it.member && it.member.user && it.member.user.id) || (it && it.user && it.user.id) || '');
// (v30) the person's and the server's saved choices, for the whole answer (L.ctx() in _lib.js and _bot.js)
async function ctxFor(it) {
  if (!STORE.on()) return {};
  const gid = it.guild_id, uid = userOf(it);
  const [g, u] = await Promise.all([gid ? STORE.get('guild', gid, 700) : null, uid ? STORE.get('user', uid, 700) : null]);
  return { units: g && g.units, modsDefault: !!(g && g.mods), serverMods: g && Array.isArray(g.list) ? g.list : null, main: u && u.main ? { h: u.main, stage: u.stage } : null, scores: !!(g && g.scores) };
}
const inCtx = (it, fn) => ctxFor(it).catch(() => ({})).then(c => L.CTX.run(c || {}, fn));
// an answer as Discord's interaction response: a window (9), the game message changed (7), or a message (4)
function responseOf(r, priv) {
  if (r.modal) return { type: 9, data: r.modal };
  if (r.update) return { type: 7, data: msgOf(r) };
  const body = msgOf(r);
  if (priv || !r.data) body.flags = (body.flags || 0) | 64;
  return { type: 4, data: body };
}
// the second step: "thinking…" becomes the answer. An answer meant only for the asker (a name that isn't found)
// never shows in the channel: the public "thinking…" is removed and the answer is sent privately instead.
async function finish(it, r, priv) {
  const body = msgOf(r);
  if (r.modal) return discordCall(hook(it, '/messages/@original'), 'PATCH', { content: 'That took too long to open. Try again.', components: [], embeds: [] });
  // a poll can't be added to a message by changing it, so a late /vote replaces "thinking…" with a new message
  if (body.poll && !priv) { await discordCall(hook(it, '/messages/@original'), 'DELETE'); return discordCall(hook(it, ''), 'POST', body); }
  if (priv || r.data || r.update) return discordCall(hook(it, '/messages/@original'), 'PATCH', body);
  await discordCall(hook(it, '/messages/@original'), 'DELETE');
  return discordCall(hook(it, ''), 'POST', Object.assign(body, { flags: (body.flags || 0) | 64 }));
}
// (v30) the second step after "the message is changing" (type 6): the game message is changed, or a separate
// answer is sent (a wrong guess only to the person who made it)
async function finishUpdate(it, r) {
  const body = msgOf(r);
  if (r.update) return discordCall(hook(it, '/messages/@original'), 'PATCH', body);
  if (r.modal) return discordCall(hook(it, ''), 'POST', { content: 'That took too long to open. Press the button again.', flags: 64, allowed_mentions: NO_PINGS });
  if (r.data) return discordCall(hook(it, ''), 'POST', body);
  return discordCall(hook(it, ''), 'POST', Object.assign(body, { flags: (body.flags || 0) | 64 }));
}
// o.kind: what the answer will be, for when it's slow: 'update' (a game button or guess: the message is held with
// type 6), 'modal' (a window must open at once) or a message (type 5, "thinking…")
async function answer(res, it, job, o) {
  const p = Promise.resolve().then(job).catch(e => { console.error(e); return { private: 'Something went wrong reading the data. Try again in a moment.' }; });
  const ctx = laterOK();
  const left = o.budget - (Date.now() - o.t0);
  const r = await inTime(p, ctx ? Math.min(left, 1500) : left);
  if (r !== LATE) return send(res, 200, responseOf(r, o.priv));
  if (!ctx || o.kind === 'modal') return privately(res, o.late || 'Working that out took longer than Discord waits. Try again in a few seconds.');
  if (o.kind === 'update') {
    send(res, 200, { type: 6 });
    ctx.waitUntil(p.then(x => finishUpdate(it, x)).catch(e => console.error(e)));
    return;
  }
  send(res, 200, { type: 5, data: o.priv ? { flags: 64 } : {} });
  ctx.waitUntil(p.then(x => finish(it, x, o.priv)).catch(e => console.error(e)));
}
// (v30) /postupdate: only the app's owner; the draft opens in a window to edit, then goes to the updates channel
const WEBHOOK_OK = /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d{15,22}\/[\w-]{30,100}$/;
async function isOwner(it) {
  const info = await discordApp(5 * 60 * 1000, 1500);
  return !!(info && info.owner && info.owner === userOf(it));
}
async function postUpdateStart(it, base) {
  if (!(await isOwner(it))) return { private: 'Only the person who runs Dinodex can post updates with this.' };
  const draft = await B.postDraft(base);
  // (v34) where it goes: your updates channel and the channels servers picked with /alerts
  let n = 0;
  try { n = B.alertsOn() ? (await B.alertTargets()).length : 0; } catch (e) { n = 0; }
  const browsers = STORE.on() ? await PUSH.count() : 0;
  const to = [WEBHOOK_OK.test(ENV('DINODEX_UPDATES_WEBHOOK')) ? 'your updates channel' : '', n ? `${n} server channel${n === 1 ? '' : 's'}` : '', browsers ? `${browsers} browser${browsers === 1 ? '' : 's'} with notifications on` : ''].filter(Boolean);
  const toTxt = to.length > 1 ? to.slice(0, -1).join(', ') + ' and ' + to[to.length - 1] : to[0];
  return { modal: { custom_id: 'dx:pu', title: 'Post an update', components: [{ type: 18, label: 'The post (edit it as you like)',
    description: to.length ? `It goes to ${toTxt}`.slice(0, 100) : 'No updates channel is set up yet: you get the text to copy',
    component: { type: 4, custom_id: 'post', style: 2, required: true, max_length: 2000, value: draft } }] } };
}
async function postUpdateSend(it, text) {
  if (!(await isOwner(it))) return { private: 'Only the person who runs Dinodex can post updates with this.' };
  const t = String(text || '').trim().slice(0, 2000);
  if (!t) return { private: 'The post was empty, so nothing was posted.' };
  const url = ENV('DINODEX_UPDATES_WEBHOOK');
  // (v34) the channels servers picked with /alerts
  let subs = [];
  try { subs = B.alertsOn() ? await B.alertTargets() : []; } catch (e) { subs = []; }
  let discord;
  if (subs.length) discord = (await fanOut(t, WEBHOOK_OK.test(url) ? url : '', subs)).private;
  else if (WEBHOOK_OK.test(url)) {
    const ok = await discordCall(url + '?wait=true', 'POST', { content: t, allowed_mentions: NO_PINGS });
    discord = ok ? "Posted to your updates channel. If it's an announcement channel, tap Publish on the post so servers that follow it get it too." : "Discord didn't take the post. Check DINODEX_UPDATES_WEBHOOK in Vercel (the webhook may have been deleted) and try again.";
  }
  // (v34) and everyone who turned on notifications on potdinos.com
  const note = await notifyAll(t);
  if (!discord) {
    const copy = t.replace(/```/g, "'''");
    return { private: `${note ? note + ' ' : ''}No updates channel is set up (DINODEX_UPDATES_WEBHOOK in Vercel), so here's the text to copy:\n\`\`\`\n${copy.slice(0, 1700)}\n\`\`\`` };
  }
  return { private: [discord, note].filter(Boolean).join(' ') };
}
// (v34) the notification each browser gets for this post: its favorites, when the newest Patch history entry (from
// the last ten days) changed any of them, otherwise the update itself if it asked for those. "" when nobody asked.
function postSummary(t) {
  const pts = t.split('\n').map(l => /^\s*-\s+\*\*([^*]+?):\*\*\s*(.+)$/.exec(l)).filter(Boolean).map(m => `${m[1]}: ${m[2]}`);
  const plain = x => x.replace(/<(https?:\/\/[^>]+)>/g, '$1').replace(/[*_`~>]/g, '').replace(/\s+/g, ' ').trim();
  const s = plain(pts.slice(0, 2).join(' ')) || plain(t.split('\n').slice(1).join(' '));
  return s.length > 180 ? s.slice(0, 179).trimEnd() + '…' : s;
}
async function notifyAll(t) {
  if (!STORE.on()) return '';
  let H = null;
  try { H = L.latestUpdate(await L.history(L.selfBase())) || null; } catch (e) { H = null; }
  const fresh = H && Date.now() - Date.parse(H.date + 'T12:00:00Z') < 10 * 86400e3;
  const changed = fresh ? new Map((H.dinos || []).map(d => [d.h, d.n])) : new Map();
  const body = postSummary(t) || 'See what changed on potdinos.com.';
  let r;
  try {
    r = await PUSH.sendAll(require('crypto').createHash('sha1').update(t).digest('hex').slice(0, 16), sub => {
      const mine = sub.f.filter(h => changed.has(h)).map(h => changed.get(h));
      if (mine.length) return { t: 'Your favorites changed', b: `${L.and(mine.slice(0, 6))}${mine.length > 6 ? ` and ${mine.length - 6} more` : ''} changed in ${H.title}.`.slice(0, 240), u: `/patch-history#ph-${H.date}`, tag: 'favs-' + H.date };
      return sub.n ? { t: 'potdinos.com has been updated', b: body, u: '/updates', tag: 'update' } : null;
    });
  } catch (e) { return "Notifications couldn't be sent (the database didn't answer)."; }
  if (!r.sent && !r.gone && !r.failed && !r.skipped) return '';
  const parts = [`Sent ${r.sent} notification${r.sent === 1 ? '' : 's'}${r.skipped ? ` (${r.skipped} already had it)` : ''}.`];
  if (r.gone) parts.push(`${r.gone} browser${r.gone === 1 ? '' : 's'} removed (notifications turned off there).`);
  if (r.failed) parts.push(`${r.failed} didn't go through; run /postupdate again with the same text to retry just those.`);
  return parts.join(' ');
}
// the commands as registered: with "Add to my account" switched on in the Developer Portal, everywhere the person
// is (servers without the bot, DMs, group DMs); otherwise Discord's defaults, as before
const registered = userInstall => COMMANDS.concat(MESSAGE_COMMANDS).map(c => Object.assign({}, c, userInstall ? { integration_types: [0, 1], contexts: [0, 1, 2] } : {}));

// (v34) one post to your updates channel and every /alerts channel. Running /postupdate again with the same text
// skips the channels that already have it (kept for a day), so a post cut short can be finished without repeats.
async function hookPost(url, body) {
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'DiscordBot (https://potdinos.com, 1)' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
      if (r.status === 429 && i === 0) { const j = await r.json().catch(() => ({})); await new Promise(z => setTimeout(z, Math.min(5000, (+j.retry_after || 1) * 1000))); continue; }
      return r.status;
    } catch (e) { if (i === 0) await new Promise(z => setTimeout(z, 500)); }
  }
  return 0;
}
async function fanOut(text, own, subs) {
  const body = { content: text, allowed_mentions: NO_PINGS };
  const sentKey = STORE.key('sent', require('crypto').createHash('sha1').update(text).digest('hex').slice(0, 16));
  let done = [];
  try { done = (await STORE.raw(['SMEMBERS', sentKey])) || []; } catch (e) { done = []; }
  const todo = (own ? [{ id: 'own', url: own }] : []).concat(subs.map(x => ({ id: x.id, url: `https://discord.com/api/v10/webhooks/${x.id}/${x.token}` }))).filter(x => !done.includes(x.id));
  const res = { ok: [], gone: 0, failed: 0, ownOk: own ? done.includes('own') : null, skipped: done.length };
  const t0 = Date.now();
  for (let i = 0; i < todo.length; i += 5) {
    if (Date.now() - t0 > 40e3) { res.failed += todo.length - i; break; }
    await Promise.all(todo.slice(i, i + 5).map(async x => {
      const st = await hookPost(x.url, body);
      if (st >= 200 && st < 300) { res.ok.push(x.id); if (x.id === 'own') res.ownOk = true; }
      else if ((st === 404 || st === 401) && x.id !== 'own') { res.gone++; await B.alertDrop(x.id); }
      else { res.failed++; if (x.id === 'own') res.ownOk = false; }
    }));
  }
  if (res.ok.length) { try { await STORE.raw(['SADD', sentKey, ...res.ok]); await STORE.raw(['EXPIRE', sentKey, '86400']); } catch (e) { /* a repeat would post again */ } }
  const servers = res.ok.filter(id => id !== 'own').length;
  const parts = [];
  if (own) parts.push(res.ownOk ? 'Posted to your updates channel.' : "Your updates channel didn't take the post (check DINODEX_UPDATES_WEBHOOK in Vercel).");
  parts.push(`Sent to ${servers} server channel${servers === 1 ? '' : 's'}${res.skipped ? ` (${res.skipped} already had it)` : ''}.`);
  if (res.gone) parts.push(`${res.gone} channel${res.gone === 1 ? '' : 's'} removed because the server deleted the webhook.`);
  if (res.failed) parts.push(`${res.failed} didn't go through; run /postupdate again with the same text to retry just those.`);
  return { private: parts.join(' ') };
}

const handler = async (req, res) => {
  const base = L.selfBase(req), cold = served++ === 0, t0 = Date.now();
  if (req.method === 'GET') {
    const u = new URL(req.url, 'http://x');
    // (v34) update posts: potdinos.com/discord's button goes to Discord's channel picker; the picker comes back here
    if (u.searchParams.get('alerts') === '1') {
      const app = ENV('DISCORD_APP_ID');
      res.setHeader('Cache-Control', 'no-store');
      if (!B.alertsOn() || !/^\d{15,22}$/.test(app)) {
        res.statusCode = 200; res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
        return res.end(smallPage("Update posts aren't switched on yet", ["Dinodex can't set up update channels right now. Try again later."], 'bad'));
      }
      res.statusCode = 302; res.setHeader('Location', B.ALERTS_URL(app, /^\d{15,22}$/.test(u.searchParams.get('guild') || '') ? u.searchParams.get('guild') : ''));
      return res.end();
    }
    if (u.searchParams.has('state') && (u.searchParams.has('code') || u.searchParams.has('error'))) {
      const [title, text, tone] = await alertsReturn(u);
      res.statusCode = 200; res.setHeader('Cache-Control', 'no-store'); res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
      res.setHeader('Referrer-Policy', 'no-referrer');
      return res.end(smallPage(title, text, tone));
    }
    if (u.searchParams.get('setup') === '1') {
      const app = ENV('DISCORD_APP_ID'), token = ENV('DISCORD_BOT_TOKEN');
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      if (!app || !token) { res.statusCode = 400; return res.end('Add DISCORD_APP_ID, DISCORD_PUBLIC_KEY and DISCORD_BOT_TOKEN in Vercel (Settings > Environment Variables), redeploy, then open this page again.'); }
      // anyone can open this address, so it talks to Discord at most once a minute
      if (Date.now() - SETUP.at < 60 * 1000 && SETUP.msg) { res.statusCode = 200; return res.end('Done a moment ago. ' + SETUP.msg); }
      SETUP.at = Date.now();
      try {
        // "Add to my account" works once User Install is ticked in the Developer Portal (Installation); Discord
        // refuses commands for an install type the app doesn't allow, so they're registered for what it allows
        const info = await discordApp(0, 3000);
        const user = !!(info && Array.isArray(info.types) && info.types.includes(1));
        const r = await fetch(`https://discord.com/api/v10/applications/${encodeURIComponent(app)}/commands`, {
          method: 'PUT', headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'DiscordBot (https://potdinos.com, 1)' },
          body: JSON.stringify(registered(user)), signal: AbortSignal.timeout(8000) });
        const txt = await r.text();
        res.statusCode = r.ok ? 200 : 502;
        if (!r.ok) { SETUP.at = 0; SETUP.msg = ''; return res.end(`Discord said ${r.status}: ${txt.slice(0, 400)}`); }
        REG.at = 0; REG.names = null;
        SETUP.msg = `${COMMAND_LIST} and the "${LOOKUP}" right-click command are registered, in every server that has the bot. They can take a minute to appear; if they still don't, close and reopen Discord.\n\n`
          + `Add the bot to a server with this link:\n${B.ADD_SERVER(app)}\n\n`
          + (user ? `Add it to your own account (use it anywhere, even in servers without the bot, and in DMs):\n${B.ADD_ACCOUNT(app)}`
            : 'Add to my account is off. To switch it on: Discord Developer Portal > this app > Installation > under Installation Contexts tick User Install > Save Changes. Then open this page again.');
        return res.end('Done: ' + SETUP.msg);
      } catch (e) { SETUP.at = 0; SETUP.msg = ''; res.statusCode = 502; return res.end('Could not reach Discord. Try again in a minute.'); }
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
    const [info, st, reg] = await Promise.all([discordApp(30 * 1000, 2500), fresh ? selfTest(target) : ST.val, registeredNames(2500)]);
    if (fresh) Object.assign(ST, { at: Date.now(), target, val: st });
    const keyMatch = !!(info && info.key && info.key.toLowerCase() === key.toLowerCase());
    const dc = !info ? [`Couldn't ask Discord: ${APP.err || 'no answer'}`] : [
      `App: "${info.name}" (${info.id})`,
      !info.key ? 'Public Key: Discord did not say' : keyMatch ? 'Public Key: matches DISCORD_PUBLIC_KEY'
        : "Public Key: DOESN'T match DISCORD_PUBLIC_KEY (the bot now uses the app's own key from Discord)",
      info.id === app ? 'Application ID: matches DISCORD_APP_ID' : "Application ID: DOESN'T match DISCORD_APP_ID",
      `Interactions Endpoint URL saved in Discord: ${info.url || '(none yet)'}`,
      `Add to my account (User Install): ${Array.isArray(info.types) && info.types.includes(1) ? 'on' : 'off (Developer Portal > Installation > tick User Install)'}`]
      .concat(info.guilds == null && info.users == null ? [] : [
        `Installs (Discord's estimate): ${info.guilds == null ? '?' : info.guilds.toLocaleString('en-US')} server${info.guilds === 1 ? '' : 's'}${info.users == null ? '' : ` · ${info.users.toLocaleString('en-US')} personal account${info.users === 1 ? '' : 's'}`}`,
        info.guilds != null && info.guilds >= 76 ? 'Verification: the bot is in 76 or more servers, so you can apply (Developer Portal > App Verification). It needs verification to join more than 100 servers.'
          : 'Verification: you can apply once the bot is in 76 servers; it needs verification to join more than 100.']);
    const recent = RECENT.length ? RECENT.map(r => `${r.at} · ${r.result}${r.via !== 'web handler' ? ` [${r.via}]` : ''}${r.cold ? ' [bot was starting up]' : ''}`)
      : ['(none yet on this copy of the bot)'];
    const pongAt = (RECENT.find(r => /^200: Discord's check/.test(r.result)) || {}).at;
    const sent = st.signed && st.signed.location;
    // (v38) everything is in place: Discord has the address, both checks pass; and commands Discord doesn't know yet
    const passes = !!(st.signed && isPong(st.signed) && st.fake && st.fake.status === 401), saved = !!(info && info.url === `${ORIGIN}/api/discord`);
    const all = COMMANDS.concat(MESSAGE_COMMANDS), unknown = reg ? all.filter(c => !reg.includes(c.name)).map(c => (c.type === 3 ? c.name : '/' + c.name)) : [];
    if (reg && info) dc.push(`Commands registered: ${all.length - unknown.length} of ${all.length}${unknown.length ? ` (missing: ${unknown.join(', ')})` : ''}`);
    const [tone, verdict] =
      !keyOk || !appOk || !tok ? ['bad', 'Fix the settings marked below in Vercel (Settings > Environment Variables), then redeploy.']
      : !info && /401/.test(APP.err) ? ['bad', "Discord doesn't accept DISCORD_BOT_TOKEN. On the Bot page press Reset Token, paste the new token into DISCORD_BOT_TOKEN in Vercel, then redeploy."]
      : info && info.id !== app ? ['bad', `DISCORD_APP_ID isn't this app's ID. Copy Application ID from General Information of "${info.name}" into Vercel, then redeploy.`]
      : sent ? ['bad', `PROBLEM: ${target} sends requests on to ${sent}, and Discord doesn't follow that. In Discord, use the address it ends up at.`]
      : st.signed && !isPong(st.signed) ? ['bad', `PROBLEM: the bot's own test didn't get the right answer (${describe(st.signed, 200)}). Something in front of the bot is answering, such as a Vercel Firewall rule or bot protection: check Vercel > your project > Firewall.`]
      : st.fake && st.fake.status !== 401 ? ['bad', `PROBLEM: a fake request wasn't refused (${describe(st.fake, 401)}).`]
      : info && info.key && !keyMatch ? ['warn', "DISCORD_PUBLIC_KEY in Vercel isn't this app's Public Key, which is why Discord couldn't verify the address. The bot now reads the right key from Discord itself, so press Save Changes in Discord again. (Later, to tidy up, copy Public Key from General Information into DISCORD_PUBLIC_KEY in Vercel.)"]
      : passes && saved && unknown.length ? ['warn', `One step left: open ${ORIGIN}/api/discord?setup=1 once, so Discord learns ${unknown.length === 1 ? 'the new command' : 'the new commands'} ${L.and(unknown)}. Everything else is in place.`]
      : passes && saved ? ['good', 'All set, nothing to do. Discord has the right address, the bot passes both of its checks, and it answers commands.']
      : pongAt ? ['good', `Discord's check reached the bot at ${pongAt} and got the right answer. If Discord still showed an error then, press Save Changes once more (the first try can be slow while Vercel starts the bot).`]
      : RECENT.length ? ['bad', `Discord's requests arrive, but none was signed with this app's key. Make sure you're saving the address in the app "${info ? info.name : '?'}", the one the bot token belongs to.`]
      : ['good', `This end is ready: the bot passes both checks Discord makes. In Discord, set Interactions Endpoint URL to exactly ${ORIGIN}/api/discord and press Save Changes, then reload this page: Discord's attempt shows up under "Recent requests from Discord". (If it doesn't, Vercel may have used another copy of the bot: Vercel > your project > Logs lists every request.)`];
    const head = `code ${VERSION}, ${'rawBody' in req ? 'web handler' : 'classic handler'}`;
    // (v30) the optional extras
    const store = await STORE.check();
    const hookUrl = ENV('DINODEX_UPDATES_WEBHOOK');
    let alertCount = 0;
    if (store === 'ok' && ENV('DISCORD_CLIENT_SECRET')) { try { alertCount = (await B.alertTargets()).length; } catch (e) { alertCount = 0; } }
    const pushCount = store === 'ok' ? await PUSH.count() : null;
    // (v43) spots that players added on a map of our own and sent in (api/spots.js lists them)
    const own = L.OWN_MAPS[0];
    let spots = null;
    if (store === 'ok' && own) { try { spots = Number(await STORE.raw(['HLEN', STORE.key('spots', own, 'list')])); } catch (e) { spots = null; } }
    const extras = [
      store === 'ok' ? 'Saving (/main, /settings, /servermods): on, the database answers: OK'
        : store === 'off' ? 'Saving (/main, /settings, /servermods): off (optional: Vercel > Storage > Upstash for Redis, connect it to this project, redeploy)'
        : `Saving: PROBLEM, the database didn't answer (${store.replace(/^error: /, '')})`,
      !hookUrl ? 'Updates channel (/postupdate): not set (optional: DINODEX_UPDATES_WEBHOOK)' : WEBHOOK_OK.test(hookUrl) ? 'Updates channel (/postupdate): set' : "Updates channel: PROBLEM, DINODEX_UPDATES_WEBHOOK doesn't look like a Discord webhook URL",
      !ENV('DISCORD_CLIENT_SECRET') ? 'Update posts in other servers (/alerts): off (optional: DISCORD_CLIENT_SECRET, and the redirect in the Developer Portal)'
        : store !== 'ok' ? 'Update posts in other servers (/alerts): needs saving to work' : `Update posts in other servers (/alerts): on, ${alertCount} channel${alertCount === 1 ? '' : 's'}`,
      store === 'ok' ? `Notifications (Notify me on potdinos.com): on, ${pushCount == null ? '?' : pushCount} browser${pushCount === 1 ? '' : 's'}; /postupdate sends them` : 'Notifications (Notify me on potdinos.com): need saving to work',
      ...(own ? [store === 'ok' ? `Spots that players sent for the ${L.MAP_NAMES[own]} map: ${spots == null ? '?' : spots} (the list: ${ORIGIN}/api/spots)` : `Spots that players send for the ${L.MAP_NAMES[own]} map: need saving to work`] : []),
      cardsOn() ? 'Answers: cards' : 'Answers: classic embeds (DINODEX_CLASSIC=1)',
      info && info.owner ? `Who can use /postupdate: the app's owner (Discord user ${info.owner})` : 'Who can use /postupdate: unknown until Discord answers'];
    const sections = [
      ['Settings in Vercel', '', [keyTxt, appTxt, tokTxt]],
      ['Extras', 'optional', extras],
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
  if (it.type === 4) {   // suggestions while someone types (never limited)
    const choices = await inTime(L.site(base, false).then(() => inCtx(it, () => B.autocomplete(it, base))), 2400 - (Date.now() - t0)).catch(() => []);
    return send(res, 200, { type: 8, data: { choices: Array.isArray(choices) ? choices.slice(0, 25) : [] } });
  }
  if (it.type === 2 || it.type === 3 || it.type === 5) {   // a command or the right-click lookup; a button or menu; (v30) a window filled in
    const slow = slowDown(it);
    if (slow) return privately(res, slow.who === 'you' ? `You're going a bit fast. Try again in ${slow.wait} seconds.`
      : `Dinodex has answered a lot in this channel in the last minute. Try again in ${slow.wait} seconds.`);
    const data = it.data || {}, id = String(data.custom_id || '');
    const appId = it.application_id || ENV('DISCORD_APP_ID');
    const work = fn => () => L.site(base, false).then(() => inCtx(it, fn));
    if (it.type === 2 && data.name === 'postupdate') return answer(res, it, work(() => postUpdateStart(it, base)), { t0, budget: 2300, kind: 'modal' });
    if (it.type === 5 && id === 'dx:pu') {
      const v = B.modalValues(data);
      return answer(res, it, () => postUpdateSend(it, v.post), { t0, budget: 2300, priv: true });
    }
    if (it.type === 5) return answer(res, it, work(() => B.modal(it, base)), { t0, budget: 2300, kind: /^dx:gm:/.test(id) ? 'update' : '', priv: !/^dx:gm:/.test(id) });
    if (it.type === 2) return answer(res, it, work(() => B.run(it, base, appId)),
      { t0, budget: 2300, kind: data.name === 'servermods' && ((data.options || [])[0] || {}).name === 'set' ? 'modal' : '' });
    // a button's answer is just for the person who pressed it, except Post in channel, which is for everyone;
    // (v30) the guessing game's buttons change the game (Next hint, Give up), open the guess window or start a new game
    const g = /^dx:(gx|tv):([a-z])/.exec(id), game = g && g[1], op = g && g[2];
    const kind = game === 'gx' && op === 'q' ? 'modal' : (game === 'gx' && (op === 'h' || op === 'a')) || (game === 'tv' && (op === 'a' || op === 'r')) ? 'update' : '';
    return answer(res, it, work(() => B.component(it, base)), { t0, budget: 2300, kind, priv: !B.isPost(it) && op !== 'n' && !kind });
  }
  return privately(res, 'Unknown command.');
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
module.exports._reset = () => { APP.info = null; APP.at = 0; APP.err = ''; RECENT.length = 0; HITS.clear(); ST.at = 0; ST.val = null; SETUP.at = 0; SETUP.msg = ''; };   // for tests
module.exports.verify = verify;
