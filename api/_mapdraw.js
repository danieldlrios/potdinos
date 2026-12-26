'use strict';
// (v44) The map pictures: one of the four maps with only the things someone asked for, for the bot's /map and for links to the maps.
// Drawn on the server by api/og.js, from Potservers' map picture and the same live positions as the site's maps. L.mapLayers reads what to show.
const { createCanvas, Path2D } = require('@napi-rs/canvas');
const L = require('./_lib.js');
const { shText, shMark, SHC } = require('./_draw.js');

// each thing has its own color and its own shape, so that they also differ for people who can't tell the colors apart
const LOOKS = [['#ff3d9a', 'dot'], ['#ffdd3c', 'diamond'], ['#46dcff', 'square'], ['#b6ff4a', 'triangle'], ['#ffffff', 'star']];
const MARK = ['#fff1cf', 'dot'];   // a landmark: a small dot with its name
function shape(kind, x, y, r) {
  const p = new Path2D();
  if (kind === 'dot') p.arc(x, y, r, 0, Math.PI * 2);
  else if (kind === 'square') p.rect(x - r * 0.9, y - r * 0.9, r * 1.8, r * 1.8);
  else {
    const at = kind === 'diamond' ? [[0, -1.3], [1.15, 0], [0, 1.3], [-1.15, 0]] : kind === 'triangle' ? [[0, -1.3], [1.25, 0.9], [-1.25, 0.9]]
      : Array.from({ length: 10 }, (_, i) => { const a = i * Math.PI / 5, q = i % 2 ? 0.68 : 1.42; return [Math.sin(a) * q, -Math.cos(a) * q]; });
    at.forEach(([a, b], i) => (i ? p.lineTo(x + a * r, y + b * r) : p.moveTo(x + a * r, y + b * r)));
    p.closePath();
  }
  return p;
}
function spot(ctx, look, x, y, r) {
  const p = shape(look[1], x, y, r), ring = Math.max(1.5, r * 0.2), edge = Math.max(1.3, r * 0.16);
  ctx.lineJoin = 'round';
  ctx.lineWidth = 2 * (ring + edge); ctx.strokeStyle = 'rgba(8, 14, 11, .85)'; ctx.stroke(p);
  ctx.lineWidth = 2 * ring; ctx.strokeStyle = look[0] === '#ffffff' ? '#1d2a24' : '#ffffff'; ctx.stroke(p);
  ctx.fillStyle = look[0]; ctx.fill(p);
}
// how big the dots are: smaller for more of them, and smaller again where they stand close together. gap: pixels per map unit at 1600 pixels
function sizeFor(pts, gap) {
  const n = pts.length, r = n <= 12 ? 21 : n <= 40 ? 18 : n <= 90 ? 15.5 : n <= 200 ? 13 : n <= 450 ? 10.5 : n <= 900 ? 8.6 : 7;
  if (n <= 40) return r;
  const step = Math.ceil(n / 300), near = [];
  for (let i = 0; i < n; i += step) { let m = Infinity; for (let j = 0; j < n; j++) if (j !== i) { const q = Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]); if (q < m) m = q; } near.push(m); }
  near.sort((a, b) => a - b);
  return Math.min(r, Math.max(6.4, near[Math.floor(near.length * 0.3)] * gap * 0.62));
}
const count = n => n.toLocaleString('en-US');
// text with a dark edge, readable on any ground
function label(ctx, t, x, y, size, o) {
  if ('letterSpacing' in ctx) ctx.letterSpacing = (o.spacing || 0) + 'px';
  ctx.font = `700 ${size}px "DX Plex 700", sans-serif`; ctx.textAlign = o.align || 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  ctx.lineWidth = size * 0.3; ctx.strokeStyle = 'rgba(8, 14, 11, .88)'; ctx.strokeText(t, x, y);
  ctx.fillStyle = o.color || '#ffffff'; ctx.fillText(t, x, y);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
}
function widthOf(ctx, t, size, spacing) {
  if ('letterSpacing' in ctx) ctx.letterSpacing = (spacing || 0) + 'px';
  ctx.font = `700 ${size}px "DX Plex 700", sans-serif`;
  const w = ctx.measureText(t).width;
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  return w;
}

