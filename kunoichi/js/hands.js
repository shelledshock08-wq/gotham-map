// Her hands, drawn over yours from the 21 hand points: black gloves, a silver bracer on the
// forearm, a silver plate and knuckle studs on the back of the hand.
//
// Touch sync: when a fingertip lands on the face, her gloved fingers are drawn on HER face in the
// same place, with a contact shadow under them, in the same frame. Seeing a touch on another face
// in sync with the touch you feel is what makes that face start to feel like yours (the
// "enfacement" illusion, Tsakiris 2008, Sforza et al. 2010); out of sync, it doesn't work, so
// this runs every frame and keeps no smoothing beyond the tracker's light filter.

import { PAL } from './karai.js';

const CHAINS = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]];
const TIPS = [4, 8, 12, 16, 20];
const GLOVE = '#18161d', GLOVE_HI = '#4b4757', STEEL = '#c9ccd6', STEEL_SH = '#7d8090', STEEL_HI = '#eef0f6';

export function handPoints(h, W, H, mirror) {
  const P = new Array(21);
  for (let i = 0; i < 21; i++) P[i] = [(mirror ? 1 - h.lm[i * 3] : h.lm[i * 3]) * W, h.lm[i * 3 + 1] * H];
  return P;
}
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
export function handSize(P) { return Math.max(dist(P[0], P[9]), dist(P[5], P[17]) * 1.25); }

