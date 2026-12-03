// Karai's head, drawn as a vector puppet every frame.
// Facial features follow the tracked landmarks directly (so blinks, smirks,
// talking and glares are yours); hair, ears and piercings live in head space
// (cm, see geom.js and canonical.js: +x = her left, +y = up, +z = toward the
// camera) and are projected with the fitted head pose, so they turn with you.
// The long front locks have spring physics.

import { project, rotate, projectEllipsoid, clamp, lerp, smoothstep } from './geom.js';

const TAU = Math.PI * 2;

// Sampled from the show's frames.
export const PAL = {
  ink: '#000000',
  skin: '#ece0d9', skinShade: '#c3b0b8', skinDeep: '#8f7787',
  hair: '#26232c', hairShade: '#121016', hairDeep: '#4b4757', hairHi: '#6a6680',
  shadow: 'rgba(84, 70, 104, 0.34)',
  iris: '#c48a2c', irisDeep: '#6e4210', pupil: '#1c0f05', sclera: '#f3efe9',
  lips: '#8b1d2e', lipHi: '#c84d5d', mouth: '#3a0b13', teeth: '#f1eee8', tongue: '#b04a58',
  red: '#c71f31', redDeep: '#8a0f1e',
  metal: '#2c2c35', metalHi: '#c9ccd6',
  smoke: '#8b879f', smokeShade: '#5f5a77', smokeHi: '#c2bfd3',
  steel: '#e9edf7',
};

const OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377,
  152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
// lower jaw: pulled in toward the chin for her narrow, pointed face
const JAW = new Map([[397, 0.06], [365, 0.1], [379, 0.13], [378, 0.15], [400, 0.14], [377, 0.1],
  [148, 0.1], [176, 0.14], [149, 0.15], [150, 0.13], [136, 0.1], [172, 0.06]]);
const EYES = [
  { // subject's right eye (the beauty mark sits under this one)
    upper: [33, 246, 161, 160, 159, 158, 157, 173, 133],
    lower: [33, 7, 163, 144, 145, 153, 154, 155, 133],
    iris: 468, ring: [469, 470, 471, 472], outer: 33, inner: 133, lowMid: 145,
    brow: [70, 63, 105, 66, 107], blink: 'eyeBlinkRight', wide: 'eyeWideRight', mole: true,
  },
  { // subject's left eye
    upper: [263, 466, 388, 387, 386, 385, 384, 398, 362],
    lower: [263, 249, 390, 373, 374, 380, 381, 382, 362],
    iris: 473, ring: [474, 475, 476, 477], outer: 263, inner: 362, lowMid: 374,
    brow: [300, 293, 334, 296, 336], blink: 'eyeBlinkLeft', wide: 'eyeWideLeft', mole: false,
  },
];
const LIP_OUT_U = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291];
const LIP_OUT_L = [291, 375, 321, 405, 314, 17, 84, 181, 91, 146, 61];
const LIP_IN_U = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308];
const LIP_IN_L = [308, 324, 318, 402, 317, 14, 87, 178, 88, 95, 78];

// Approximate skull surface: z of the forehead/temples for a head-space (x, y).
function headZ(x, y) {
  const u = x / 8.4, v = (y - 1.0) / 11.5;
  const k = Math.max(0.02, 1 - u * u - v * v);
  return -3.6 + 9.6 * Math.sqrt(k);
}
const H = (x, y, dz = 0.75) => [x, y, headZ(x, y) + dz];

// ---------- path helpers ----------

// Smooth curve through points (quadratic segments via midpoints). pts = [[x,y],...]
function smooth(ctx, pts, closed, moveTo = true) {
  const n = pts.length;
  if (n < 2) return;
  if (closed) {
    const a = pts[n - 1], b = pts[0];
    ctx.moveTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    for (let i = 0; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n];
      ctx.quadraticCurveTo(p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
    }
    ctx.closePath();
    return;
  }
  if (moveTo) ctx.moveTo(pts[0][0], pts[0][1]);
  else ctx.lineTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < n - 1; i++) {
    const p = pts[i], q = pts[i + 1];
    ctx.quadraticCurveTo(p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
  }
  ctx.lineTo(pts[n - 1][0], pts[n - 1][1]);
}

// Filled shape from a centerline with per-point half widths (tapered brush stroke).
function taper(ctx, pts, widths) {
  const n = pts.length;
  const L = [], R = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    let tx = b[0] - a[0], ty = b[1] - a[1];
    const d = Math.hypot(tx, ty) || 1;
    tx /= d; ty /= d;
    const w = widths[i];
    L.push([pts[i][0] - ty * w, pts[i][1] + tx * w]);
    R.push([pts[i][0] + ty * w, pts[i][1] - tx * w]);
  }
  ctx.beginPath();
  smooth(ctx, L, false);
  smooth(ctx, R.reverse(), false, false);
  ctx.closePath();
}

const mix2 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

function quadPoint(p0, c, p1, t) {
  const a = mix2(p0, c, t), b = mix2(c, p1, t);
  return mix2(a, b, t);
}

// Catmull-Rom resample of a polyline: returns [[x,y,w],...]
function catmull(nodes, widths, per = 5) {
  const out = [];
  const n = nodes.length;
  for (let i = 0; i < n - 1; i++) {
    const p0 = nodes[Math.max(0, i - 1)], p1 = nodes[i], p2 = nodes[i + 1], p3 = nodes[Math.min(n - 1, i + 2)];
    for (let k = 0; k < per; k++) {
      const t = k / per, t2 = t * t, t3 = t2 * t;
      const f = (a, b, c, d) => 0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1]), lerp(widths[i], widths[i + 1], t)]);
    }
  }
  out.push([nodes[n - 1][0], nodes[n - 1][1], widths[n - 1]]);
  return out;
}

// ---------- hair strands with spring physics ----------