// d: the map's data (L.mapData), im: Potservers' picture of it, want: what L.mapLayers found, region: a region to zoom in on, or null
function drawMap(d, im, want, region) {
  const W = region ? 1600 : 2048, k = W / 1600, PAD = 36 * k;
  const layers = want.list.map((l, i) => ({ name: l.name, look: LOOKS[i], pts: L.spotsWithin(d, region, l.pts), rough: l.rough }));
  const marks = want.marks ? d.landmarks.filter(l => L.spotsWithin(d, region, [l.p]).length) : [];
  // the legend: what is on the map, how it looks and how many there are
  const probe = createCanvas(4, 4).getContext('2d'), items = layers.map(l => ({ l, name: l.name, n: count(l.pts.length) + (layers.length > 1 || want.marks ? '' : l.pts.length === 1 ? ' spot' : ' spots') })).concat(want.marks && layers.length ? [{ mark: true, name: 'Landmarks', n: count(marks.length) }] : [], want.more ? [{ more: true, name: `+ ${want.more} more on the site`, n: '' }] : []);
  const size = 36 * k, gap = 46 * k, rows = [];
  let x = PAD;
  for (const it of items) {
    it.nw = shText(probe, it.name, 0, 0, { weight: 600, size, max: W - PAD * 2 - 220 * k, min: 20 * k });
    it.w = (it.more ? 0 : 44 * k) + it.nw + 13 * k + shText(probe, it.n, 0, 0, { weight: 400, size });
    if (!rows.length || x + it.w > W - PAD) { rows.push([]); x = PAD; }
    it.x = x; it.row = rows.length - 1; rows[it.row].push(it); x += it.w + gap;
  }
  const head = Math.round(112 * k + (rows.length ? rows.length * 54 * k + 8 * k : 0)), foot = Math.round(50 * k), H = head + W + foot;
  const cv = createCanvas(W, H), ctx = cv.getContext('2d');
  ctx.fillStyle = '#0c1511'; ctx.fillRect(0, 0, W, H);
  shMark(ctx, PAD, 28 * k, 56 * k);
  const tx = PAD + 74 * k, tw = shText(ctx, d.name, tx, 77 * k, { font: 'd', weight: 800, size: 60 * k, upper: true, spacing: k, max: W * 0.6, min: 30 * k });
  if (region) shText(ctx, region.name, tx + tw + 22 * k, 77 * k, { font: 'd', weight: 800, size: 60 * k, upper: true, spacing: k, color: SHC.accent, max: W - PAD - (tx + tw + 22 * k), min: 24 * k });
  for (const it of items) {
    const y = 112 * k + it.row * 54 * k + 24 * k;
    if (it.more) { shText(ctx, it.name, it.x, y + 13 * k, { weight: 400, size, color: SHC.ink2 }); continue; }
    if (it.mark) spot(ctx, MARK, it.x + 17 * k, y, 9 * k); else spot(ctx, it.l.look, it.x + 17 * k, y, 13.5 * k);
    shText(ctx, it.name, it.x + 44 * k, y + 13 * k, { weight: 600, size, max: W - PAD * 2 - 220 * k, min: 20 * k });
    shText(ctx, it.n, it.x + 44 * k + it.nw + 13 * k, y + 13 * k, { weight: 400, size, color: SHC.ink2 });
  }
  // the part of the map to show, in map units (0 to 500)
  let vx = 0, vy = 0, vs = 500;
  if (region) {
    const xs = region.poly.map(p => p[0]), ys = region.poly.map(p => p[1]), full = region.poly.length > 2;
    const b = full ? [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] : [region.c[0] - 45, region.c[1] - 45, region.c[0] + 45, region.c[1] + 45];
    vs = Math.min(500, Math.max(56, Math.max(b[2] - b[0], b[3] - b[1]) * 1.14));
    vx = Math.max(0, Math.min(500 - vs, (b[0] + b[2]) / 2 - vs / 2)); vy = Math.max(0, Math.min(500 - vs, (b[1] + b[3]) / 2 - vs / 2));
  }
  const X = u => (u - vx) / vs * W, Y = v => head + (v - vy) / vs * W;
  ctx.save(); ctx.beginPath(); ctx.rect(0, head, W, W); ctx.clip();
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  const iw = im.naturalWidth || im.width, ih = im.naturalHeight || im.height;
  ctx.drawImage(im, vx / 500 * iw, vy / 500 * ih, vs / 500 * iw, vs / 500 * ih, 0, head, W, W);
  const line = r => { const p = new Path2D(); r.poly.forEach((q, i) => (i ? p.lineTo(X(q[0]), Y(q[1])) : p.moveTo(X(q[0]), Y(q[1])))); p.closePath(); return p; };
  if (region && region.poly.length > 2) {
    // everything around the region in the shade
    const p = new Path2D(); p.rect(0, head, W, W); p.addPath(line(region));
    ctx.fillStyle = 'rgba(8, 14, 11, .5)'; ctx.fill(p, 'evenodd');
  } else if (layers.length) { ctx.fillStyle = 'rgba(8, 14, 11, .12)'; ctx.fillRect(0, head, W, W); }
  if (want.names) for (const r of d.regions) if (r.poly.length > 2 && r !== region) {
    const p = line(r); ctx.lineJoin = 'round';
    ctx.lineWidth = 4 * k; ctx.strokeStyle = 'rgba(8, 14, 11, .35)'; ctx.stroke(p);
    ctx.lineWidth = 1.6 * k; ctx.strokeStyle = 'rgba(255, 255, 255, .5)'; ctx.stroke(p);
  }
  if (region && region.poly.length > 2) { const p = line(region); ctx.lineJoin = 'round'; ctx.lineWidth = 8 * k; ctx.strokeStyle = 'rgba(8, 14, 11, .7)'; ctx.stroke(p); ctx.lineWidth = 4 * k; ctx.strokeStyle = SHC.accent; ctx.stroke(p); }
  // the thing with the most spots at the bottom
  for (const l of layers) l.r = sizeFor(l.pts, 1600 / vs) * k;
  for (const l of layers.slice().sort((a, b) => b.pts.length - a.pts.length)) {
    for (const p of l.pts.slice().sort((a, b) => a[1] - b[1])) spot(ctx, l.look, X(p[0]), Y(p[1]), l.r);
  }
  // names: one that would cover another moves up or down a little
  const taken = [], hits = (b, list) => list.some(t => b[0] < t[2] && b[2] > t[0] && b[1] < t[3] && b[3] > t[1]);
  const all = layers.reduce((n, l) => n + l.pts.length, 0), dots = all > 160 ? [] : layers.flatMap(l => { const r = l.r * 1.1; return l.pts.map(p => [X(p[0]) - r, Y(p[1]) - r, X(p[0]) + r, Y(p[1]) + r]); });
  const put = (t, x0, y0, s, o, tries) => {
    const w = widthOf(ctx, t, s, o.spacing) + s * 0.4, h = s * 1.24;
    const at = tries(w, h).map(([dx, dy]) => {
      const cx = Math.max(w / 2 + 6 * k, Math.min(W - w / 2 - 6 * k, x0 + dx)), cy = Math.max(head + h / 2 + 6 * k, Math.min(head + W - h / 2 - 6 * k, y0 + dy));
      return [cx, cy, [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2]];
    }).filter(a => !hits(a[2], taken)), a = at.find(q => !hits(q[2], dots)) || at[0];
    if (a) { taken.push(a[2]); label(ctx, t, a[0], a[1], s, o); }
  };
  const seen = p => p[0] >= vx && p[1] >= vy && p[0] <= vx + vs && p[1] <= vy + vs;
  if (want.names) {
    const R = d.regions.filter(r => r !== region && seen(r.c)).sort((a, b) => b.a - a.a), s = (R.length > 40 ? 21 : R.length > 28 ? 24 : 27) * k;
    for (const r of R) put(r.name.toUpperCase(), X(r.c[0]), Y(r.c[1]), s, { spacing: 0.8 * k }, (w, h) => [0, -0.6, 0.6, -1, 1, -1.5, 1.5, -2, 2, -2.6, 2.6, -3.2, 3.2].map(n => [0, n * h]));
  }
  if (marks.length) {
    const s = (marks.length > 45 ? 18 : 21) * k, r = 7 * k;
    for (const l of marks) { spot(ctx, MARK, X(l.p[0]), Y(l.p[1]), r); taken.push([X(l.p[0]) - r, Y(l.p[1]) - r, X(l.p[0]) + r, Y(l.p[1]) + r]); }
    for (const l of marks) put(l.name, X(l.p[0]), Y(l.p[1]), s, { color: '#ffe0a8' }, (w, h) => [[0, h * 0.5 + r + 3 * k], [0, -h * 0.5 - r - 3 * k], [w / 2 + r + 3 * k, 0], [-w / 2 - r - 3 * k, 0], [w / 2, h * 0.5 + r], [-w / 2, h * 0.5 + r], [w / 2, -h * 0.5 - r], [-w / 2, -h * 0.5 - r]]);
  }
  ctx.restore();
  const fy = H - 17 * k, ink = { size: 23 * k, color: SHC.ink2 };
  shText(ctx, `potdinos.com/maps/${d.id}`, PAD, fy, Object.assign({}, ink, { weight: 600, color: SHC.ink }));
  shText(ctx, layers.length && layers.every(l => l.rough) && !want.marks ? 'Map picture via Potservers' : 'Map and positions via Potservers', W - PAD, fy, Object.assign({ align: 'right' }, ink));
  return cv;
}
module.exports = { drawMap };
