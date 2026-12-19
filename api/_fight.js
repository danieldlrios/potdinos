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
          const cdOf = pre => { const m = (pre && named(pre, 'cooldown', 'cooldown')) || named('', 'cooldown', 'cooldown'); return m && m[1] > 0 ? m[1] : null; };
          const stamOf = pre => { const m = (pre && named(pre, 'stamina_cost', 'stamina cost')) || named('', 'stamina_cost', 'stamina cost'); return m && m[1] > 0 ? m[1] : 0; };
          const charge = ms.find(m => kindOf(m) === 'full_charge' && m[1] > 0);
          const bleed = ms.find(m => kindOf(m) === 'bleed' && /^bleed$/i.test(m[0]) && m[1] > 0);
          const venom = ms.find(m => kindOf(m) === 'venom' && /^venom$/i.test(m[0]) && m[1] > 0);
          const label = top ? `${top[1]}: ${ab[1]}` : ab[1];
          const base = {
            ab: ab[0], abName: ab[1], key: top ? top[0] : ab[0], slot: ab[2], starter: !!ab[4], sub: !!top,
            charge: charge ? charge[1] : 0, bleed: bleed ? bleed[1] : 0, venom: venom ? venom[1] : 0,
          };
          const plain = ms.find(m => /^damage$/i.test(m[0]) && m[1] > 0);
          const pierce = ms.find(m => /^piercing damage$/i.test(m[0]) && m[1] > 0);
          if (plain || pierce) out.push(Object.assign({ id: ab[0], name: label, metric: (plain || pierce)[0], dmg: plain ? plain[1] : 0, pierce: pierce ? pierce[1] : 0, cd: cdOf(''), stam: stamOf(''), variant: false, cond: null }, base));
          for (const m of ms) {
            if (kindOf(m) !== 'damage' || !(m[1] > 0) || /^(damage|piercing damage)$/i.test(m[0])) continue;
            const ap = /pierc|peirc|\bap\b/i.test(m[0]);
            const pre = String(m[0]).replace(/\s*damage$/i, '');
            out.push(Object.assign({ id: ab[0] + '~' + m[0], name: `${label} (${m[0]})`, metric: m[0], dmg: ap ? 0 : m[1], pierce: ap ? m[1] : 0, cd: cdOf(pre), stam: stamOf(pre), variant: true, cond: m[4] || null }, base));
          }
          walk(ab[7], top || ab);
        }
      };
      walk(c.ab, null);
      try { Object.defineProperty(c, '__fx', { value: out, enumerable: false, configurable: true }); } catch (e) { /* frozen object */ }
      return out;
    }

    // extra damage numbers that only apply in some situations (on a pounced, latched or clamped target, in water...)
    const SITUATIONAL = /pounc|latch|clamp|ambush|water|ground|flying|aerial|\bair\b|div(e|ing)|carr|drop|mount|swim|surface|night|stack/i;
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
      const rows = new Map();
      let zero = false;
      for (const t of curves) for (const r of (t && t.rows) || []) {
        const pts = (r.points || []).map(p => ({ x: +p.x, y: +p.y })).filter(p => isFinite(p.x) && isFinite(p.y)).sort((a, b) => a.x - b.x);
        if (!pts.length) continue;
        if (pts.some(p => p.x === 0)) zero = true;
        const k = norm(r.name || r.id);
        if (k && !rows.has(k)) rows.set(k, pts);
      }
      if (!rows.size) return null;
      const x = zero ? stage - 1 : stage, xa = zero ? 4 : 5;
      return function () {
        for (let i = 0; i < arguments.length; i++) {
          const pts = arguments[i] && rows.get(norm(arguments[i]));
          if (!pts) continue;
          const a = curveAt(pts, xa), v = curveAt(pts, x);
          if (a && isFinite(v)) return v / a;
        }
        return null;
      };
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
    function unit(c, o) {
      o = o || {};
      const sc = o.scaler || null;
      const r = function () { if (!sc) return 1; const v = sc.apply(null, arguments); return v == null ? 1 : v; };
      const st = (c && c.st) || {};
      const missing = [];
      const atk = loadout(c, o.mode || 'all').map(a => {
        let k = 1, kc = 1;
        if (sc) {
          const v = sc(a.variant ? a.abName + ' ' + a.metric : null, a.abName + ' damage');
          if (v == null) missing.push(a.abName); else k = v;
          const vc = sc(a.abName + ' cooldown');
          if (vc != null && vc > 0) kc = vc;
        }
        return Object.assign({}, a, { dmg: a.dmg * k, pierce: a.pierce * k, cd: a.cd * kc });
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
      };
    }
    const hitOn = (a, A, D) => ((a.dmg || 0) / (D.armor || 1) + (a.pierce || 0)) * (A.cw || 1) / (D.cw || 1);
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
    function simGroups(GA, GB, opt) {
      opt = opt || {};
      const LIMIT = opt.limit || 600, wantLog = !!opt.log;
      const mk = (G, side) => {
        const out = [];
        (G || []).forEach((g, k) => {
          const U = g.U, n = Math.max(1, g.n | 0);
          const pace = Math.min.apply(null, U.atk.map(a => (a.cd > 0 ? a.cd : Infinity)).concat([Infinity]));
          for (let j = 0; j < n; j++) out.push({ U, side, i: out.length, k, hp: U.hp, stam: U.stam, last: 0, ready: U.atk.map(() => 0), next: 0, pace, alive: U.hp > 0, hits: {}, bleed: 0 });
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
          const a = h.x.U.atk[h.k], d = hitOn(a, h.x.U, y.U), bl = bleedOn(a, h.x.U, y.U);
          dmgTo.set(y, (dmgTo.get(y) || 0) + d);
          y.bleed += bl;
          h.x.hits[a.id] = (h.x.hits[a.id] || 0) + 1;
          if (wantLog) batch.push({ t, side: h.x.side, i: h.x.i, a: a.name, ab: a.ab, abName: a.abName, d, bl, y });
        }
        for (const [y, d] of dmgTo) { y.hp -= d; if (y.hp <= 1e-9) { y.hp = 0; y.alive = false; } }
        if (wantLog) for (const e of batch) { log.push({ t: e.t, side: e.side, i: e.i, a: e.a, ab: e.ab, abName: e.abName, d: e.d, bl: e.bl, to: e.y.i, left: e.y.hp, dead: !e.y.alive }); }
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
          return { n: mine.length, hp: g.U.hp, left: mine.reduce((n, x) => n + x.hp, 0), alive: mine.filter(x => x.alive).length, uses: u };
        });
        const full = L.reduce((n, x) => n + x.U.hp, 0);
        return { n: L.length, hp: L.length ? full / L.length : 0, full, left: sum(s), alive: L.filter(x => x.alive).length, uses: uses(s), each: L.map(x => x.hp), who: L.map(x => x.k), kinds };
      };
      return { winner, end: t, timedOut: timedOut && !winner, a: side('a', GA), b: side('b', GB), log };
    }
    // nA of A against nB of B (the matchup, counters, tournaments, records and the Discord bot)
    function sim(A, nA, B, nB, opt) {
      const r = simGroups([{ U: A, n: nA }], [{ U: B, n: nB }], opt);
      r.a.hp = A.hp; r.b.hp = B.hp;
      return r;
    }

    // smallest group of A that beats one B (up to max), or null
    function packNeeded(A, B, max) {
      for (let n = 1; n <= (max || 10); n++) { const r = sim(A, n, B, 1); if (r.winner === 'a') return { n, r }; }
      return null;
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

    return { STAGES, attacksOf, loadout, perHit, dpsOf, cycleOf, stageScaler, zonesOf, meet, unit, hitOn, bleedOn, sim, simGroups, packNeeded, chase, runPlan, norm };
  })();

module.exports = Fight;