export class Strand {
  // nodes: head-space rest positions; widths: half widths in cm
  constructor(nodes, widths, opts = {}) {
    this.rest = nodes;
    this.widths = widths;
    this.n = nodes.length;
    this.p = new Float32Array(this.n * 2);
    this.q = new Float32Array(this.n * 2);
    this.t = new Float32Array(this.n * 2);
    this.ready = false;
    this.stiff = opts.stiff || 0.18;
    this.tips = opts.tips || 1;
  }
  reset() { this.ready = false; }
  step(F) {
    const { n, p, q, t } = this;
    for (let i = 0; i < n; i++) {
      const r = this.rest[i];
      const s = project(F.pose, r[0], r[1], r[2]);
      t[i * 2] = s[0];
      t[i * 2 + 1] = s[1];
    }
    if (!this.ready) {
      p.set(t); q.set(t);
      this.ready = true;
      return;
    }
    const dt = clamp(F.dt, 1 / 120, 1 / 15);
    const g = 420 * F.s * dt * dt;
    for (let i = 1; i < n; i++) {
      const j = i * 2;
      const vx = (p[j] - q[j]) * 0.84, vy = (p[j + 1] - q[j + 1]) * 0.84;
      q[j] = p[j]; q[j + 1] = p[j + 1];
      p[j] += vx; p[j + 1] += vy + g;
      const k = this.stiff * (1 - 0.45 * (i / (n - 1)));
      p[j] += (t[j] - p[j]) * k;
      p[j + 1] += (t[j + 1] - p[j + 1]) * k;
    }
    p[0] = q[0] = t[0];
    p[1] = q[1] = t[1];
    for (let it = 0; it < 3; it++) {
      for (let i = 0; i < n - 1; i++) {
        const a = i * 2, b = a + 2;
        const dx = p[b] - p[a], dy = p[b + 1] - p[a + 1];
        const d = Math.hypot(dx, dy) || 1e-6;
        const L = Math.hypot(t[b] - t[a], t[b + 1] - t[a + 1]);
        const diff = (d - L) / d;
        if (i === 0) {
          p[b] -= dx * diff; p[b + 1] -= dy * diff;
        } else {
          p[a] += dx * diff * 0.5; p[a + 1] += dy * diff * 0.5;
          p[b] -= dx * diff * 0.5; p[b + 1] -= dy * diff * 0.5;
        }
      }
    }
  }
  draw(ctx, F) {
    const nodes = [], widths = [];
    for (let i = 0; i < this.n; i++) {
      nodes.push([this.p[i * 2], this.p[i * 2 + 1]]);
      widths.push(this.widths[i] * F.s);
    }
    drawRibbon(ctx, F, catmull(nodes, widths, 5), this);
  }
}

// Sleek black lock: flat fill, a shaded edge, one blue-grey sheen line, and sharp point(s).
function drawRibbon(ctx, F, S, opt) {
  const n = S.length;
  const Lp = [], Rp = [], Tn = [];
  for (let i = 0; i < n; i++) {
    const a = S[Math.max(0, i - 1)], b = S[Math.min(n - 1, i + 1)];
    let tx = b[0] - a[0], ty = b[1] - a[1];
    const d = Math.hypot(tx, ty) || 1;
    tx /= d; ty /= d;
    Tn.push([tx, ty]);
    const w = S[i][2];
    Lp.push([S[i][0] - ty * w, S[i][1] + tx * w]);
    Rp.push([S[i][0] + ty * w, S[i][1] - tx * w]);
  }
  const e = S[n - 1], te = Tn[n - 1], we = Math.max(e[2], F.s * 0.25);
  const nx = -te[1], ny = te[0];
  const tips = [];
  const k = opt.tips;
  for (let j = 0; j <= 2 * k; j++) {
    const off = lerp(we, -we, j / (2 * k));
    if (j % 2 === 1) {
      const len = we * (k === 1 ? 3.2 : 1.4 + 0.6 * Math.abs(Math.sin(j * 1.7 + 0.6)));
      tips.push([e[0] + nx * off + te[0] * len, e[1] + ny * off + te[1] * len]);
    } else if (j > 0 && j < 2 * k) {
      tips.push([e[0] + nx * off, e[1] + ny * off]);
    }
  }
  const outlinePath = () => {
    ctx.beginPath();
    smooth(ctx, Lp, false);
    for (const p of tips) ctx.lineTo(p[0], p[1]);
    smooth(ctx, Rp.slice().reverse(), false, false);
  };
  ctx.save();
  outlinePath();
  ctx.closePath();
  ctx.fillStyle = PAL.hair;
  ctx.fill();
  ctx.clip();
  // shaded side
  const inner = [];
  for (let i = 0; i < n; i++) inner.push([S[i][0] + Tn[i][1] * S[i][2] * 0.25, S[i][1] - Tn[i][0] * S[i][2] * 0.25]);
  ctx.beginPath();
  smooth(ctx, inner, false);
  const f0 = [e[0] + te[0] * we * 6 + nx * we * 0.3, e[1] + te[1] * we * 6 + ny * we * 0.3];
  const f1 = [e[0] + te[0] * we * 6 - nx * we * 3, e[1] + te[1] * we * 6 - ny * we * 3];
  ctx.lineTo(f0[0], f0[1]);
  ctx.lineTo(f1[0], f1[1]);
  smooth(ctx, Rp.slice().reverse(), false, false);
  ctx.closePath();
  ctx.fillStyle = PAL.hairShade;
  ctx.fill();
  // sheen
  const pts = [];
  for (let i = 1; i < n - 2; i++) pts.push([S[i][0] - Tn[i][1] * S[i][2] * 0.35, S[i][1] + Tn[i][0] * S[i][2] * 0.35]);
  if (pts.length > 1) {
    ctx.beginPath();
    smooth(ctx, pts, false);
    ctx.strokeStyle = PAL.hairHi;
    ctx.lineWidth = F.lw * 0.6;
    ctx.lineCap = 'round';
    ctx.stroke();
  }
  ctx.restore();
  outlinePath();
  ctx.strokeStyle = PAL.ink;
  ctx.lineWidth = F.lw;
  ctx.lineJoin = 'round';
  ctx.stroke();
}

// ---------- the fringe ----------

// Crown line, her left (+x) -> her right (-x), then the spiked lower edge back across.
const BANG_TOP = [[8.6, 6.0], [7.6, 9.8], [3.2, 12.4], [-2.4, 12.3], [-7.4, 10.0], [-8.9, 5.8]];
// lower edge, her right -> her left: sharp tips (t) and notches (n). Tips stop at the brows;
// the middle one dips to the bridge of the nose.
const BANG_EDGE = [
  ['t', -9.6, 2.4], ['n', -7.6, 7.4], ['t', -6.2, 5.6], ['n', -4.8, 7.8], ['t', -3.2, 5.3],
  ['n', -1.8, 7.3], ['t', -0.2, 3.6], ['n', 1.3, 7.2], ['t', 3.0, 5.4], ['n', 4.5, 7.8],
  ['t', 6.1, 5.7], ['n', 7.5, 7.4], ['t', 9.5, 2.6],
];
const PART = [1.6, 12.4];

// One side of the bob, behind the ear: temple -> down the cheek -> a point at the jaw ->
// up the back to a sharp corner -> crown. x is multiplied by the side (+1 her left, -1 her right).
const BOB = [
  [8.2, 6.8, -0.4], [9.7, 2.2, -1.4], [10.2, -2.8, -2.2], [9.8, -7.4, -3.0], [9.0, -11.0, -4.0],
  [10.0, -7.8, -7.4], [9.4, -4.8, -12.4], [8.0, 1.0, -12.8], [5.4, 8.0, -11.2], [2.0, 12.0, -8.0],
];
// The underside of the bob seen behind the jaw, with a notch where the neck comes down.
const NAPE = [[8.6, 4.0], [9.0, -10.9], [5.2, -9.2], [3.6, -6.4], [-3.6, -6.4], [-5.2, -9.2], [-9.0, -10.9], [-8.6, 4.0]];

