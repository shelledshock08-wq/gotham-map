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
  skin: '#e2d6cf', skinMid: '#c5b5b4', skinShade: '#a9989c', skinDeep: '#7b6870',
  neckShadow: 'rgba(52, 38, 58, 0.55)',
  hair: '#26232c', hairShade: '#121016', hairDeep: '#4b4757', hairHi: '#6a6680',
  shadow: 'rgba(70, 58, 78, 0.45)',
  iris: '#c48a2c', irisDeep: '#6e4210', pupil: '#1c0f05', sclera: '#f3efe9',
  lips: '#7f1a2b', lipHi: '#b8424f', mouth: '#3a0b13', teeth: '#f1eee8', tongue: '#b04a58',
  red: '#b8222f', redDeep: '#6e0c17',
  metal: '#2c2c35', metalHi: '#c9ccd6',
  smoke: '#8b879f', smokeShade: '#5f5a77', smokeHi: '#c2bfd3',
  steel: '#e9edf7',
};

const OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377,
  152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
// lower jaw: pulled in toward the chin for her narrow, pointed face
const JAW = new Map([[288, 0.04], [397, 0.1], [365, 0.16], [379, 0.22], [378, 0.26], [400, 0.26], [377, 0.2],
  [148, 0.2], [176, 0.26], [149, 0.26], [150, 0.22], [136, 0.16], [172, 0.1], [58, 0.04]]);
