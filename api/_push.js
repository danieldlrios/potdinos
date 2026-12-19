'use strict';
// (v34) Notifications ("Notify me" on potdinos.com): browsers that asked for them, and sending to them when the owner
// posts an update with /postupdate. Standard Web Push: the message is encrypted for each browser (RFC 8291,
// aes128gcm) and signed with the site's own key pair (VAPID, RFC 8292), made once and kept in the same Upstash
// database as the bot's saved choices. Only push addresses, their two keys and the reader's choices are kept.
const crypto = require('crypto');
const STORE = require('./_store.js');

const SUBS = 'dinodex:push';
const KEYS = 'dinodex:vapid';
const SUBJECT = 'https://potdinos.com';
// the push services browsers use; nothing is ever sent anywhere else
const PUSH_HOST = /^(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/;
const b64u = b => Buffer.from(b).toString('base64url');
const unb64u = s => Buffer.from(String(s || ''), 'base64url');

// ---------- the site's key pair ----------
const KP = { at: 0, v: null };
function makeKeys() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pub = publicKey.export({ format: 'jwk' }), priv = privateKey.export({ format: 'jwk' });
  return { pub: b64u(Buffer.concat([Buffer.from([4]), unb64u(pub.x), unb64u(pub.y)])), jwk: { kty: 'EC', crv: 'P-256', x: priv.x, y: priv.y, d: priv.d } };
}
async function keys() {
  if (KP.v && Date.now() - KP.at < 10 * 60e3) return KP.v;
  let raw = await STORE.raw(['GET', KEYS]);
  if (!raw) {
    // the first one saved wins, if two copies of the function make keys at once
    await STORE.raw(['SET', KEYS, JSON.stringify(makeKeys()), 'NX']);
    raw = await STORE.raw(['GET', KEYS]);
  }
  const v = JSON.parse(raw);
  if (!v || !/^[\w-]{80,90}$/.test(v.pub) || !v.jwk || !v.jwk.d) throw new Error('bad keys');
  Object.assign(KP, { at: Date.now(), v });
  return v;
}

// ---------- a subscription: checked, so nothing odd is kept or sent to ----------
function cleanSub(s) {
  if (!s || typeof s !== 'object') return null;
  let u;
  try { u = new URL(String(s.endpoint || '')); } catch (e) { return null; }
  if (u.protocol !== 'https:' || !PUSH_HOST.test(u.hostname) || u.href.length > 1000 || u.username || u.password) return null;
  const k = s.keys || {}, p = String(k.p256dh || ''), a = String(k.auth || '');
  if (!/^[\w-]{86,88}=?$/.test(p) || unb64u(p).length !== 65 || unb64u(p)[0] !== 4 || !/^[\w-]{21,24}=*$/.test(a) || unb64u(a).length !== 16) return null;
  return { e: u.href, p: p.replace(/=+$/, ''), a: a.replace(/=+$/, '') };
}
const subId = e => crypto.createHash('sha256').update(e).digest('base64url').slice(0, 24);

// ---------- one message for one browser ----------
function encrypt(sub, text) {
  const ua = unb64u(sub.p), auth = unb64u(sub.a);
  const ecdh = crypto.createECDH('prime256v1');
  const as = ecdh.generateKeys();
  const secret = ecdh.computeSecret(ua);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', secret, auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua, as]), 32));
  const salt = crypto.randomBytes(16);
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(text, 'utf8'), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([as.length]), as, body]);
}
function vapid(endpoint, k) {
  const aud = new URL(endpoint).origin;
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SUBJECT }));
  const key = crypto.createPrivateKey({ key: k.jwk, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(head + '.' + claims), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${k.pub}`;
}
async function sendOne(sub, msg, k) {
  try {
    const r = await fetch(sub.e, { method: 'POST', headers: { TTL: '86400', Urgency: 'normal', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', Authorization: vapid(sub.e, k) },
      body: encrypt(sub, JSON.stringify(msg)), signal: AbortSignal.timeout(8000) });
    return r.status;
  } catch (e) { return 0; }
}

// ---------- everyone who asked ----------
async function all() {
  const raw = await STORE.raw(['HGETALL', SUBS], 3000);
  const out = [];
  for (let i = 0; i + 1 < (raw || []).length; i += 2) { try { const v = JSON.parse(raw[i + 1]); const s = cleanSub({ endpoint: v.e, keys: { p256dh: v.p, auth: v.a } }); if (s) out.push(Object.assign(s, { id: raw[i], f: Array.isArray(v.f) ? v.f : [], n: !!v.n })); } catch (e) { /* skip */ } }
  return out;
}
async function save(sub, o) {
  const id = subId(sub.e);
  await STORE.raw(['HSET', SUBS, id, JSON.stringify({ e: sub.e, p: sub.p, a: sub.a, n: o.patch ? 1 : 0, f: (o.favs || []).slice(0, 60), at: new Date().toISOString().slice(0, 10) })]);
  return id;
}
const drop = id => STORE.raw(['HDEL', SUBS, String(id)]).catch(() => null);
const count = async () => { try { return (await STORE.raw(['HLEN', SUBS])) || 0; } catch (e) { return null; } };
// msgFor(sub) gives that browser's message ({ t, b, u, tag }) or null. Like the Discord posts, a message that went
// out is remembered for a day (key), so running /postupdate again doesn't send it twice.
async function sendAll(key, msgFor) {
  const res = { sent: 0, gone: 0, failed: 0, skipped: 0, none: 0 };
  if (!STORE.on()) return res;
  const [subs, k] = await Promise.all([all(), keys()]);
  const doneKey = STORE.key('pushed', key);
  let done = [];
  try { done = (await STORE.raw(['SMEMBERS', doneKey])) || []; } catch (e) { done = []; }
  const ok = [], t0 = Date.now();
  const todo = subs.filter(s => { if (done.includes(s.id)) { res.skipped++; return false; } return true; });
  for (let i = 0; i < todo.length; i += 8) {
    if (Date.now() - t0 > 40e3) { res.failed += todo.length - i; break; }
    await Promise.all(todo.slice(i, i + 8).map(async s => {
      const m = msgFor(s);
      if (!m) { res.none++; return; }
      const st = await sendOne(s, m, k);
      if (st >= 200 && st < 300) { res.sent++; ok.push(s.id); }
      else if (st === 404 || st === 410) { res.gone++; await drop(s.id); }
      else res.failed++;
    }));
  }
  if (ok.length) { try { await STORE.raw(['SADD', doneKey, ...ok]); await STORE.raw(['EXPIRE', doneKey, '86400']); } catch (e) { /* a repeat would send again */ } }
  return res;
}
module.exports = { keys, cleanSub, subId, save, drop, all, count, sendAll, encrypt, vapid, PUSH_HOST };