// ---------- the Karai puppet ----------

export class Karai {
  constructor() {
    this.strands = {
      // long thin locks hanging in front of the ears down to the collarbone
      left: new Strand(
        [[7.0, 4.8, 0.6], [7.7, 0.0, 0.8], [7.9, -5.0, 1.0], [7.8, -10.0, 1.2], [7.6, -14.6, 1.4]],
        [0.75, 0.7, 0.62, 0.5, 0.32], { stiff: 0.2, tips: 1 }),
      right: new Strand(
        [[-7.0, 4.8, 0.6], [-7.7, 0.0, 0.8], [-7.9, -5.0, 1.0], [-7.8, -10.0, 1.2], [-7.6, -14.6, 1.4]],
        [0.75, 0.7, 0.62, 0.5, 0.32], { stiff: 0.2, tips: 1 }),
    };
    this.smoke = [];
    this.flash = 0;
    this.raised = false;
    this.lastBomb = -9;
    this.trails = { 15: [], 16: [] };
    this.noseSide = -1;
    this.neck = null;
    this.bodyScale = 0;
    this.bodyRoll = 0;
  }

  reset() {
    for (const k in this.strands) this.strands[k].reset();
    this.neck = null;
    this.bodyScale = 0;
    this.smoke.length = 0;
    this.trails[15].length = 0;
    this.trails[16].length = 0;
  }

  // Shared per-frame values (pose angles, line width, effects, body anchor).
  update(F) {
    const R = F.pose.R;
    F.yaw = Math.atan2(-R[2], R[8]);
    F.pitch = Math.atan2(-R[5], R[8]);
    F.roll = Math.atan2(R[3], R[0]);
    F.lw = Math.max(1.6, F.s * 0.11);
    for (const k in this.strands) this.strands[k].step(F);

    // smoke bomb: raise both eyebrows (or hold X)
    const brow = (F.bs('browInnerUp') + 0.5 * (F.bs('browOuterUpLeft') + F.bs('browOuterUpRight'))) / 2;
    const up = brow > 0.38;
    const t = F.time || 0;
    if ((up && !this.raised && t - this.lastBomb > 1.2) || (F.forceSpell && t - this.lastBomb > 2.4)) this.bomb(F);
    this.raised = up;
    this.flash = Math.max(0, this.flash - F.dt * 4);

    // blade trails follow fast-moving hands
    if (F.body) {
      for (const wi of [15, 16]) {
        const tr = this.trails[wi];
        if (F.body.V[wi] > 0.3) tr.push({ x: F.body.X[wi], y: F.body.Y[wi], t });
        while (tr.length && t - tr[0].t > 0.2) tr.shift();
      }
    } else {
      this.trails[15].length = 0;
      this.trails[16].length = 0;
    }

    // body anchor (neck base): body tracking, else where the clothes start, else below the chin
    let nx, ny, s0, roll;
    if (F.body) {
      [nx, ny] = F.body.neck;
      s0 = F.body.scale / 34; // shoulder joints are ~34 cm apart
      roll = F.body.roll;
    } else {
      s0 = F.s;
      roll = clamp(F.roll * 0.3, -0.25, 0.25);
      if (F.neckline) {
        [nx, ny] = F.neckline;
      } else {
        const c = project(F.pose, 0, -16.0, -3.0);
        nx = c[0]; ny = c[1];
      }
    }
    this.bodyScale = this.bodyScale ? lerp(this.bodyScale, s0, F.body ? 0.3 : 0.08) : s0;
    if (!this.neck) this.neck = [nx, ny];
    else { this.neck[0] = lerp(this.neck[0], nx, 0.3); this.neck[1] = lerp(this.neck[1], ny, 0.3); }
    this.bodyRoll = lerp(this.bodyRoll, roll, F.body ? 0.3 : 0.1);
  }

  // Throw a smoke bomb at your feet: a burst of cartoon smoke that swallows you, then thins out.
  bomb(F) {
    this.lastBomb = F.time || 0;
    this.flash = 1;
    let cx, cy, R;
    if (F.body) {
      cx = (F.body.sm[0] + F.body.hm[0]) / 2;
      cy = (F.body.sm[1] + F.body.hm[1]) / 2;
      R = F.body.scale * 1.15;
    } else {
      const c = project(F.pose, 0, -4, 0);
      cx = c[0]; cy = c[1];
      R = F.s * 13;
    }
    for (let i = 0; i < 30; i++) {
      const ang = Math.random() * TAU, rr = R * Math.sqrt(Math.random()) * 0.8;
      const sp = R * (0.5 + Math.random() * 0.9);
      this.smoke.push({
        x: cx + Math.cos(ang) * rr, y: cy + Math.sin(ang) * rr * 1.2,
        vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp * 0.7 - R * 0.35,
        r: R * (0.11 + Math.random() * 0.13), life: 0, max: 1.4 + Math.random() * 0.8,
      });
    }
    this.boom = { x: cx, y: cy, R };
  }

  // Black centre panel of the outfit for the toon shader: [top xy, bottom xy, half widths, on] in px.
  panel() {
    if (!this.neck) return [0, 0, 0, 0, 0, 0, 0];
    const s = this.bodyScale, [x, y] = this.neck;
    return [x, y - 0.5 * s, x, y + 2000, 2.1 * s, 2.1 * s + 200, 1];
  }

  // ---- layer behind the body (unused: her bob is short, it is all drawn in front) ----
  drawBack() {}

  // ---- everything in front ----
  drawFront(ctx, F) {
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const facing = (sgn) => -rotate(F.pose, sgn * 0.8, 0.1, 0.6)[2];
    const away = [facing(-1) < -0.15, facing(1) < -0.15];
    // the bob side behind a turned head goes under the skull; the near side over it
    this.drawNape(ctx, F);
    for (const [i, sgn] of [[0, -1], [1, 1]]) if (away[i]) this.drawBob(ctx, F, sgn);
    this.drawCap(ctx, F);
    for (const [i, sgn] of [[0, -1], [1, 1]]) {
      if (away[i]) continue;
      this.drawBob(ctx, F, sgn);
      this.drawEar(ctx, F, sgn);
    }

    const oval = this.faceOval(F);
    this.drawFace(ctx, F, oval);
    this.drawExpression(ctx, F, oval);
    this.drawNose(ctx, F);
    this.drawMouth(ctx, F);
    for (const E of EYES) this.drawEye(ctx, F, E, oval);
    this.drawBangShadow(ctx, F, oval);
    this.strands.left.draw(ctx, F);
    this.strands.right.draw(ctx, F);
    this.drawBangs(ctx, F);
    this.drawSlash(ctx, F);
    this.drawSmoke(ctx, F);
  }

