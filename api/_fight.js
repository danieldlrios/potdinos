'use strict';
// Generated from dx/fight.js by build.py: the same fight engine as the site.
  // ================= Fight engine =================
  // Pure functions shared by the fight matchup, the matchups on dinosaur pages, tournaments, link previews and the
  // Discord bot. Numbers come from each dinosaur's data file (the same numbers as its page); growth stages scale them
  // with the Potservers growth curves. No page globals in here: build.py also ships this file to api/_fight.js.
  const Fight = (function () {
    const lc = s => String(s == null ? '' : s).toLowerCase();
    const norm = s => lc(s).replace(/[’'`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
    function inferKind(name, unit) {
      const n = lc(name);
      if (unit === 's' && /cooldown$/.test(n)) return 'cooldown';
      if (/stamina cost$/.test(n) && unit !== '%') return 'stamina_cost';
      if (unit == null && /damage$/.test(n)) return 'damage';
      if (unit == null && /bleed$/.test(n)) return 'bleed';
      if (unit == null && /venom$/.test(n)) return 'venom';
      return null;
    }
    const kindOf = m => (m && m[3]) || inferKind(m && m[0], m && m[2]);
    const perHit = o => (o.dmg || 0) + (o.pierce || 0);
    const cycleOf = o => (o.cd || 0) + (o.charge || 0);
    const dpsOf = o => { const cy = cycleOf(o); return cy > 0 ? perHit(o) / cy : 0; };
    const STAGES = ['Hatchling', 'Juvenile', 'Adolescent', 'Sub-Adult', 'Adult'];

    // (v38) Armor-piercing damage ignores the target's armor and combat weight: the same number against everyone (the
    // in-game text of Daspletosaurus' Piercing Bite, and Potservers' notes on Allosaurus, Eotriceratops and
    // Hatzegopteryx). An attack is all armor-piercing when its text says so ("Attack causing piercing damage",
    // "ignoring the armor and weight of the target"); others have a normal and an armor-piercing half.
    const AP_NAME = /pierc|peirc|\bap\b/i;
    const allPiercing = t => /ignor(?:es|ing) (?:the |their )?armou?r(?:ing)?\b|\bpiercing (?:damage|bite)\b/i.test(t || '') && !/\bhalf\b|additional|normal|while ['‘]/i.test(t || '');
    // numbers named like damage that aren't a hit on the target: what you take, give back or do to yourself
    const NOT_A_HIT = /incom|recoil|reflect|attacker|\bself\b|\bhp\b/i;
    // what sets one of an ability's damage numbers apart ("grappling", "air to air"), '' for its plain hit
    const situation = (metric, abName) => {
      let s = norm(metric);
      const own = norm(abName);
      if (s.startsWith(own + ' ')) s = s.slice(own.length + 1);
      s = s.replace(/\b(?:armou?r|piercing|peircing|ap|damage)\b/g, ' ').replace(/ +/g, ' ').trim();
      return s === 'failed grapple' ? 'miss' : s;
    };

    // Every damaging attack in a kit, sub-abilities included. Ids match the old matchup ids (ability id, or
    // "id~metric name" for an ability's extra damage numbers such as AoE Damage).
    function attacksOf(c) {
      if (!c || !Array.isArray(c.ab)) return [];
      if (c.__fx) return c.__fx;
      const out = [];
      const walk = (list, top) => {
        for (const ab of list || []) {
          const ms = (ab[6] || []).filter(m => Array.isArray(m) && typeof m[1] === 'number');
          const named = (pre, kind, word) => ms.find(m => kindOf(m) === kind && norm(m[0]) === norm((pre ? pre + ' ' : '') + word));
          // "Latched Damage" goes with "Latched Cooldown" or "Pounce Cooldown", whichever the kit lists
          const paired = (pre, kind, word) => (pre && (named(pre, kind, word) || (/^latched$/i.test(pre) && named('Pounce', kind, word)))) || named('', kind, word);
          const cdOf = pre => { const m = paired(pre, 'cooldown', 'cooldown'); return m && m[1] > 0 ? m[1] : null; };
          const stamOf = pre => { const m = paired(pre, 'stamina_cost', 'stamina cost'); return m && m[1] > 0 ? m[1] : 0; };
          const charge = ms.find(m => kindOf(m) === 'full_charge' && m[1] > 0) || ms.find(m => /^max charged? duration$/i.test(m[0]) && m[2] === 's' && m[1] > 0);
          const bleed = ms.find(m => kindOf(m) === 'bleed' && /^(?:non-bleeding state )?bleed$/i.test(m[0]) && m[1] > 0);
          const venom = ms.find(m => kindOf(m) === 'venom' && /^venom$/i.test(m[0]) && m[1] > 0);
          const label = top ? `${top[1]}: ${ab[1]}` : ab[1];
          const base = {
            ab: ab[0], abName: ab[1], key: top ? top[0] : ab[0], slot: ab[2], starter: !!ab[4], sub: !!top,
            charge: charge ? charge[1] : 0, bleed: bleed ? bleed[1] : 0, venom: venom ? venom[1] : 0,
          };
          // (v38) the armor-piercing halves, however the game data names them ("Piercing Damage", "Damage AP", "Hatchet
          // Bite Armor Piercing Damage"), go with the normal number of the same hit
          const whole = allPiercing(ab[5]), own = new Set(norm(ab[1]).split(' '));
          const halves = new Map();
          for (const m of ms) {
            if (m[2] != null || !(m[1] > 0) || !/damage/i.test(m[0]) || !AP_NAME.test(m[0]) || NOT_A_HIT.test(m[0])) continue;
            const s = situation(m[0], ab[1]), key = s.split(' ').every(w => own.has(w)) ? '' : s;
            if (!halves.has(key)) halves.set(key, m);
          }
          const taken = new Set();
          const hit = (m, key) => {
            const h = halves.get(key);
            if (h) taken.add(h);
            return whole ? { dmg: 0, pierce: (h || m)[1] } : { dmg: m ? m[1] : 0, pierce: h ? h[1] : 0 };
          };
          const plain = ms.find(m => /^damage$/i.test(m[0]) && m[1] > 0);
          if (plain || halves.has('')) out.push(Object.assign({ id: ab[0], name: label, metric: (plain || halves.get(''))[0], cd: cdOf(''), stam: stamOf(''), variant: false, cond: null }, hit(plain, ''), base));
          const extra = (m, key) => {
            const pre = String(m[0]).replace(/\s*damage$/i, '');
            out.push(Object.assign({ id: ab[0] + '~' + m[0], name: `${label} (${m[0]})`, metric: m[0], cd: cdOf(pre), stam: stamOf(pre), variant: true, cond: m[4] || null }, key == null ? { dmg: 0, pierce: m[1] } : hit(m, key), base));
          };
          // extra numbers under 2 are multipliers and status amounts, not hits
          for (const m of ms) if (kindOf(m) === 'damage' && m[1] >= 2 && !/^damage$/i.test(m[0]) && !AP_NAME.test(m[0]) && !NOT_A_HIT.test(m[0])) extra(m, situation(m[0], ab[1]));
          for (const m of halves.values()) if (!taken.has(m) && m[1] >= 2) extra(m, null);
          walk(ab[7], top || ab);
        }
      };
      walk(c.ab, null);
      try { Object.defineProperty(c, '__fx', { value: out, enumerable: false, configurable: true }); } catch (e) { /* frozen object */ }
      return out;
    }

    // extra damage numbers that only apply in some situations (on a pounced, grappled or clamped target, in water...)
    const SITUATIONAL = /pounc|latch|clamp|grappl|practiced|ambush|water|ground|flying|aerial|\bair\b|div(e|ing)|carr|drop|mount|swim|surface|night|stack/i;
    // The attacks a fighter brings into the fight:
    //  'all' (default): every Generic move plus the strongest ability from each other slot (one ability per slot);
    //  an attack id: only that attack (the old straight trade);
    //  an array of ability ids: a build from the build planner.
    // Situational numbers (pounced, clamped, ambush...) and passives are left out; an ability with several damage
    // numbers counts the one with the most damage per second.
    function loadout(c, mode) {
      const opts = attacksOf(c);
      if (mode && mode !== 'all' && !Array.isArray(mode)) { const o = opts.find(x => x.id === mode); return o ? [o] : []; }
      const allow = Array.isArray(mode) ? new Set(mode) : null;
      const usable = opts.filter(o => o.cd > 0 && perHit(o) > 0 && o.slot !== 'passives' && !o.cond && !(o.variant && SITUATIONAL.test(o.metric)) && (!allow || allow.has(o.key) || (o.slot === 'other' && o.starter)));
      const byKey = new Map();
      for (const o of usable) { const cur = byKey.get(o.key); if (!cur || dpsOf(o) > dpsOf(cur)) byKey.set(o.key, o); }
      const out = [], bySlot = new Map();
      for (const o of byKey.values()) {
        if (o.slot === 'other' || allow) { out.push(o); continue; }
        const cur = bySlot.get(o.slot);
        if (!cur || dpsOf(o) > dpsOf(cur)) bySlot.set(o.slot, o);
      }
      return out.concat([...bySlot.values()]).sort((a, b) => dpsOf(b) - dpsOf(a));
    }

    // ---------- growth stages ----------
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
    // scaler(name1, name2, ...) = value at the stage ÷ adult value for the first curve row found, or null if none
    // (stages 1-5 = Hatchling..Adult; some mods number their points 0-4, like the growth table on dinosaur pages)
    function stageScaler(curves, stage) {
      if (!Array.isArray(curves) || !(stage >= 1 && stage < 5)) return null;
      const rows = new Map(), all = [];
      let zero = false;
      for (const t of curves) for (const r of (t && t.rows) || []) {
        const pts = (r.points || []).map(p => ({ x: +p.x, y: +p.y })).filter(p => isFinite(p.x) && isFinite(p.y)).sort((a, b) => a.x - b.x);
        if (!pts.length) continue;
        if (pts.some(p => p.x === 0)) zero = true;
        const k = norm(r.name || r.id);
        if (k && !rows.has(k)) rows.set(k, pts);
        if (k) all.push({ w: rowWords(k), pts });
      }
      if (!rows.size) return null;
      const x = zero ? stage - 1 : stage, xa = zero ? 4 : 5;
      const share = pts => { const a = curveAt(pts, xa), v = curveAt(pts, x); return a && isFinite(v) ? v / a : null; };
      const fn = function () {
        for (let i = 0; i < arguments.length; i++) {
          const pts = arguments[i] && rows.get(norm(arguments[i]));
          const v = pts ? share(pts) : null;
          if (v != null) return v;
        }
        return null;
      };
      // (v38) the row behind one of an attack's numbers: it shares words with the ability's name, is of that kind
      // ('damage', 'ap', 'bleed', 'cooldown' or 'cost'), and its adult value is the number on the page. The game files
      // keep older rows around ("Bite damage" 50 beside "V2 bite damage" 35 on Allosaurus), so names alone can mislead.
      fn.of = function (abName, kind, adult, sit) {
        if (!(adult > 0)) return null;
        const own = rowWords(norm(abName)).filter(w => !DULL.has(w)), more = rowWords(norm(sit || '')).filter(w => !DULL.has(w) && !own.includes(w));
        if (!own.length) return null;
        let best = null, score = 0;
        for (const r of all) {
          if (!KIND_ROW[kind](r.w, own)) continue;
          const a = curveAt(r.pts, xa);
          if (!(Math.abs(a - adult) <= Math.max(0.006, adult * 0.004))) continue;
          const hits = own.filter(w => r.w.includes(w)).length;
          if (!hits) continue;
          const s = hits * 3 + more.filter(w => r.w.includes(w)).length * 2 - r.w.filter(w => !own.includes(w) && !more.includes(w) && !DULL.has(w)).length * 0.5;
          if (best == null || s > score) { best = r.pts; score = s; }
        }
        return best ? share(best) : null;
      };
      return fn;
    }
    // words of a growth row's name: no version tags ("V2"), no plural s, one spelling of piercing
    const rowWords = k => k.split(' ').filter(w => w && !/^v\d+$/.test(w)).map(w => (w === 'peircing' ? 'piercing' : w.length > 3 ? w.replace(/s$/, '') : w));
    const DULL = new Set(['attack', 'damage', 'armor', 'armour', 'ap', 'piercing', 'amount', 'cooldown', 'cost', 'stamina', 'bleed', 'the', 'of', 'a']);
    const SIDE = /^(?:multiplier|buff|bonu|debuff|strategy|distance|percent|critter|duration|reduction|heal|per|second|increase|threshold|radiu)$/;
    const plainRow = w => !w.some(x => SIDE.test(x));
    const isAp = w => w.includes('ap') || w.includes('piercing');
    const KIND_ROW = {
      damage: (w, own) => w.includes('damage') && plainRow(w) && (!isAp(w) || own.includes('piercing')),
      ap: w => w.includes('damage') && plainRow(w) && isAp(w),
      bleed: w => w.includes('bleed') && plainRow(w),
      cooldown: w => w.includes('cooldown') && !w.includes('reduction') && !w.includes('buff'),
      cost: w => w.includes('cost') && !w.includes('per'),
    };

    // ---------- (v38) grabs: who can hold, latch onto or grapple whom ----------
    // One ability read as a grab: 'hold' (a clamp or carry) up to a combat weight, 'latch' (a pounce) with or without a
    // lowest weight, 'grapple' from a weight up, 'boost' (a passive that raises the carry weight); null for the rest.
    function grabOf(name, text, metrics) {
      const ms = (metrics || []).filter(m => Array.isArray(m) && typeof m[1] === 'number'), t = String(text || '');
      const num = re => { const m = ms.find(x => re.test(x[0])); return m ? m[1] : null; };
      const max = num(/^carry weight$/i), by = num(/^carry capacity buff$/i);
      if (max > 0) return { kind: 'hold', max };
      if (by > 0) return { kind: 'boost', by };
      if (/attempt to grapple a target/i.test(t)) return { kind: 'grapple', min: num(/^min combat weight$/i) };
      if (/latch onto another creature/i.test(t) || (/pounce/i.test(name) && /\bpounces? (?:on|any)\b/i.test(t))) return { kind: 'latch', min: num(/^min victim combat weight$/i) };
      return null;
    }
    // the rows of data/abilities.json or abilities-mods.json -> { h: { hold, latch, grapple } }, each { id, name, max or
    // min, boost: { name, by } }; a dinosaur with two holds keeps the stronger one
    function grabIndex(rows) {
      const out = {};
      for (const r of rows || []) {
        const g = grabOf(r[2], r[6], r[7]);
        if (!g) continue;
        const d = out[r[0]] || (out[r[0]] = {});
        if (g.kind === 'boost') { d.boost = { id: r[1], name: r[2], by: g.by }; continue; }
        const x = Object.assign({ id: r[1], name: r[2] }, g);
        if (!d[g.kind] || (g.kind === 'hold' && g.max > d.hold.max)) d[g.kind] = x;
      }
      for (const h in out) { const d = out[h]; if (d.hold && d.boost) d.hold.boost = d.boost; delete d.boost; if (!d.hold && !d.latch && !d.grapple) delete out[h]; }
      return out;
    }
    // can this grab take a target of that combat weight? 'yes', 'boost' (only with the carry passive) or 'no'
    function grabs(g, cw) {
      if (g.kind === 'hold') return cw <= g.max + 1e-6 ? 'yes' : g.boost && cw <= g.max + g.boost.by + 1e-6 ? 'boost' : 'no';
      return g.min == null || cw >= g.min - 1e-6 ? 'yes' : 'no';
    }

    // ---------- where two dinosaurs can meet ----------
    function zonesOf(c) {
      const h = c && c.hab;
      if (h === 'aquatic') return ['water'];
      if (h === 'semi') return ['ground', 'water'];
      if (h === 'flyer') return c.aq ? ['ground', 'air', 'water'] : ['ground', 'air'];
      return ['ground'];
    }
    function meet(a, b) {
      const za = zonesOf(a), zb = zonesOf(b);
      if (za.includes('ground') && zb.includes('ground')) return { ok: true, where: 'ground' };
      if (za.includes('water') && zb.includes('water')) return { ok: true, where: 'water' };
      return { ok: false, where: 'shore' };
    }

    // ---------- a fighter at a growth stage, in game numbers (speeds in m/s) ----------
    // (v35) o.skill: the share of its attacks that land (1, the default, is every one); o.zone: where its hits land,
    // 'body' (the default) or 'head'
    function unit(c, o) {
      o = o || {};
      const sc = o.scaler || null;
      const r = function () { if (!sc) return 1; const v = sc.apply(null, arguments); return v == null ? 1 : v; };
      const st = (c && c.st) || {};
      const missing = [];
      const atk = loadout(c, o.mode || 'all').map(a => {
        let k = 1, kp = 1, kc = 1, ks = 1, kb = 1;
        if (sc) {
          // (v38) each half by its own growth row; the ability's old-style row only when no row has its adult number
          const sit = a.variant ? a.metric : '', old = sc(a.variant ? a.abName + ' ' + a.metric : null, a.abName + ' damage');
          const v = sc.of(a.abName, 'damage', a.dmg, sit);
          const p = sc.of(a.abName, 'ap', a.pierce, sit) || (a.dmg > 0 ? null : sc.of(a.abName, 'damage', a.pierce, sit));
          if (v == null && p == null && old == null) missing.push(a.abName);
          else { k = v != null ? v : old != null ? old : p; kp = p != null ? p : k; }
          const vc = sc.of(a.abName, 'cooldown', a.cd, sit) || sc(a.abName + ' cooldown');
          if (vc > 0) kc = vc;
          const vs = sc.of(a.abName, 'cost', a.stam, sit);
          if (vs > 0) ks = vs;
          const vb = sc.of(a.abName, 'bleed', a.bleed, sit);
          if (vb > 0) kb = vb;
        }
        return Object.assign({}, a, { dmg: a.dmg * k, pierce: a.pierce * kp, cd: a.cd * kc, stam: a.stam * ks, bleed: a.bleed * kb });
      });
      const mv = r('Movement speed multiplier'), KMH = 1 / 3.6;
      return {
        h: c.h, n: c.n, c, stage: sc ? (o.stage || 5) : 5, missing,
        hp: (st.health || 0) * r('Max health'),
        cw: (st.combat_weight || 1) * r('Combat weight'),
        armor: (st.armor || 1) * r('Armor'),
        stam: (st.stamina || 0) * r('Max stamina'),
        rec: (st.stamina_recovery || 0) * r('Stamina recovery rate'),
        sprint: (st.sprint_speed || 0) * KMH * r('Sprinting speed multiplier') * mv,
        trot: (st.trot_speed || 0) * KMH * r('Trotting speed multiplier') * mv,
        sprintCost: st.sprint_stamina_cost != null ? st.sprint_stamina_cost * r('Stamina sprint cost per second') : null,
        swim: (st.swim_speed || 0) * KMH * mv,
        swimSlow: (st.normal_swim_speed || 0) * KMH * mv,
        swimCost: st.fast_swim_stamina_cost != null ? st.fast_swim_stamina_cost * r('Stamina fast swim cost per second') : null,
        fly: st.fly_speed ? st.fly_speed * KMH : 0,
        bleedHeal: (st.bleed_heal_rate || 0) * r('Bleeding heal rate'),
        atk, zones: zonesOf(c), gs: (c && c.gs) || 1,
        skill: o.skill > 0 && o.skill < 1 ? o.skill : 1, zone: o.zone === 'head' ? 'head' : 'body',
      };
    }
    // (v35) where a hit lands, as the Stats guide lists it: head ×1.2, body ×1; the armored ceratopsians take no
    // extra damage to the head
    const HEAD = 1.2, NO_HEAD = { albertaceratops: 1, eotriceratops: 1, styracosaurus: 1 };
    const zoneMul = (A, D) => (A.zone === 'head' && !NO_HEAD[D.h] ? HEAD : 1);
    // (v38) the armor-piercing part skips armor and combat weight
    const hitOn = (a, A, D) => ((a.dmg || 0) / (D.armor || 1) * (A.cw || 1) / (D.cw || 1) + (a.pierce || 0)) * zoneMul(A, D);
    // bleed a hit leaves (the official wiki: attacker weight ÷ victim weight × the bleed number; it ignores armor)
    const bleedOn = (a, A, D) => (a.bleed || 0) * (A.cw || 1) / (D.cw || 1);

    // ---------- the fight ----------
    // nA of A against nB of B; each side hits one enemy at a time. A dinosaur makes one attack at a time, at the
    // pace of its fastest attack, and each time uses the ready attack that deals the most damage for the time it
    // takes (a charged attack takes its charge time and lands at the end of it). Stamina costs come out of the
    // stamina bar, which refills at the stamina recovery rate. Hits that land at the same moment land together.
    // (v34) Groups of different dinosaurs: GA and GB list { U, n } (n of the dinosaur U, at its stage), in the order
    // they were added. Each side still hits one enemy at a time, the first one standing in that order. sim(A, nA, B,
    // nB) below is this fight with one kind of dinosaur on each side, exactly as before.
    // (v35) A dinosaur with a skill under 1 misses some attacks: each attack lands if a random number (opt.rng, or a
    // fixed seed, so the same fight always plays out the same way) is under its skill. A miss still takes the
    // attack's time, cooldown and stamina. opt.ambush { side: 'a' or 'b', pose: 1, 2 or 4 }: that side's dinosaurs
    // open with their biggest hit before the others react, on a target standing (×1), sitting (×2) or sleeping (×4);
    // the opening hits always land, and after them the fight goes on as usual.
    function simGroups(GA, GB, opt) {
      opt = opt || {};
      const LIMIT = opt.limit || 600, wantLog = !!opt.log;
      const rng = opt.rng || ((GA || []).concat(GB || []).some(g => g.U.skill < 1) ? seeded(1) : null);
      const mk = (G, side) => {
        const out = [];
        (G || []).forEach((g, k) => {
          const U = g.U, n = Math.max(1, g.n | 0);
          const pace = Math.min.apply(null, U.atk.map(a => (a.cd > 0 ? a.cd : Infinity)).concat([Infinity]));
          for (let j = 0; j < n; j++) out.push({ U, side, i: out.length, k, hp: U.hp, stam: U.stam, last: 0, ready: U.atk.map(() => 0), next: 0, pace, alive: U.hp > 0, hits: {}, bleed: 0, missed: 0 });
        });
        return out;
      };
      const S = { a: mk(GA, 'a'), b: mk(GB, 'b') };
      const foe = x => S[x.side === 'a' ? 'b' : 'a'].find(y => y.alive);
      const anyAlive = s => S[s].some(x => x.alive);
      const regen = (x, t) => { if (x.U.rec > 0) x.stam = Math.min(x.U.stam, x.stam + x.U.rec * (t - x.last)); x.last = t; };
      const choose = (x, y, t) => {
        let best = -1, bv = 0;
        x.U.atk.forEach((a, k) => {
          if (x.ready[k] > t + 1e-9 || x.stam + 1e-9 < (a.stam || 0)) return;
          const v = hitOn(a, x.U, y.U) / Math.max(x.pace, a.charge || 0);
          if (v > bv) { bv = v; best = k; }
        });
        return best;
      };
      const wake = (x, t) => {
        let w = Infinity;
        x.U.atk.forEach((a, k) => {
          let at = Math.max(x.ready[k], t);
          const need = (a.stam || 0) - x.stam;
          if (need > 1e-9) { if (!(x.U.rec > 0) || a.stam > x.U.stam) return; at = Math.max(at, t + need / x.U.rec); }
          w = Math.min(w, at);
        });
        return w;
      };
      const pend = [], log = [];
      let t = 0, guard = 0, timedOut = false;
      // (v35) the ambush: each ambusher's biggest hit on the first enemy standing, all at the very start
      const am = opt.ambush;
      if (am && (am.side === 'a' || am.side === 'b')) {
        const pose = am.pose === 2 || am.pose === 4 ? am.pose : 1, dmgTo = new Map(), batch = [];
        for (const x of S[am.side]) {
          const y = foe(x);
          if (!x.alive || !y) continue;
          let best = -1, bv = 0;
          x.U.atk.forEach((a, k) => { if ((a.stam || 0) > x.stam + 1e-9) return; const v = hitOn(a, x.U, y.U); if (v > bv) { bv = v; best = k; } });
          if (best < 0) continue;
          const a = x.U.atk[best], d = bv * pose, bl = bleedOn(a, x.U, y.U);
          x.stam -= a.stam || 0;
          x.ready[best] = a.cd;
          x.next = x.pace;
          dmgTo.set(y, (dmgTo.get(y) || 0) + d);
          y.bleed += bl;
          x.hits[a.id] = (x.hits[a.id] || 0) + 1;
          if (wantLog) batch.push({ side: x.side, i: x.i, a: a.name, ab: a.ab, abName: a.abName, d, bl, y });
        }
        for (const [y, d] of dmgTo) { y.hp -= d; if (y.hp <= 1e-9) { y.hp = 0; y.alive = false; } }
        if (wantLog) for (const e of batch) log.push({ t: 0, side: e.side, i: e.i, a: e.a, ab: e.ab, abName: e.abName, d: e.d, bl: e.bl, to: e.y.i, left: e.y.hp, dead: !e.y.alive, amb: pose });
      }
      while (anyAlive('a') && anyAlive('b')) {
        if (++guard > 100000) { timedOut = true; break; }
        let tn = Infinity;
        for (const s of ['a', 'b']) for (const x of S[s]) if (x.alive && x.next < tn) tn = x.next;
        for (const p of pend) if (p.t < tn) tn = p.t;
        if (!isFinite(tn) || tn > LIMIT) { timedOut = true; t = isFinite(tn) ? LIMIT : t; break; }
        t = tn;
        const hits = [];
        for (let i = pend.length - 1; i >= 0; i--) if (pend[i].t <= t + 1e-9) { const p = pend.splice(i, 1)[0]; if (p.x.alive) hits.push(p); }
        for (const s of ['a', 'b']) for (const x of S[s]) {
          if (!x.alive || x.next > t + 1e-9) continue;
          const y = foe(x);
          if (!y) continue;
          regen(x, t);
          const k = choose(x, y, t);
          if (k < 0) { const w = wake(x, t); x.next = w > t + 1e-6 ? w : t + 0.05; continue; }
          const a = x.U.atk[k];
          x.stam -= a.stam || 0;
          const land = t + (a.charge || 0);
          x.ready[k] = land + a.cd;
          x.next = t + Math.max(x.pace, a.charge || 0);
          if (a.charge) pend.push({ t: land, x, k }); else hits.push({ t, x, k });
        }
        const dmgTo = new Map(), batch = [];
        for (const h of hits) {
          const y = foe(h.x);
          if (!y) continue;
          // (v35) a miss
          if (rng && h.x.U.skill < 1 && rng() >= h.x.U.skill) {
            h.x.missed++;
            if (wantLog) batch.push({ t, side: h.x.side, i: h.x.i, a: h.x.U.atk[h.k].name, ab: h.x.U.atk[h.k].ab, abName: h.x.U.atk[h.k].abName, d: 0, bl: 0, y, miss: true });
            continue;
          }
          const a = h.x.U.atk[h.k], d = hitOn(a, h.x.U, y.U), bl = bleedOn(a, h.x.U, y.U);
          dmgTo.set(y, (dmgTo.get(y) || 0) + d);
          y.bleed += bl;
          h.x.hits[a.id] = (h.x.hits[a.id] || 0) + 1;
          if (wantLog) batch.push({ t, side: h.x.side, i: h.x.i, a: a.name, ab: a.ab, abName: a.abName, d, bl, y });
        }
        for (const [y, d] of dmgTo) { y.hp -= d; if (y.hp <= 1e-9) { y.hp = 0; y.alive = false; } }
        if (wantLog) for (const e of batch) { const x = { t: e.t, side: e.side, i: e.i, a: e.a, ab: e.ab, abName: e.abName, d: e.d, bl: e.bl, to: e.y.i, left: e.y.hp, dead: !e.y.alive && !e.miss }; if (e.miss) x.miss = true; log.push(x); }
      }
      const aA = anyAlive('a'), aB = anyAlive('b');
      const winner = aA && !aB ? 'a' : aB && !aA ? 'b' : !aA && !aB ? 'even' : null;
      const sum = s => S[s].reduce((n, x) => n + x.hp, 0);
      const uses = s => { const u = {}; for (const x of S[s]) for (const k in x.hits) u[k] = (u[k] || 0) + x.hits[k]; return u; };
      // (v34) full: the side's starting health; who: each fighter's place in the list (GA/GB); kinds: per dinosaur
      // in the list, how many, each one's health, the health left and how many still stand; uses per kind too
      const side = (s, G) => {
        const L = S[s];
        const kinds = (G || []).map((g, k) => {
          const mine = L.filter(x => x.k === k), u = {};
          for (const x of mine) for (const id in x.hits) u[id] = (u[id] || 0) + x.hits[id];
          return { n: mine.length, hp: g.U.hp, left: mine.reduce((n, x) => n + x.hp, 0), alive: mine.filter(x => x.alive).length, uses: u, missed: mine.reduce((n, x) => n + x.missed, 0) };
        });
        const full = L.reduce((n, x) => n + x.U.hp, 0);
        return { n: L.length, hp: L.length ? full / L.length : 0, full, left: sum(s), alive: L.filter(x => x.alive).length, uses: uses(s), each: L.map(x => x.hp), who: L.map(x => x.k), kinds, missed: L.reduce((n, x) => n + x.missed, 0) };
      };
      return { winner, end: t, timedOut: timedOut && !winner, a: side('a', GA), b: side('b', GB), log };
    }
    // nA of A against nB of B (the matchup, counters, tournaments, records and the Discord bot)
    function sim(A, nA, B, nB, opt) {
      const r = simGroups([{ U: A, n: nA }], [{ U: B, n: nB }], opt);
      r.a.hp = A.hp; r.b.hp = B.hp;
      return r;
    }

    // ---------- (v35) misses: the same fight replayed with different misses ----------
    // a small seeded random number generator (mulberry32): the same seed, the same numbers, on every device
    function seeded(seed) {
      let a = seed >>> 0;
      return function () {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }
    const chancy = G => (G || []).some(g => g.U.skill < 1);
    const REPLAYS = 200;
    // a share of the replays as the site writes it: never 100% or 0% unless it's all or none of them
    const oddsPct = (k, n) => (k >= n ? '100%' : k <= 0 ? '0%' : Math.min(99, Math.max(1, Math.round(k / n * 100))) + '%');
    // "all 200 replays" or "64% of 200 replays"
    const ofReplays = (k, n) => (k >= n ? `all ${n} replays` : `${oddsPct(k, n)} of ${n} replays`);
    // n replays (seeds 1 to n): how often each side wins, and typical(w), the replay with outcome w ('a', 'b', 'even'
    // or 'none') that ends nearest the middle of those fights, with its fight log
    function odds(GA, GB, opt, n) {
      opt = opt || {};
      n = n || REPLAYS;
      const tally = { n, a: 0, b: 0, even: 0, none: 0 }, runs = [];
      for (let k = 1; k <= n; k++) {
        const r = simGroups(GA, GB, Object.assign({}, opt, { log: false, rng: seeded(k) }));
        const w = r.winner || 'none';
        tally[w]++;
        runs.push({ k, w, end: r.end });
      }
      // the most common outcome; a tie goes to a win over a draw, and to your side over theirs
      tally.top = ['a', 'b', 'even', 'none'].reduce((m, w) => (tally[w] > tally[m] ? w : m), 'a');
      const typical = w => {
        const pool = runs.filter(x => x.w === w).sort((p, q) => p.end - q.end || p.k - q.k);
        if (!pool.length) return null;
        const R = simGroups(GA, GB, Object.assign({}, opt, { rng: seeded(pool[(pool.length - 1) >> 1].k) }));
        R.odds = tally;
        return R;
      };
      return { tally, typical };
    }
    // the fight as the site shows it: when every attack lands, the one fight; with misses, the typical fight of the
    // most common outcome out of 200 replays, with R.odds (how often each side won)
    function play(GA, GB, opt, n) {
      if (!chancy(GA) && !chancy(GB)) return simGroups(GA, GB, opt);
      const O = odds(GA, GB, opt, n);
      return O.typical(O.tally.top);
    }
    function playPair(A, nA, B, nB, opt, n) {
      const r = play([{ U: A, n: nA }], [{ U: B, n: nB }], opt, n);
      r.a.hp = A.hp; r.b.hp = B.hp;
      return r;
    }
    // smallest group of A that beats one B (up to max), or null; (v35) with misses, that wins at least half of 100
    // replays
    function packNeeded(A, B, max, opt) {
      const ch = A.skill < 1 || B.skill < 1;
      for (let n = 1; n <= (max || 10); n++) {
        if (!ch) { const r = sim(A, n, B, 1, opt); if (r.winner === 'a') return { n, r }; continue; }
        const O = odds([{ U: A, n }], [{ U: B, n: 1 }], opt, 100);
        if (O.tally.a * 2 >= O.tally.n) { const r = O.typical('a'); r.a.hp = A.hp; r.b.hp = B.hp; return { n, r }; }
      }
      return null;
    }

    // ---------- (v35) tournaments: shared by the tournament page, its link previews and the bot ----------
    // Single elimination, adult against adult, one on one, all attacks; when the field isn't 4, 8 or 16, the first
    // picks get byes into the second round and the rest play an opening round. o.skill: the share of attacks every
    // dinosaur lands (under 1: 200 replays per match, which goes to whoever wins more of them); o.wounds: winners
    // start their next match with the health they had left (stamina refills). A drawn match goes to more health
    // left, then the heavier dinosaur, then the earlier pick.
    function match(a, b, o, start) {
      o = o || {};
      const ua = unit(a, { skill: o.skill }), ub = unit(b, { skill: o.skill });
      const fa = start && start.get(a) != null ? start.get(a) : 1, fb = start && start.get(b) != null ? start.get(b) : 1;
      const A = fa < 1 ? Object.assign({}, ua, { hp: ua.hp * fa }) : ua, B = fb < 1 ? Object.assign({}, ub, { hp: ub.hp * fb }) : ub;
      let r, w = null, tie = false;
      if (ua.skill < 1 || ub.skill < 1) {
        const O = odds([{ U: A, n: 1 }], [{ U: B, n: 1 }], {});
        const t = O.tally;
        if (t.a !== t.b) w = t.a > t.b ? a : b;
        else { tie = true; w = ua.cw !== ub.cw ? (ua.cw > ub.cw ? a : b) : a; }
        r = O.typical(w === a ? 'a' : 'b') || O.typical(t.top);
      } else {
        r = simGroups([{ U: A, n: 1 }], [{ U: B, n: 1 }], {});
        w = r.winner === 'a' ? a : r.winner === 'b' ? b : null;
        if (!w) {
          tie = true;
          const la = r.a.left / ua.hp, lb = r.b.left / ub.hp;
          w = Math.abs(la - lb) > 1e-9 ? (la > lb ? a : b) : ua.cw !== ub.cw ? (ua.cw > ub.cw ? a : b) : a;
        }
      }
      r.a.hp = A.hp; r.b.hp = B.hp;
      // health left as a share of full health
      const left = w === a ? r.a.left / ua.hp : r.b.left / ub.hp;
      return { a, b, w, r, tie, left, start: [fa, fb], odds: r.odds || null, meet: meet(a, b).ok };
    }
    function bracket(F, o) {
      o = o || {};
      const n = F.length, health = o.wounds ? new Map() : null;
      const fight = (a, b) => { const m = match(a, b, o, health); if (health) health.set(m.w, Math.max(0, m.left)); return m; };
      let size = 1; while (size < n) size *= 2;
      const byes = size - n;
      const rounds = [];
      let cur = F.slice();
      if (byes) {
        const sat = F.slice(0, byes), rest = F.slice(byes), ms = [];
        for (let i = 0; i < rest.length; i += 2) ms.push(fight(rest[i], rest[i + 1]));
        rounds.push({ name: 'Opening round', ms, byes: sat });
        const wins = ms.map(m => m.w);
        cur = [];
        for (let i = 0; i < Math.max(sat.length, wins.length); i++) { if (i < sat.length) cur.push(sat[i]); if (i < wins.length) cur.push(wins[i]); }
      }
      while (cur.length > 1) {
        const ms = [];
        for (let i = 0; i < cur.length; i += 2) ms.push(fight(cur[i], cur[i + 1]));
        const k = cur.length;
        rounds.push({ name: k === 2 ? 'Final' : k === 4 ? 'Semifinals' : k === 8 ? 'Quarterfinals' : `Round of ${k}`, ms });
        cur = ms.map(m => m.w);
      }
      const champ = cur[0];
      const wins = rounds.reduce((t, R) => t + R.ms.filter(m => m.w === champ).length, 0);
      return { rounds, champ, wins, o };
    }

    // ---------- run or fight ----------
    // R runs, C chases, R starts gap metres ahead. Each sprints until its stamina bar is empty, then keeps sprinting
    // and trotting as stamina allows (averaged: trotting costs no stamina and the bar refills at the stamina recovery
    // rate). In water: fast swimming and normal swimming instead.
    function runPlan(U, where) {
      const fast = where === 'water' ? U.swim : U.sprint, slow = where === 'water' ? U.swimSlow : U.trot;
      const cost = where === 'water' ? U.swimCost : U.sprintCost;
      if (!(fast > 0)) return null;
      if (!(cost > 0)) return { fast, slow, T: Infinity, sus: fast };
      const T = U.stam > 0 ? U.stam / cost : 0;
      const sus = U.rec > 0 ? (U.rec * fast + cost * slow) / (cost + U.rec) : slow;
      return { fast, slow, T, sus };
    }
    const posAt = (p, t) => t <= p.T ? p.fast * t : p.fast * p.T + p.sus * (t - p.T);
    function chase(R, C, gap, where) {
      const pr = runPlan(R, where), pc = runPlan(C, where);
      if (!pr || !pc) return null;
      const g = t => gap + posAt(pr, t) - posAt(pc, t);
      const marks = [0, pr.T, pc.T].filter(x => isFinite(x) && x >= 0).sort((a, b) => a - b);
      let caught = null;
      for (let i = 0; i < marks.length && caught == null; i++) {
        const t0 = marks[i], t1 = i + 1 < marks.length ? marks[i + 1] : Infinity;
        const g0 = g(t0);
        if (g0 <= 0) { caught = t0; break; }
        const probe = isFinite(t1) ? t1 : t0 + 1;
        const slope = (g(probe) - g0) / (probe - t0);
        if (slope < 0) { const tc = t0 + g0 / -slope; if (tc <= t1 + 1e-9) caught = tc; }
      }
      return { caught: caught != null, t: caught, gap60: g(60), R: pr, C: pc, where };
    }

    return { STAGES, attacksOf, allPiercing, grabOf, grabIndex, grabs, loadout, perHit, dpsOf, cycleOf, stageScaler, zonesOf, meet, unit, hitOn, bleedOn, sim, simGroups, packNeeded, chase, runPlan, norm,
      seeded, odds, play, playPair, match, bracket, REPLAYS, HEAD, NO_HEAD, oddsPct, ofReplays };
  })();

module.exports = Fight;