const EYES = [
  { // subject's right eye (the beauty mark sits under this one)
    upper: [33, 246, 161, 160, 159, 158, 157, 173, 133],
    lower: [33, 7, 163, 144, 145, 153, 154, 155, 133],
    iris: 468, ring: [469, 470, 471, 472], outer: 33, inner: 133, lowMid: 145,
    brow: [70, 63, 105, 66, 107], blink: 'eyeBlinkRight', wide: 'eyeWideRight', squint: 'eyeSquintRight',
    browDown: 'browDownRight', browOuter: 'browOuterUpRight', mole: true,
  },
  { // subject's left eye
    upper: [263, 466, 388, 387, 386, 385, 384, 398, 362],
    lower: [263, 249, 390, 373, 374, 380, 381, 382, 362],
    iris: 473, ring: [474, 475, 476, 477], outer: 263, inner: 362, lowMid: 374,
    brow: [300, 293, 334, 296, 336], blink: 'eyeBlinkLeft', wide: 'eyeWideLeft', squint: 'eyeSquintLeft',
    browDown: 'browDownLeft', browOuter: 'browOuterUpLeft', mole: false,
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
      const len = we * (k === 1 ? 4.5 : 1.4 + 0.6 * Math.abs(Math.sin(j * 1.7 + 0.6)));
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
const BANG_TOP = [[8.9, 5.4], [8.0, 9.8], [3.6, 12.6], [-2.4, 12.4], [-7.6, 10.0], [-9.2, 5.0]];
// lower edge, her right -> her left: sharp tips (t) and notches (n). Tips stop at the brows;
// the middle one dips to the bridge of the nose.
const BANG_EDGE = [
  ['t', -9.6, 1.6], ['n', -2.4, 8.2], ['t', -0.4, 2.8], ['n', 1.3, 7.8], ['t', 2.7, 5.9],
  ['n', 3.6, 8.3], ['t', 9.5, 1.9],
];
const PART = [2.4, 12.6];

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
      // the side sheets of the bob, hanging past the cheeks to sharp points at the neck
      left: new Strand(
        [[7.9, 5.6, 0.2], [9.0, 1.0, 0.0], [9.0, -4.0, -0.4], [8.3, -8.6, -0.8], [7.4, -12.6, -1.0]],
        [1.5, 1.9, 1.8, 1.35, 0.55], { stiff: 0.26, tips: 1 }),
      right: new Strand(
        [[-7.9, 5.6, 0.2], [-9.0, 1.0, 0.0], [-9.0, -4.0, -0.4], [-8.3, -8.6, -0.8], [-7.4, -12.6, -1.0]],
        [1.5, 1.9, 1.8, 1.35, 0.55], { stiff: 0.26, tips: 1 }),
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

    // smoke bomb: puff your cheeks out for a moment (or hold X). Not the brows: her surprised,
    // sceptical and sad faces all raise them, and those must never set it off.
    const t = F.time || 0;
    const puff = F.bs('cheekPuff') > 0.45;
    this.puffFor = puff ? (this.puffFor || 0) + F.dt : 0;
    const go = this.puffFor > 0.15;
    if ((go && !this.raised && t - this.lastBomb > 1.2) || (F.forceSpell && t - this.lastBomb > 2.4)) this.bomb(F);
    this.raised = go;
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
    // a side sheet on the far side of a turned head hangs behind the face, not across it
    const sy = Math.sin(F.yaw || 0); // > 0: her left side turns away from the camera
    const far = [sy < -0.15, sy > 0.15];
    if (far[0] && !far[1]) this.strands.right.draw(ctx, F);
    if (far[1] && !far[0]) this.strands.left.draw(ctx, F);
    for (const [i, sgn] of [[0, -1], [1, 1]]) {
      if (away[i]) continue;
      this.drawBob(ctx, F, sgn);
      if (sgn < 0) this.drawEar(ctx, F, sgn); // her right ear is tucked out; the left stays under the hair
    }

    const oval = this.faceOval(F);
    this.drawFace(ctx, F, oval);
    this.drawExpression(ctx, F, oval);
    this.drawNose(ctx, F);
    this.drawMouth(ctx, F);
    for (const E of EYES) this.drawEye(ctx, F, E, oval);
    this.drawBangShadow(ctx, F, oval);
    if (!(far[1] && !far[0])) this.strands.left.draw(ctx, F);
    if (!(far[0] && !far[1])) this.strands.right.draw(ctx, F);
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
    // on a turned head the tracker tucks the far cheek in behind the nose; push the far side of the
    // outline back out so the far eye stays on her face (OVAL[1..17] are her left, [19..35] her right)
    const sy = Math.sin(F.yaw || 0);
    const farL = F.s * 2.2 * Math.max(0, sy), farR = F.s * 2.2 * Math.max(0, -sy);
    // push along one shared axis (her right -> her left), not radially, so the outline can't fold
    let ax = X[263] - X[33], ay = Y[263] - Y[33];
    const al = Math.hypot(ax, ay) || 1; ax /= al; ay /= al;
    return OVAL.map((i, n) => {
      const dx = X[i] - cx, dy = Y[i] - cy;
      const d = Math.hypot(dx, dy) || 1;
      const w = Math.sin(Math.PI * ((n % 18) / 18));
      const push = n > 0 && n < 18 ? farL * w : n > 18 ? -farR * w : 0;
      let px = X[i] + (dx / d) * grow + ax * push, py = Y[i] + (dy / d) * grow + ay * push;
      const k = JAW.get(i);
      if (k) { px = lerp(px, chin[0], k); py = lerp(py, chin[1], k * 0.5); }
      if (i === 152) { px += (dx / d) * grow * 1.6; py += (dy / d) * grow * 1.6; }
      return [px, py];
    });
  }

  drawFace(ctx, F, oval) {
    const { X, Y, s } = F;
    // the face casts a hard shadow down onto the neck (drawn first; the face covers the overlap)
    const down = rotate(F.pose, 0.18, -1, 0);   // head-down, nudged away from the light
    ctx.save();
    ctx.beginPath();
    smooth(ctx, oval.slice(8, 29).map(([x, y]) => [x + down[0] * s * 2.4, y + down[1] * s * 2.4]), false);
    smooth(ctx, oval.slice(8, 29).reverse(), false, false);
    ctx.closePath();
    ctx.fillStyle = PAL.neckShadow;
    ctx.fill();
    ctx.restore();

    // three cel tones: a dark rim, a broad mid-tone on the side away from the light, the lit face
    ctx.save();
    ctx.beginPath();
    smooth(ctx, oval, true);
    ctx.fillStyle = PAL.skinShade;
    ctx.fill();
    ctx.clip();
    const lit = rotate(F.pose, -0.75, 0.35, 0);
    for (const [k, col] of [[0.8, PAL.skinMid], [2.3, PAL.skin]]) {
      ctx.save();
      ctx.translate(lit[0] * s * k, lit[1] * s * k);
      ctx.beginPath();
      smooth(ctx, oval, true);
      ctx.fillStyle = col;
      ctx.fill();
      ctx.restore();
    }
    // the hair shades the temples and the sides of the forehead
    ctx.beginPath();
    smooth(ctx, oval.slice(25).concat(oval.slice(0, 12)), false);
    ctx.strokeStyle = PAL.shadow;
    ctx.lineWidth = s * 1.5;
    ctx.stroke();
    // soft grey shading on the outer cheeks, under the cheekbones
    for (const [a, b] of [[234, 61], [454, 291]]) {
      const c = mix2([X[a], Y[a]], [X[b], Y[b]], 0.3);
      const g = ctx.createRadialGradient(c[0], c[1] + s * 0.6, 0, c[0], c[1] + s * 0.6, s * 2.4);
      g.addColorStop(0, 'rgba(123, 104, 112, 0.3)');
      g.addColorStop(1, 'rgba(123, 104, 112, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(c[0] - s * 3, c[1] - s * 2.4, s * 6, s * 6);
    }
    // eye sockets: shade where the brow ridge meets the nose
    for (const [a, b] of [[133, 168], [362, 168]]) {
      const c = mix2([X[a], Y[a]], [X[b], Y[b]], 0.45);
      const g = ctx.createRadialGradient(c[0], c[1], 0, c[0], c[1], s * 1.3);
      g.addColorStop(0, 'rgba(110, 88, 100, 0.3)');
      g.addColorStop(1, 'rgba(110, 88, 100, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(c[0] - s * 1.4, c[1] - s * 1.4, s * 2.8, s * 2.8);
    }
    // a soft shadow tucked under the lower lip
    {
      const c = mix2([X[17], Y[17]], [X[152], Y[152]], 0.2);
      const w = Math.hypot(X[291] - X[61], Y[291] - Y[61]) * 0.22;
      const g = ctx.createRadialGradient(c[0], c[1], 0, c[0], c[1], w);
      g.addColorStop(0, 'rgba(123, 104, 112, 0.28)');
      g.addColorStop(1, 'rgba(123, 104, 112, 0)');
      ctx.save();
      ctx.translate(c[0], c[1]);
      ctx.rotate(Math.atan2(Y[291] - Y[61], X[291] - X[61]));
      ctx.scale(1, 0.4);
      ctx.translate(-c[0], -c[1]);
      ctx.fillStyle = g;
      ctx.fillRect(c[0] - w, c[1] - w, w * 2, w * 2);
      ctx.restore();
    }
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

    // exaggerated like the show: lids droop as soon as you narrow your eyes (unimpressed / sad),
    // a squint pushes the lower lid up (glare), and wide eyes go round with a small iris (shock)
    const blink = F.bs(E.blink), wide = F.bs(E.wide), squint = F.bs(E.squint);
    const open = 1 - 0.5 * smoothstep(0.22, 0.55, blink) - 0.5 * smoothstep(0.62, 0.82, blink);
    // shock: wide eyes, or brows up with the jaw dropped (people do that even when the tracker
    // barely registers wide eyes)
    const shock = Math.max(smoothstep(0.08, 0.45, wide),
      smoothstep(0.3, 0.65, F.bs('browInnerUp')) * smoothstep(0.12, 0.35, F.bs('jawOpen')));
    const SX = 1.32, SY = 1.12 * (1 + 0.35 * shock);
    const tf = (x, y, ku) => {
      const dx = x - cx, dy = y - cy;
      const a = dx * ux + dy * uy, b = (dx * vx + dy * vy) * ku;
      // lift the outer corner a little: her eyes are sharp and upswept
      const lift = Math.max(0, a / len) * len * 0.32;
      return [cx + ux * a * SX + vx * (b * SY + lift), cy + uy * a * SX + vy * (b * SY + lift)];
    };
    const up = E.upper.map((i) => tf(X[i], Y[i], open * (0.78 + 0.5 * shock))); // heavy lid sits over the iris
    const lo = E.lower.map((i) => tf(X[i], Y[i], (0.55 + 0.45 * open) * (1 - 0.3 * squint) * (1 + 0.25 * shock)));
    const sclera = up.concat(lo.slice(1, -1).reverse());

    // smoky shadow over the lid, kept inside the face
    ctx.save();
    ctx.beginPath();
    smooth(ctx, oval, true);
    ctx.clip();
    ctx.beginPath();
    smooth(ctx, up.map((p) => [p[0] + vx * s * 0.28, p[1] + vy * s * 0.28]), false);
    ctx.strokeStyle = PAL.shadow;
    ctx.lineWidth = s * 0.85;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();

    // iris
    let ir = 0;
    for (const k of E.ring) ir += Math.hypot(X[k] - X[E.iris], Y[k] - Y[E.iris]);
    ir = (ir / 4) * 1.25 * (1 - 0.3 * shock);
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
      const th = s * (0.15 + 0.3 * t * t);
      band.push([up[i][0] + vx * th, up[i][1] + vy * th]);
    }
    const tip = [up[0][0] + ux * s * 1.45 + vx * s * 0.7, up[0][1] + uy * s * 1.45 + vy * s * 0.7];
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
    // a short sharp tick of liner at the inner corner, pointing down toward the nose
    const ic0 = up[n - 1];
    taper(ctx, [ic0, [ic0[0] - ux * s * 0.32 - vx * s * 0.2, ic0[1] - uy * s * 0.32 - vy * s * 0.2]], [s * 0.09, s * 0.01]);
    ctx.fill();
    // lower liner: thick at the outer corner, meeting the wing in a sharp point
    const lowOuter = lo.slice(0, 9);
    const lw2 = lowOuter.map((_, i) => s * (0.2 - 0.017 * i));
    const lowTip = [lo[0][0] + ux * s * 0.9 + vx * s * 0.3, lo[0][1] + uy * s * 0.9 + vy * s * 0.3];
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
    // brow: her sharp arch, plus cartoon exaggeration of what your brows do: a hard V when you
    // frown, inner ends up when you look sad or worried, the outer end up for "really?"
    const bd = F.bs(E.browDown), bi = F.bs('browInnerUp'), bo = F.bs(E.browOuter);
    const wIn = [0, 0.15, 0.4, 0.75, 1], wOut = [1, 0.75, 0.4, 0.15, 0];
    const brow = E.brow.map((i, k) => {
      const h = 0.12 + [0.05, 0.32, 0.26, 0.12, 0.02][k] - 1.0 * bd * wIn[k] + 0.9 * bi * wIn[k] + 1.0 * bo * wOut[k];
      return [X[i] + vx * s * h, Y[i] + vy * s * h];
    }); // outer -> inner
    const along = (t) => { // 0 = outer end, 1 = inner end
      const f = t * (brow.length - 1), i = clamp(Math.floor(f), 0, brow.length - 2), k = f - i; // k may run past the ends
      return mix2(brow[i], brow[i + 1], k);
    };
    const peak = (t, h) => { const b = along(t); return [b[0] + vx * h * s, b[1] + vy * h * s]; };
    const off = (t, h) => { const b = along(t); return [b[0] + vx * h * s, b[1] + vy * h * s]; };
    const paint = [off(0.34, -0.08), off(0.44, 0.95), off(0.55, 0.3), off(0.68, 1.45), off(0.84, -0.08)];
    ctx.save();
    ctx.globalAlpha = 0.93;
    ctx.beginPath();
    paint.forEach((p, k) => (k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    ctx.closePath();
    ctx.fillStyle = PAL.red;
    ctx.fill();
    ctx.strokeStyle = PAL.redDeep;
    ctx.lineWidth = F.lw * 0.35;
    ctx.stroke();
    ctx.restore();

    // brow: thin, sharply angled, a touch heavier toward the nose
    taper(ctx, brow, [0.03, 0.09, 0.11, 0.12, 0.1].map((w) => w * s));
    ctx.fillStyle = PAL.ink;
    ctx.fill();

    // beauty mark under her right eye
    if (E.mole) {
      const b = tf(X[E.lowMid], Y[E.lowMid], 0.55 + 0.45 * open);
      const mx = b[0] - ux * s * 0.15 - vx * s * 0.75, my = b[1] - uy * s * 0.15 - vy * s * 0.75;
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
    ctx.save();
    ctx.beginPath();
    smooth(ctx, this.faceOval(F), true);
    ctx.clip();
    ctx.beginPath();
    ctx.moveTo(bridge[0], bridge[1]);
    ctx.quadraticCurveTo(lerp(bridge[0], far[0], 0.6), lerp(bridge[1], far[1], 0.5), far[0], far[1]);
    ctx.lineTo(sub[0], sub[1]);
    ctx.lineTo(tipP[0], tipP[1]);
    ctx.closePath();
    ctx.fillStyle = 'rgba(123, 104, 112, 0.16)';
    ctx.fill();
    ctx.restore();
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
    // how far each corner sits above (-) or below (+) the middle of the lips; exaggerated so a
    // one-sided smile becomes her smirk and a frown turns properly down
    const mid = [(X[13] + X[14]) / 2, (Y[13] + Y[14]) / 2];
    const cornerV = (i) => (X[i] - mid[0]) * vx + (Y[i] - mid[1]) * vy;
    const sideA = (X[291] - cx) * ux + (Y[291] - cy) * uy; // which side of u the 291 corner is on
    const c291 = cornerV(291), c61 = cornerV(61), half = w / 2;
    const tf = (i) => {
      const dx = X[i] - cx, dy = Y[i] - cy;
      const a0 = dx * ux + dy * uy;
      const k = Math.pow(clamp(Math.abs(a0) / half, 0, 1), 2);
      const extra = (a0 * sideA > 0 ? c291 : c61) * 0.9 * k;
      const a = a0 * 0.94, b = (dx * vx + dy * vy) * 1.0 + extra;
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
    const e = projectEllipsoid(F.pose, 0, 4.2, -3.6, 10.0, 11.4, 10.6);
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
    const bow = 0.2; // each lock is a curved blade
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
    const top = P(7.5, 3.2, -2.3);
    const tip = P(8.6, 3.9, -4.0);
    const rim = P(9.3, 2.2, -4.9);
    const lobe = P(8.0, -1.4, -3.5);
    const bot = P(7.4, -0.5, -2.6);
    const c1 = P(7.9, 4.0, -3.0), c2 = P(9.3, 3.6, -4.8), c3 = P(9.2, 0.0, -4.6), c4 = P(7.5, -1.5, -3.0);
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