  // Silver blade-glint trails behind a hand that moves fast (a sword or kunai swing).
  drawSlash(ctx, F) {
    for (const wi of [15, 16]) {
      const tr = this.trails[wi];
      if (tr.length < 3) continue;
      let dist = 0;
      for (let i = 1; i < tr.length; i++) dist += Math.hypot(tr[i].x - tr[i - 1].x, tr[i].y - tr[i - 1].y);
      const span = Math.max(tr[tr.length - 1].t - tr[0].t, 1e-3);
      const speed = dist / span / Math.max(this.bodyScale, 1); // cm/s
      const a = smoothstep(110, 220, speed);
      if (a < 0.03) continue;
      const pts = tr.map((p) => [p.x, p.y]);
      const n = pts.length;
      const w = this.bodyScale * 1.1;
      const widths = pts.map((_, i) => w * Math.pow(i / (n - 1), 1.5));
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      taper(ctx, pts, widths.map((x) => x * 2.2));
      ctx.fillStyle = `rgba(120, 140, 230, ${0.28 * a})`;
      ctx.fill();
      ctx.restore();
      ctx.save();
      taper(ctx, pts, widths);
      ctx.fillStyle = `rgba(240, 244, 255, ${0.92 * a})`;
      ctx.fill();
      ctx.restore();
    }
  }