function inside(pt, poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

// Fingertips resting on a face: [{ x, y, r, face }] for each tip inside the face outline, at about
// the face's depth (a hand much bigger than the face is in front of it, not on it).
export function faceTouches(handsP, faces) {
  const out = [];
  for (const P of handsP) {
    const size = handSize(P);
    for (const f of faces) {
      const ratio = size / (f.s || 1);
      if (ratio > 17 || ratio < 5) continue;
      for (const t of TIPS) {
        const tip = extendTip(P, t);
        if (inside(tip, f.oval)) out.push({ x: tip[0], y: tip[1], r: size * 0.1, face: f });
      }
    }
  }
  return out;
}

function extendTip(P, t) { return mix(P[t - 1], P[t], 1.3); }

// The shadow a touching fingertip casts on her face (drawn under the gloves, clipped to the face).
export function drawContacts(ctx, touches, light) {
  for (const t of touches) {
    ctx.save();
    ctx.beginPath();
    t.face.oval.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    ctx.closePath();
    ctx.clip();
    const cx = t.x - light[0] * t.r * 0.9, cy = t.y - light[1] * t.r * 0.9;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, t.r * 2.2);
    g.addColorStop(0, 'rgba(52, 38, 58, 0.5)');
    g.addColorStop(0.55, 'rgba(52, 38, 58, 0.22)');
    g.addColorStop(1, 'rgba(52, 38, 58, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(cx - t.r * 2.3, cy - t.r * 2.3, t.r * 4.6, t.r * 4.6);
    ctx.restore();
  }
}

// One gloved hand. elbow: the forearm's other end (from the body), or null.
export function drawHand(ctx, P, back, elbow, lw) {
  const size = handSize(P);
  if (!(size > 6)) return;
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const wrist = P[0];
  // forearm direction: toward the elbow when we have it, else straight back from the knuckles
  let dir = elbow ? [elbow[0] - wrist[0], elbow[1] - wrist[1]] : [wrist[0] - P[9][0], wrist[1] - P[9][1]];
  const dl = Math.hypot(dir[0], dir[1]) || 1;
  dir = [dir[0] / dl, dir[1] / dl];
  const nrm = [-dir[1], dir[0]];

  // bracer: a silver cuff over the wrist and forearm, two dark bands
  const len = Math.min(size * 0.95, elbow ? dl * 0.7 : size * 0.9);
  const w0 = size * 0.3, w1 = size * 0.36;
  const a = [wrist[0] - dir[0] * size * 0.06, wrist[1] - dir[1] * size * 0.06];
  const b = [wrist[0] + dir[0] * len, wrist[1] + dir[1] * len];
  const cuff = [
    [a[0] + nrm[0] * w0, a[1] + nrm[1] * w0], [b[0] + nrm[0] * w1, b[1] + nrm[1] * w1],
    [b[0] - nrm[0] * w1, b[1] - nrm[1] * w1], [a[0] - nrm[0] * w0, a[1] - nrm[1] * w0],
  ];
  const poly = (pts) => { ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath(); };
  poly(cuff);
  ctx.fillStyle = STEEL_SH;
  ctx.fill();
  ctx.save();
  ctx.clip();
  poly(cuff.map(([x, y]) => [x + nrm[0] * w0 * 0.35, y + nrm[1] * w0 * 0.35]));
  ctx.fillStyle = STEEL;
  ctx.fill();
  ctx.strokeStyle = STEEL_HI;
  ctx.lineWidth = lw * 1.2;
  ctx.beginPath();
  ctx.moveTo(a[0] + nrm[0] * w0 * 0.55, a[1] + nrm[1] * w0 * 0.55);
  ctx.lineTo(b[0] + nrm[0] * w1 * 0.55, b[1] + nrm[1] * w1 * 0.55);
  ctx.stroke();
  ctx.strokeStyle = PAL.metal;
  ctx.lineWidth = lw * 1.6;
  for (const t of [0.35, 0.7]) {
    const c = mix(a, b, t), w = w0 + (w1 - w0) * t;
    ctx.beginPath();
    ctx.moveTo(c[0] + nrm[0] * w, c[1] + nrm[1] * w);
    ctx.lineTo(c[0] - nrm[0] * w, c[1] - nrm[1] * w);
    ctx.stroke();
  }
  ctx.restore();
  poly(cuff);
  ctx.strokeStyle = PAL.ink;
  ctx.lineWidth = lw;
  ctx.stroke();

  // glove: one silhouette (ink pass under, fill pass over) so the joints merge cleanly
  const palm = [P[0], P[1], P[2], P[5], P[9], P[13], P[17]];
  const fingers = CHAINS.map((c, k) => {
    const pts = [k === 0 ? mix(P[0], P[1], 0.6) : P[c[0]], ...c.slice(1).map((i) => P[i])];
    pts[pts.length - 1] = extendTip(P, c[3]);
    const wb = size * (k === 0 ? 0.13 : k === 4 ? 0.095 : 0.11), wt = wb * 0.8;
    return { pts, wb, wt };
  });
  const strokeFingers = (extra, col) => {
    ctx.strokeStyle = col;
    for (const f of fingers) {
      for (let i = 1; i < f.pts.length; i++) {
        const w = f.wb + (f.wt - f.wb) * (i / (f.pts.length - 1));
        ctx.lineWidth = w * 2 + extra;
        ctx.beginPath();
        ctx.moveTo(f.pts[i - 1][0], f.pts[i - 1][1]);
        ctx.lineTo(f.pts[i][0], f.pts[i][1]);
        ctx.stroke();
      }
    }
  };
  const palmPath = () => { ctx.beginPath(); palm.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath(); };
  palmPath();
  ctx.lineWidth = size * 0.22 + lw * 2;
  ctx.strokeStyle = PAL.ink;
  ctx.stroke();
  strokeFingers(lw * 2, PAL.ink);
  palmPath();
  ctx.fillStyle = GLOVE;
  ctx.fill();
  ctx.lineWidth = size * 0.22;
  ctx.strokeStyle = GLOVE;
  ctx.stroke();
  strokeFingers(0, GLOVE);

  // sheen along each finger, on one side
  ctx.strokeStyle = GLOVE_HI;
  ctx.lineWidth = Math.max(1, lw * 0.8);
  for (const f of fingers) {
    const p0 = f.pts[1], p1 = f.pts[f.pts.length - 1];
    let n = [-(p1[1] - p0[1]), p1[0] - p0[0]];
    const nl = Math.hypot(n[0], n[1]) || 1;
    n = [n[0] / nl * f.wb * 0.45, n[1] / nl * f.wb * 0.45];
    ctx.beginPath();
    ctx.moveTo(p0[0] + n[0], p0[1] + n[1]);
    ctx.lineTo(mix(p0, p1, 0.85)[0] + n[0], mix(p0, p1, 0.85)[1] + n[1]);
    ctx.stroke();
  }

  if (back > 0.15) {
    // back of the hand: a silver plate and four knuckle studs
    const plate = [mix(P[0], P[5], 0.3), mix(P[5], P[9], 0.1), mix(P[0], P[9], 0.78), mix(P[13], P[17], 0.9), mix(P[0], P[17], 0.3)];
    ctx.beginPath();
    plate.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    ctx.closePath();
    ctx.fillStyle = STEEL;
    ctx.fill();
    ctx.strokeStyle = PAL.ink;
    ctx.lineWidth = lw * 0.9;
    ctx.stroke();
    ctx.strokeStyle = STEEL_SH;
    ctx.beginPath();
    const m0 = mix(P[0], P[9], 0.32), m1 = mix(P[0], P[9], 0.7);
    ctx.moveTo(m0[0], m0[1]); ctx.lineTo(m1[0], m1[1]);
    ctx.stroke();
    for (const k of [5, 9, 13, 17]) {
      ctx.beginPath();
      ctx.arc(P[k][0], P[k][1], size * 0.055, 0, Math.PI * 2);
      ctx.fillStyle = STEEL_HI;
      ctx.fill();
      ctx.strokeStyle = PAL.ink;
      ctx.lineWidth = lw * 0.7;
      ctx.stroke();
    }
  } else if (back < -0.15) {
    // palm: a soft crease
    const c0 = mix(P[5], P[0], 0.35), c1 = mix(P[17], P[0], 0.3), cc = mix(P[9], P[0], 0.55);
    ctx.strokeStyle = GLOVE_HI;
    ctx.lineWidth = Math.max(1, lw * 0.7);
    ctx.beginPath();
    ctx.moveTo(c0[0], c0[1]);
    ctx.quadraticCurveTo(cc[0], cc[1], c1[0], c1[1]);
    ctx.stroke();
  }
  ctx.restore();
}