  drawSmoke(ctx, F) {
    if (this.flash > 0 && this.boom) {
      const { x, y, R } = this.boom;
      const k = this.flash;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createRadialGradient(x, y, 0, x, y, R * (1.6 - k * 0.6));
      g.addColorStop(0, `rgba(255, 240, 220, ${0.45 * k})`);
      g.addColorStop(1, 'rgba(255, 200, 160, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(x - R * 2, y - R * 2, R * 4, R * 4);
      ctx.restore();
    }
    const ps = this.smoke;
    if (!ps.length) return;
    const dt = clamp(F.dt, 0, 1 / 15);
    ctx.save();
    for (let i = ps.length - 1; i >= 0; i--) {
      const p = ps[i];
      p.life += dt;
      if (p.life > p.max) { ps.splice(i, 1); continue; }
      const drag = Math.exp(-dt * 3.2);
      p.vx *= drag; p.vy = p.vy * drag - p.r * 0.25 * dt;
      p.x += p.vx * dt; p.y += p.vy * dt;
    }
    // cel-shaded as ONE cloud: inked union, then a shade layer, then a lit layer offset toward
    // the light (so only the cloud's lower-right rim stays dark), then a few small highlights
    const look = ps.map((p) => {
      const u = p.life / p.max;
      // solid puffs that swell, then shrink away (no see-through overlaps)
      return { p, a: 1, r: p.r * Math.min(1, p.life / 0.06) * (0.6 + 1.3 * Math.sqrt(u)) * (1 - smoothstep(0.55, 1, u)) };
    });
    const pass = (fill, dx, dy, k, inkW, only) => {
      look.forEach(({ p, a, r }, i) => {
        if (only && !only(i)) return;
        ctx.globalAlpha = a;
        ctx.beginPath();
        ctx.arc(p.x + dx * r, p.y + dy * r, r * k, 0, TAU);
        ctx.fillStyle = fill;
        ctx.fill();
        if (inkW) { ctx.lineWidth = inkW; ctx.strokeStyle = PAL.ink; ctx.stroke(); }
      });
    };
    pass(PAL.smokeShade, 0, 0, 1, F.lw * 0.9);
    pass(PAL.smokeShade, 0, 0, 1, 0);
    pass(PAL.smoke, -0.16, -0.2, 0.84, 0);
    pass(PAL.smokeHi, -0.3, -0.36, 0.3, 0, (i) => i % 4 === 0);
    ctx.restore();
  }

  // Cold micro-layer: a furrow between the brows when you frown or glare.
  drawExpression(ctx, F) {
    const { X, Y, s } = F;
    const furrow = (F.bs('browDownLeft') + F.bs('browDownRight')) / 2;
    if (furrow > 0.25) {
      const cx = X[168], cy = Y[168];
      let ux = X[151] - X[168], uy = Y[151] - Y[168];
      const d = Math.hypot(ux, uy) || 1; ux /= d; uy /= d;
      const ax = -uy, ay = ux;
      ctx.save();
      ctx.strokeStyle = PAL.skinDeep;
      ctx.globalAlpha = Math.min(0.5, (furrow - 0.2) * 0.9);
      ctx.lineWidth = F.lw * 0.9; ctx.lineCap = 'round';
      for (const sgn of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(cx + ax * sgn * s * 0.05 - ux * s * 0.02, cy + ay * sgn * s * 0.05 - uy * s * 0.02);
        ctx.lineTo(cx + ax * sgn * s * 0.055 + ux * s * 0.09, cy + ay * sgn * s * 0.055 + uy * s * 0.09);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  faceOval(F) {
    const { X, Y } = F;
    let cx = 0, cy = 0;
    for (const i of OVAL) { cx += X[i]; cy += Y[i]; }
    cx /= OVAL.length; cy /= OVAL.length;
    const grow = F.s * 0.22;
    const chin = [X[152], Y[152]];
    return OVAL.map((i) => {
      const dx = X[i] - cx, dy = Y[i] - cy;
      const d = Math.hypot(dx, dy) || 1;
      let px = X[i] + (dx / d) * grow, py = Y[i] + (dy / d) * grow;
      const k = JAW.get(i);
      if (k) { px = lerp(px, chin[0], k); py = lerp(py, chin[1], k * 0.5); }
      if (i === 152) { px += (dx / d) * grow * 0.6; py += (dy / d) * grow * 0.6; }
      return [px, py];
    });
  }

  drawFace(ctx, F, oval) {
    ctx.save();
    ctx.beginPath();
    smooth(ctx, oval, true);
    ctx.fillStyle = PAL.skinShade;
    ctx.fill();
    ctx.clip();
    const lit = rotate(F.pose, -0.32, 0.22, 0);
    ctx.translate(lit[0] * F.s, lit[1] * F.s);
    ctx.beginPath();
    smooth(ctx, oval, true);
    ctx.fillStyle = PAL.skin;
    ctx.fill();
    ctx.restore();
    ctx.beginPath();
    smooth(ctx, oval, true);
    ctx.strokeStyle = PAL.ink;
    ctx.lineWidth = F.lw;
    ctx.stroke();
  }

  drawEye(ctx, F, E, oval) {
    const { X, Y, s } = F;
    const ox = X[E.outer], oy = Y[E.outer], ix = X[E.inner], iy = Y[E.inner];
    const cx = (ox + ix) / 2, cy = (oy + iy) / 2;
    let ux = ox - ix, uy = oy - iy;
    const len = Math.hypot(ux, uy) || 1;
    ux /= len; uy /= len;
    let vx = uy, vy = -ux; // perpendicular; make it point toward the brow
    const bx = X[E.brow[2]] - cx, by = Y[E.brow[2]] - cy;
    if (vx * bx + vy * by < 0) { vx = -vx; vy = -vy; }

    const blink = F.bs(E.blink), wide = F.bs(E.wide);
    const open = (1 - smoothstep(0.42, 0.72, blink)) * (1 + 0.25 * wide);
    const SX = 1.18, SY = 1.3;
    const tf = (x, y, ku) => {
      const dx = x - cx, dy = y - cy;
      const a = dx * ux + dy * uy, b = (dx * vx + dy * vy) * ku;
      // lift the outer corner a little: her eyes are sharp and upswept
      const lift = Math.max(0, a / len) * len * 0.16;
      return [cx + ux * a * SX + vx * (b * SY + lift), cy + uy * a * SX + vy * (b * SY + lift)];
    };
    const up = E.upper.map((i) => tf(X[i], Y[i], open));
    const lo = E.lower.map((i) => tf(X[i], Y[i], 0.55 + 0.45 * open));
    const sclera = up.concat(lo.slice(1, -1).reverse());

    // smoky shadow over the lid, kept inside the face
    ctx.save();
    ctx.beginPath();
    smooth(ctx, oval, true);
    ctx.clip();
    ctx.beginPath();
    smooth(ctx, up.map((p) => [p[0] + vx * s * 0.28, p[1] + vy * s * 0.28]), false);
    ctx.strokeStyle = PAL.shadow;
    ctx.lineWidth = s * 0.6;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();

    // iris
    let ir = 0;
    for (const k of E.ring) ir += Math.hypot(X[k] - X[E.iris], Y[k] - Y[E.iris]);
    ir = (ir / 4) * 1.25;
    const ic = tf(X[E.iris], Y[E.iris], 1);

    ctx.save();
    ctx.beginPath();
    smooth(ctx, sclera, true);
    ctx.fillStyle = PAL.sclera;
    ctx.fill();
    ctx.clip();
    ctx.beginPath();
    ctx.arc(ic[0], ic[1], ir, 0, TAU);
    ctx.fillStyle = PAL.iris;
    ctx.fill();
    ctx.lineWidth = ir * 0.24;
    ctx.strokeStyle = PAL.irisDeep;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(ic[0], ic[1], ir * 0.4, 0, TAU);
    ctx.fillStyle = PAL.pupil;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(ic[0] - ir * 0.32, ic[1] - ir * 0.34, ir * 0.17, 0, TAU);
    ctx.fillStyle = 'rgba(255, 250, 240, 0.85)';
    ctx.fill();
    // lid shadow
    ctx.beginPath();
    smooth(ctx, up, false);
    ctx.strokeStyle = 'rgba(60, 40, 60, 0.32)';
    ctx.lineWidth = s * 0.55;
    ctx.stroke();
    ctx.restore();

    // heavy upper liner, thickening into a long sharp wing
    const n = up.length; // outer -> inner
    const band = [];
    for (let i = n - 1; i >= 0; i--) {
      const t = 1 - i / (n - 1); // 0 inner .. 1 outer
      const th = s * (0.09 + 0.24 * t * t);
      band.push([up[i][0] + vx * th, up[i][1] + vy * th]);
    }
    const tip = [up[0][0] + ux * s * 1.05 + vx * s * 0.62, up[0][1] + uy * s * 1.05 + vy * s * 0.62];
    ctx.beginPath();
    smooth(ctx, up.slice().reverse(), false);
    ctx.lineTo(tip[0], tip[1]);
    smooth(ctx, band.slice().reverse(), false, false);
    ctx.closePath();
    ctx.fillStyle = PAL.ink;
    ctx.fill();
    ctx.beginPath();
    smooth(ctx, up, false);
    ctx.strokeStyle = PAL.ink;
    ctx.lineWidth = F.lw;
    ctx.stroke();
    // lower liner: thick at the outer corner, meeting the wing in a sharp point
    const lowOuter = lo.slice(0, 7);
    const lw2 = lowOuter.map((_, i) => s * (0.13 - 0.016 * i));
    const lowTip = [lo[0][0] + ux * s * 0.55 + vx * s * 0.12, lo[0][1] + uy * s * 0.55 + vy * s * 0.12];
    taper(ctx, [lowTip, ...lowOuter], [0.01 * s, ...lw2.map((w) => w * 0.5)]);
    ctx.fill();
    // crease
    if (open > 0.3) {
      const crease = [];
      for (let i = 2; i < n - 1; i++) {
        const t = 1 - i / (n - 1);
        const off = s * (0.46 + 0.12 * t) * clamp(open, 0.6, 1.1);
        crease.push([up[i][0] + vx * off, up[i][1] + vy * off]);
      }
      ctx.beginPath();
      smooth(ctx, crease, false);
      ctx.lineWidth = F.lw * 0.55;
      ctx.stroke();
    }

    // her red war-paint: two sharp peaks standing on the brow (drawn before the brow line)
    const brow = E.brow.map((i) => [X[i] + vx * s * 0.12, Y[i] + vy * s * 0.12]); // outer -> inner
    const along = (t) => { // 0 = outer end, 1 = inner end
      const f = t * (brow.length - 1), i = Math.min(brow.length - 2, Math.floor(f)), k = f - i;
      return mix2(brow[i], brow[i + 1], k);
    };
    const peak = (t, h) => { const b = along(t); return [b[0] + vx * h * s, b[1] + vy * h * s]; };
    const base0 = along(0.08), base1 = along(0.42), base2 = along(0.74);
    const lo0 = [base0[0] - vx * s * 0.05, base0[1] - vy * s * 0.05];
    ctx.beginPath();
    ctx.moveTo(lo0[0], lo0[1]);
    const p1 = peak(0.2, 1.45), p2 = peak(0.52, 1.1);
    ctx.lineTo(p1[0], p1[1]);
    ctx.lineTo(base1[0] + vx * s * 0.3, base1[1] + vy * s * 0.3);
    ctx.lineTo(p2[0], p2[1]);
    ctx.lineTo(base2[0], base2[1]);
    ctx.closePath();
    ctx.fillStyle = PAL.red;
    ctx.fill();
    ctx.strokeStyle = PAL.redDeep;
    ctx.lineWidth = F.lw * 0.4;
    ctx.stroke();

    // brow: thin, sharply angled, a touch heavier toward the nose
    taper(ctx, brow, [0.025, 0.06, 0.08, 0.095, 0.085].map((w) => w * s));
    ctx.fillStyle = PAL.ink;
    ctx.fill();

    // beauty mark under her right eye
    if (E.mole) {
      const b = tf(X[E.lowMid], Y[E.lowMid], 0.55 + 0.45 * open);
      const mx = b[0] + ux * s * 0.15 - vx * s * 0.95, my = b[1] + uy * s * 0.15 - vy * s * 0.95;
      ctx.beginPath();
      ctx.arc(mx, my, Math.max(1.2, s * 0.11), 0, TAU);
      ctx.fillStyle = '#2a1a1e';
      ctx.fill();
    }
  }

  drawNose(ctx, F) {
    const { X, Y, s } = F;
    // put the bridge line on the side turned away from the viewer
    if (F.yaw < -0.2) this.noseSide = 1;
    else if (F.yaw > 0.05) this.noseSide = -1;
    const a = [X[98], Y[98]], b = [X[327], Y[327]];
    const leftAla = a[0] < b[0] ? a : b, rightAla = a[0] < b[0] ? b : a;
    const far = this.noseSide < 0 ? leftAla : rightAla, near = this.noseSide < 0 ? rightAla : leftAla;
    const bridge = [X[6], Y[6]], tipP = [X[4], Y[4]], sub = [X[2], Y[2]];
    const p0 = mix2(bridge, far, 0.18);
    const c = mix2(tipP, far, 0.45);
    const p1 = mix2(sub, far, 0.25);
    ctx.beginPath();
    ctx.moveTo(p0[0], p0[1]);
    ctx.quadraticCurveTo(c[0], c[1], p1[0], p1[1]);
    const hook = mix2(sub, near, 0.1);
    ctx.quadraticCurveTo(lerp(p1[0], hook[0], 0.5), lerp(p1[1], hook[1], 0.5) + s * 0.1, hook[0], hook[1]);
    ctx.strokeStyle = PAL.ink;
    ctx.lineWidth = F.lw * 0.7;
    ctx.stroke();
    const n0 = mix2(sub, near, 0.4), n1 = mix2(sub, near, 0.8);
    ctx.beginPath();
    ctx.moveTo(n0[0], n0[1]);
    ctx.quadraticCurveTo(lerp(n0[0], n1[0], 0.5), lerp(n0[1], n1[1], 0.5) + s * 0.08, n1[0], n1[1] - s * 0.06);
    ctx.stroke();
  }

  drawMouth(ctx, F) {
    const { X, Y, s } = F;
    const cx = (X[61] + X[291]) / 2, cy = (Y[61] + Y[291]) / 2;
    let ux = X[291] - X[61], uy = Y[291] - Y[61];
    const w = Math.hypot(ux, uy) || 1;
    ux /= w; uy /= w;
    const right = rotate(F.pose, 1, 0, 0);
    if (ux * right[0] + uy * right[1] < 0) { ux = -ux; uy = -uy; } // u: viewer's right
    let vx = -uy, vy = ux;
    if (vx * (X[152] - cx) + vy * (Y[152] - cy) < 0) { vx = -vx; vy = -vy; } // v: toward the chin
    const tf = (i) => {
      const dx = X[i] - cx, dy = Y[i] - cy;
      const a = (dx * ux + dy * uy) * 0.9, b = (dx * vx + dy * vy) * 1.08;
      return [cx + ux * a + vx * b, cy + uy * a + vy * b];
    };
    const outer = LIP_OUT_U.map(tf).concat(LIP_OUT_L.slice(1, -1).map(tf));
    const inner = LIP_IN_U.map(tf).concat(LIP_IN_L.slice(1, -1).map(tf));
    const gap = Math.hypot(X[14] - X[13], Y[14] - Y[13]) / s;

    if (gap > 0.12) {
      ctx.save();
      ctx.beginPath();
      smooth(ctx, inner, true);
      ctx.fillStyle = PAL.mouth;
      ctx.fill();
      ctx.clip();
      const iu = LIP_IN_U.map(tf);
      const drop = Math.min(gap * 0.5, 0.34) * s;
      ctx.beginPath();
      smooth(ctx, iu, false);
      smooth(ctx, iu.slice().reverse().map((p) => [p[0] + vx * drop, p[1] + vy * drop]), false, false);
      ctx.closePath();
      ctx.fillStyle = PAL.teeth;
      ctx.fill();
      if (gap > 0.33) {
        const il = LIP_IN_L.map(tf);
        const rise = 0.16 * s;
        ctx.beginPath();
        smooth(ctx, il, false);
        smooth(ctx, il.slice().reverse().map((p) => [p[0] - vx * rise, p[1] - vy * rise]), false, false);
        ctx.closePath();
        ctx.fill();
        const tb = tf(14);
        ctx.beginPath();
        ctx.ellipse(tb[0] - vx * s * 0.2, tb[1] - vy * s * 0.2, s * 1.0, s * 0.44, Math.atan2(uy, ux), 0, TAU);
        ctx.fillStyle = PAL.tongue;
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.beginPath();
    smooth(ctx, outer, true);
    if (gap > 0.12) smooth(ctx, inner, true);
    ctx.fillStyle = PAL.lips;
    ctx.fill('evenodd');
    ctx.strokeStyle = PAL.ink;
    ctx.lineWidth = F.lw * 0.8;
    ctx.stroke();
    // shine on the lower lip
    const lo = tf(17), li = tf(14);
    const hx = lerp(lo[0], li[0], 0.5) - ux * s * 0.45, hy = lerp(lo[1], li[1], 0.5) - uy * s * 0.45;
    ctx.beginPath();
    ctx.ellipse(hx, hy, s * 0.2, s * 0.09, Math.atan2(uy, ux), 0, TAU);
    ctx.fillStyle = PAL.lipHi;
    ctx.fill();

    // tongue out (rides the tongueOut expression; MediaPipe has no tongue landmarks)
    const tongueOut = F.bs('tongueOut') || 0;
    if (tongueOut > 0.12 && gap > 0.1) {
      const to = Math.min(1.0, (tongueOut - 0.1) * 1.25);
      const base = tf(14);
      const len = s * (0.35 + 1.0 * to), wid = s * 0.3;
      const tip = [base[0] + vx * len, base[1] + vy * len];
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.fillStyle = PAL.tongue;
      ctx.strokeStyle = PAL.ink;
      ctx.lineWidth = F.lw * 0.8;
      ctx.beginPath();
      ctx.moveTo(base[0] - ux * wid, base[1] - uy * wid);
      ctx.quadraticCurveTo(base[0] - ux * wid + vx * len * 0.5, base[1] - uy * wid + vy * len * 0.5, tip[0], tip[1]);
      ctx.quadraticCurveTo(base[0] + ux * wid + vx * len * 0.5, base[1] + uy * wid + vy * len * 0.5, base[0] + ux * wid, base[1] + uy * wid);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = PAL.mouth;
      ctx.lineWidth = F.lw * 0.7;
      ctx.beginPath();
      ctx.moveTo(base[0] + vx * len * 0.2, base[1] + vy * len * 0.2);
      ctx.lineTo(base[0] + vx * len * 0.78, base[1] + vy * len * 0.78);
      ctx.stroke();
      ctx.restore();
    }
  }

  // Sleek black helmet of hair over the skull, with a cool sheen across the crown.
  drawCap(ctx, F) {
    const e = projectEllipsoid(F.pose, 0, 3.6, -3.8, 9.7, 10.8, 10.4);
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(e.x, e.y, e.rx, e.ry, e.angle, 0, TAU);
    ctx.fillStyle = PAL.hairShade;
    ctx.fill();
    ctx.clip();
    const lit = rotate(F.pose, -1.1, 0.7, 0);
    ctx.beginPath();
    ctx.ellipse(e.x + lit[0] * F.s, e.y + lit[1] * F.s, e.rx * 0.96, e.ry * 0.96, e.angle, 0, TAU);
    ctx.fillStyle = PAL.hair;
    ctx.fill();
    // sheen: a band across the crown, broken into strands
    ctx.strokeStyle = PAL.hairHi;
    ctx.lineWidth = F.lw * 0.8;
    const strands = [
      [[PART[0], 13.2, -1.6], [-3.6, 12.6, 0.6], [-8.4, 8.2, -1.0]],
      [[PART[0], 13.2, -1.6], [-1.4, 13.4, -3.4], [-8.8, 10.0, -4.6]],
      [[PART[0], 13.2, -1.6], [5.8, 12.2, -1.0], [8.9, 6.6, -3.2]],
      [[PART[0], 13.2, -1.6], [5.0, 13.0, -4.2], [9.2, 8.8, -6.0]],
    ];
    for (const st of strands) {
      const a = project(F.pose, ...st[0]), m = project(F.pose, ...st[1]), b = project(F.pose, ...st[2]);
      const c = [2 * m[0] - (a[0] + b[0]) / 2, 2 * m[1] - (a[1] + b[1]) / 2];
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.quadraticCurveTo(c[0], c[1], b[0], b[1]);
      ctx.stroke();
    }
    ctx.restore();
    const N = 48;
    const ca = Math.cos(e.angle), sa = Math.sin(e.angle);
    const pt = (k, grow = 0) => {
      const t = (k / N) * TAU;
      const x = Math.cos(t) * (e.rx + grow), y = Math.sin(t) * (e.ry + grow);
      return [e.x + x * ca - y * sa, e.y + x * sa + y * ca];
    };
    const soft = new Path2D(), hard = new Path2D();
    for (let k = 0; k < N; k++) {
      const out = pt(k + 0.5, F.lw * 2.5);
      const path = F.hairAt && F.hairAt(out[0], out[1]) > 0.5 ? soft : hard;
      const a = pt(k), b = pt(k + 1);
      path.moveTo(a[0], a[1]);
      path.lineTo(b[0], b[1]);
    }
    ctx.lineWidth = F.lw;
    ctx.strokeStyle = PAL.hairShade;
    ctx.stroke(soft);
    ctx.strokeStyle = PAL.ink;
    ctx.stroke(hard);
  }

  drawNape(ctx, F) {
    const P = NAPE.map(([x, y]) => project(F.pose, x, y, -6.5));
    ctx.beginPath();
    P.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    ctx.closePath();
    ctx.fillStyle = PAL.hairShade;
    ctx.fill();
    ctx.strokeStyle = PAL.ink;
    ctx.lineWidth = F.lw;
    ctx.stroke();
  }

  // One side panel of the bob (sgn +1 = her left).
  drawBob(ctx, F, sgn) {
    const P = BOB.map(([x, y, z]) => project(F.pose, x * sgn, y, z));
    const path = () => {
      ctx.beginPath();
      // cheek edge as a curve, then straight cuts to the jaw point and the back corner
      smooth(ctx, [P[0], P[1], P[2], P[3]], false);
      ctx.lineTo(P[4][0], P[4][1]);
      ctx.lineTo(P[5][0], P[5][1]);
      ctx.lineTo(P[6][0], P[6][1]);
      smooth(ctx, [P[6], P[7], P[8], P[9]], false, false);
      ctx.closePath();
    };
    ctx.save();
    path();
    ctx.fillStyle = PAL.hairShade;
    ctx.fill();
    ctx.clip();
    const lit = rotate(F.pose, -0.8 * sgn, 0.6, 0);
    const Q = P.map((p) => [p[0] + lit[0] * F.s * 1.2, p[1] + lit[1] * F.s * 1.2]);
    ctx.beginPath();
    smooth(ctx, [Q[0], Q[1], Q[2], Q[3]], false);
    ctx.lineTo(Q[4][0], Q[4][1]);
    ctx.lineTo(Q[7][0], Q[7][1]);
    ctx.lineTo(Q[9][0], Q[9][1]);
    ctx.closePath();
    ctx.fillStyle = PAL.hair;
    ctx.fill();
    // two sheen strands running down to the point
    ctx.strokeStyle = PAL.hairHi;
    ctx.lineWidth = F.lw * 0.7;
    for (const k of [0.35, 0.6]) {
      const a = mix2(P[0], P[9], k), b = mix2(P[4], P[5], k);
      const m = mix2(P[2], P[7], k);
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.quadraticCurveTo(m[0], m[1], b[0], b[1]);
      ctx.stroke();
    }
    ctx.restore();
    path();
    ctx.strokeStyle = PAL.ink;
    ctx.lineWidth = F.lw;
    ctx.stroke();
  }

  bangPath(F, dx = 0, dy = 0) {
    const P = (x, y) => {
      const p = project(F.pose, ...H(x, y, 0.8));
      return [p[0] + dx, p[1] + dy];
    };
    const top = BANG_TOP.map(([x, y]) => P(x, y));
    const edge = BANG_EDGE.map(([k, x, y]) => ({ k, p: P(x, y) }));
    return { top, edge };
  }

  traceBang(ctx, F, path, withTop = true) {
    const { top, edge } = path;
    const bow = 0.1;
    const seg = (a, b, sign) => {
      const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
      const ex = b[0] - a[0], ey = b[1] - a[1];
      ctx.quadraticCurveTo(mx - ey * bow * sign, my + ex * bow * sign, b[0], b[1]);
    };
    if (withTop) {
      smooth(ctx, top, false);
      seg(top[top.length - 1], edge[0].p, 1);
    } else {
      ctx.moveTo(top[top.length - 1][0], top[top.length - 1][1]);
      seg(top[top.length - 1], edge[0].p, 1);
    }
    for (let i = 1; i < edge.length; i++) seg(edge[i - 1].p, edge[i].p, edge[i].k === 't' ? 1 : -1);
    seg(edge[edge.length - 1].p, top[0], -1);
  }

  drawBangShadow(ctx, F, oval) {
    const off = rotate(F.pose, 0.25, -0.4, 0);
    const path = this.bangPath(F, off[0] * F.s, off[1] * F.s);
    ctx.save();
    ctx.beginPath();
    smooth(ctx, oval, true);
    ctx.clip();
    ctx.beginPath();
    this.traceBang(ctx, F, path);
    ctx.closePath();
    ctx.fillStyle = PAL.skinShade;
    ctx.fill();
    ctx.restore();
  }

  drawBangs(ctx, F) {
    const path = this.bangPath(F);
    const { edge, top } = path;
    const right = rotate(F.pose, 1, 0, 0);
    const notches = [top[top.length - 1]];
    for (const e of edge) if (e.k === 'n') notches.push(e.p);
    notches.push(top[0]);
    const spikes = [];
    let ni = 0;
    for (const e of edge) {
      if (e.k !== 't') continue;
      spikes.push({ a: notches[ni], t: e.p, b: notches[ni + 1] });
      ni++;
    }
    const part = project(F.pose, ...H(PART[0], PART[1], 0.8));

    ctx.save();
    ctx.beginPath();
    this.traceBang(ctx, F, path);
    ctx.closePath();
    ctx.fillStyle = PAL.hair;
    ctx.fill();
    ctx.clip();
    // one side of each lock in shadow
    ctx.beginPath();
    for (const sp of spikes) {
      const m = mix2(mix2(sp.a, sp.b, 0.6), sp.t, 0.1);
      ctx.moveTo(m[0], m[1]);
      ctx.lineTo(sp.t[0], sp.t[1]);
      ctx.lineTo(sp.b[0], sp.b[1]);
      ctx.closePath();
    }
    ctx.fillStyle = PAL.hairShade;
    ctx.fill();
    // a sheen stroke down the lit side of each lock
    ctx.strokeStyle = PAL.hairHi;
    ctx.lineWidth = F.lw * 0.65;
    for (const sp of spikes) {
      const a = mix2(mix2(sp.a, sp.b, 0.35), part, 0.35), b = mix2(mix2(sp.a, sp.b, 0.35), sp.t, 0.55);
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
    }
    ctx.restore();

    // ink: the spiked edge and the gaps between locks (no line where it joins the cap)
    ctx.beginPath();
    this.traceBang(ctx, F, path, false);
    ctx.strokeStyle = PAL.ink;
    ctx.lineWidth = F.lw;
    ctx.stroke();
    ctx.lineWidth = F.lw * 0.7;
    for (let i = 1; i < notches.length - 1; i++) {
      const nP = notches[i];
      const end = mix2(nP, part, 0.5);
      const c = mix2(nP, part, 0.22);
      ctx.beginPath();
      ctx.moveTo(nP[0], nP[1]);
      ctx.quadraticCurveTo(c[0] + right[0] * F.s * 0.4, c[1] + right[1] * F.s * 0.4, end[0], end[1]);
      ctx.stroke();
    }
  }

  // A human ear with a row of dark rings up the rim and a stud in the lobe.
  drawEar(ctx, F, sgn) {
    const P = (x, y, z) => project(F.pose, x * sgn, y, z);
    const top = P(7.5, 3.4, -2.3);
    const tip = P(8.9, 4.6, -4.3);
    const rim = P(9.3, 2.2, -4.9);
    const lobe = P(8.0, -1.4, -3.5);
    const bot = P(7.4, -0.5, -2.6);
    const c1 = P(8.0, 4.7, -3.0), c2 = P(9.6, 3.8, -4.9), c3 = P(9.2, 0.0, -4.6), c4 = P(7.5, -1.5, -3.0);
    ctx.beginPath();
    ctx.moveTo(top[0], top[1]);
    ctx.quadraticCurveTo(c1[0], c1[1], tip[0], tip[1]);
    ctx.quadraticCurveTo(c2[0], c2[1], rim[0], rim[1]);
    ctx.quadraticCurveTo(c3[0], c3[1], lobe[0], lobe[1]);
    ctx.quadraticCurveTo(c4[0], c4[1], bot[0], bot[1]);
    ctx.closePath();
    ctx.fillStyle = PAL.skin;
    ctx.fill();
    ctx.strokeStyle = PAL.ink;
    ctx.lineWidth = F.lw;
    ctx.stroke();
    const i0 = P(7.9, 2.8, -2.9), i1 = P(8.7, 3.9, -4.2), i2 = P(8.3, 0.2, -3.6), ic = P(8.8, 2.2, -4.2);
    ctx.beginPath();
    ctx.moveTo(i0[0], i0[1]);
    ctx.quadraticCurveTo(lerp(i0[0], i1[0], 0.5), lerp(i0[1], i1[1], 0.5), i1[0], i1[1]);
    ctx.quadraticCurveTo(ic[0], ic[1], i2[0], i2[1]);
    ctx.closePath();
    ctx.fillStyle = PAL.skinShade;
    ctx.fill();
    ctx.lineWidth = F.lw * 0.6;
    ctx.stroke();
    const t = rotate(F.pose, 0.15 * sgn, 1, 0);
    const ang = Math.atan2(t[1], t[0]) + Math.PI / 2;
    for (const [x, y, z] of [[9.0, 4.2, -4.6], [9.4, 2.9, -5.0], [9.35, 1.5, -4.9]]) {
      const c = P(x, y, z);
      const ra = F.s * 0.36, rb = F.s * 0.17;
      ctx.beginPath();
      ctx.ellipse(c[0], c[1], ra, rb, ang, 0, TAU);
      ctx.strokeStyle = PAL.ink;
      ctx.lineWidth = F.s * 0.2 + F.lw * 0.8;
      ctx.stroke();
      ctx.strokeStyle = PAL.metal;
      ctx.lineWidth = F.s * 0.2;
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(c[0], c[1], ra, rb, ang, Math.PI * 1.1, Math.PI * 1.5);
      ctx.strokeStyle = PAL.metalHi;
      ctx.lineWidth = F.s * 0.07;
      ctx.stroke();
    }
    const st = P(8.1, -0.9, -3.6);
    ctx.beginPath();
    ctx.arc(st[0], st[1], F.s * 0.2, 0, TAU);
    ctx.fillStyle = PAL.metal;
    ctx.fill();
    ctx.lineWidth = F.lw * 0.6;
    ctx.strokeStyle = PAL.ink;
    ctx.stroke();
  }
}
