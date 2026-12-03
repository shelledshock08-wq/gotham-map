// "Authentic Spy": Black Widow as drawn in The Avengers: Earth's Mightiest Heroes, on the same
// rig as Charmcaster. The face (eyes, brows, mouth, tongue, blinks) is the shared landmark-driven
// puppet with her colours; hair, bangs and collar are her own shapes. The catsuit, gold bracelets,
// belt and hourglass buckle are painted onto your body by the toon shader (toon.js, uChar = 1).
// Palette sampled from the show's frames (median-cut over the reference stills).

import { project, rotate, projectEllipsoid, lerp, smoothstep } from './geom.js';
import { Charm, Strand, smooth, taper, mix2, H, EYES, LIP_OUT_U, LIP_IN_U } from './charm.js';
import { POSE as P } from './tracker.js';

const TAU = Math.PI * 2;

export const WPAL = {
  ink: '#000000',
  skin: '#f2c5c2', skinShade: '#cb9282', skinDeep: '#a86058',
  hair: '#a82c22', hairShade: '#7c1512', hairDeep: '#4c0f0b', hairHi: '#c9472f', band: '#e8936a',
  iris: '#60c868', irisDeep: '#23703a', pupil: '#123d1e', sclera: '#f6f6f2',
  lips: '#d88078', lipShade: '#a86058', lipHi: '#f2aaa2', mouth: '#4a1418', teeth: '#f4f2ee', tongue: '#c0505a',
  purple: '#a82c22', purpleShade: '#7c1512', // (strand tips are off; kept for safety)
  suit: '#0e0d10', suitHi: '#3b395b', suitHi2: '#4c4a78', lining: '#584898',
  gold: '#c0a838', goldShade: '#786018', goldHi: '#e8d888',
  bite: 'rgba(150, 225, 255, 1)',
};

// Same profile as warpBody() in toon.js: how much the reshape scales the body sideways at t
// (0 = shoulders, 1 = hips), so drawn details land on the reshaped body.
export function warpK(t, warp) {
  const g = (c, w) => Math.exp(-(((t - c) / w) ** 2));
  return 1 + (-0.13 * g(0, 0.2) - 0.22 * g(0.5, 0.2) + 0.32 * g(0.95, 0.24) + 0.18 * g(1.18, 0.24)) * warp;
}

// Her fringe: top contour over the crown (one side to the other), then the lower edge
// (far side -> near side) as tips (t) and notches (n). Head space, cm.
const BANG_TOP = [[9.1, 4.6], [8.7, 9.3], [5.0, 12.5], [0.0, 13.3], [-5.0, 12.5], [-8.7, 9.3], [-9.1, 4.6]];
const BANG_EDGE = [
  ['t', -9.7, 1.0], ['n', -7.6, 6.5], ['t', -5.8, 4.9], ['n', -3.9, 6.9], ['t', -2.0, 5.1],
  ['n', -0.1, 7.1], ['t', 1.8, 5.1], ['n', 3.7, 6.9], ['t', 5.6, 4.9], ['n', 7.6, 6.5], ['t', 9.7, 1.0],
];
const PART = [0.0, 13.4];
// the light band across her crown and fringe (head space centreline)
const BAND = (() => {
  const out = [];
  for (let i = 0; i <= 12; i++) {
    const x = -9.4 + (18.8 * i) / 12;
    out.push([x, 10.9 - 0.035 * x * x]);
  }
  return out;
})();

const W = WPAL;
const strand = (nodes, widths, o) => new Strand(nodes, widths, { pal: W, purpleAt: null, ...o });
const mirrorX = (pts) => pts.map(([x, y, z]) => [-x, y, z]);

export class Widow extends Charm {
  constructor(opts = {}) {
    super();
    this.pal = W;
    this.name = 'Black Widow';
    this.collar = opts.collar !== false;
    this.look = {
      swirl: false,
      glowEyes: false,
      brow: [0.05, 0.1, 0.13, 0.145, 0.125], // heavier, angled brows
      browLift: 0.17,
      lidShadow: 'rgba(150, 80, 80, 0.22)',
      lipLine: '#7a3434',
      lipShine: true,
      liner: 0.26,
    };
    const curtain = [[8.5, 6.4, -0.6], [9.5, 1.4, -1.5], [9.9, -4.2, -2.5], [10.0, -9.6, -3.3], [9.7, -14.4, -3.9]];
    const backSide = [[6.2, 4.0, -7.0], [9.2, -4.0, -7.4], [10.8, -14.0, -7.8], [11.2, -24.0, -8.0], [10.6, -33.0, -8.0], [9.2, -40.5, -8.0]];
    this.strands = {
      // long hair behind the shoulders (drawn behind the body)
      backL: strand(mirrorX(backSide), [5.0, 5.6, 5.8, 5.6, 4.6, 2.6], { stiff: 0.12, tips: 3 }),
      backR: strand(backSide, [5.0, 5.6, 5.8, 5.6, 4.6, 2.6], { stiff: 0.12, tips: 3 }),
      backC: strand([[0, 6.0, -9.5], [0, -5.0, -10.0], [0, -17.0, -10.2], [0, -29.0, -10.2], [0, -38.0, -10.0]],
        [7.0, 8.2, 8.6, 8.0, 5.6], { stiff: 0.12, tips: 4 }),
      // the locks framing the face, over the ears
      sideL: strand(mirrorX(curtain), [2.0, 2.5, 2.6, 2.4, 1.5], { stiff: 0.2, tips: 2 }),
      sideR: strand(curtain, [2.0, 2.5, 2.6, 2.4, 1.5], { stiff: 0.2, tips: 2 }),
    };
    this.bolts = [];
  }

  // Where the catsuit sits when there is no body tracking: from the neck estimate.
  suitFrame() {
    if (!this.neck) return null;
    const th = this.bodyRoll;
    return { neck: this.neck, down: [-Math.sin(th), Math.cos(th)], cm: this.bodyScale, front: 1 };
  }

  drawBack(ctx, F) {
    this.strands.backC.draw(ctx, F);
    this.strands.backL.draw(ctx, F);
    this.strands.backR.draw(ctx, F);
  }

  drawFront(ctx, F) {
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (this.collar && F.body) this.drawCollarW(ctx, F);
    this.drawCap(ctx, F);
    const oval = this.faceOval(F);
    this.drawFace(ctx, F, oval);
    this.drawExpression(ctx, F, oval);
    this.drawNose(ctx, F);
    this.drawMouth(ctx, F);
    for (const E of EYES) this.drawEye(ctx, F, E);
    this.drawBangShadow(ctx, F, oval);
    this.strands.sideL.draw(ctx, F);
    this.strands.sideR.draw(ctx, F);
    this.drawBangs(ctx, F);
    if (this.spell > 0.02) this.drawBite(ctx, F);
  }

  drawTouch() {}

  // her face: lit skin with an angular cheekbone shadow on the shaded side (the show's look)
  drawFace(ctx, F, oval) {
    const { X, Y } = F;
    ctx.save();
    ctx.beginPath();
    smooth(ctx, oval, true);
    ctx.fillStyle = W.skinShade;
    ctx.fill();
    ctx.clip();
    const lit = rotate(F.pose, -0.3, 0.2, 0);
    ctx.save();
    ctx.translate(lit[0] * F.s * 0.8, lit[1] * F.s * 0.8);
    ctx.beginPath();
    smooth(ctx, oval, true);
    ctx.fillStyle = W.skin;
    ctx.fill();
    ctx.restore();
    // cheekbone wedge: temple edge -> under the cheekbone -> toward the mouth -> jaw
    let cx = 0, cy = 0;
    for (const p of oval) { cx += p[0]; cy += p[1]; }
    cx /= oval.length; cy /= oval.length;
    const sideA = [234, 116, 61, 172], sideB = [454, 345, 291, 397];
    const dA = (X[234] - cx) * lit[0] + (Y[234] - cy) * lit[1];
    const dB = (X[454] - cx) * lit[0] + (Y[454] - cy) * lit[1];
    const [e, cb, mc, jw] = dA < dB ? sideA : sideB;
    const turn = Math.abs(F.yaw);
    if (turn < 0.9) {
      const under = mix2([X[cb], Y[cb]], [X[mc], Y[mc]], 0.42);
      const down = rotate(F.pose, 0, -1, 0);
      const u2 = [under[0] + down[0] * F.s * 0.9, under[1] + down[1] * F.s * 0.9];
      ctx.beginPath();
      ctx.moveTo(X[e] + (X[e] - cx) * 0.2, Y[e] + (Y[e] - cy) * 0.2);
      ctx.quadraticCurveTo(X[cb], Y[cb] + down[1] * F.s * 0.5, under[0], under[1]);
      ctx.lineTo(u2[0], u2[1]);
      ctx.lineTo(X[jw] + (X[jw] - cx) * 0.2, Y[jw] + (Y[jw] - cy) * 0.2);
      ctx.closePath();
      ctx.globalAlpha = 0.85 * (1 - smoothstep(0.5, 0.9, turn));
      ctx.fillStyle = W.skinShade;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.restore();
    ctx.beginPath();
    smooth(ctx, oval, true);
    ctx.strokeStyle = W.ink;
    ctx.lineWidth = F.lw;
    ctx.stroke();
  }

  // the upper lip is a shade darker, with a fine dark line where the lips meet
  drawLipDetail(ctx, F, tf, ux, uy, gap) {
    const ou = LIP_OUT_U.map(tf), iu = LIP_IN_U.map(tf);
    ctx.beginPath();
    smooth(ctx, ou.concat(iu.slice().reverse()), true);
    ctx.fillStyle = W.lipShade;
    ctx.fill();
    if (gap < 0.12) {
      ctx.beginPath();
      smooth(ctx, iu, false);
      ctx.strokeStyle = '#3a1010';
      ctx.lineWidth = F.lw * 0.7;
      ctx.stroke();
    }
  }

  drawCap(ctx, F) {
    const e = projectEllipsoid(F.pose, 0, 3.8, -3.4, 10.4, 11.4, 10.8);
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(e.x, e.y, e.rx, e.ry, e.angle, 0, TAU);
    ctx.fillStyle = W.hairShade;
    ctx.fill();
    ctx.clip();
    const lit = rotate(F.pose, -1.0, 0.6, 0);
    ctx.beginPath();
    ctx.ellipse(e.x + lit[0] * F.s, e.y + lit[1] * F.s, e.rx * 0.96, e.ry * 0.96, e.angle, 0, TAU);
    ctx.fillStyle = W.hair;
    ctx.fill();
    this.drawBand(ctx, F);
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
    ctx.strokeStyle = W.hairShade;
    ctx.stroke(soft);
    ctx.strokeStyle = W.ink;
    ctx.stroke(hard);
  }

  // the peach highlight band that runs across her crown and fringe
  drawBand(ctx, F) {
    const pts = BAND.map(([x, y]) => project(F.pose, ...H(x, y, 0.9)));
    const n = pts.length;
    const w = pts.map((_, i) => F.s * 0.55 * Math.sin(Math.PI * (0.08 + 0.84 * (i / (n - 1)))));
    taper(ctx, pts, w);
    ctx.fillStyle = W.band;
    ctx.fill();
  }

  bangPath(F, dx = 0, dy = 0) {
    const Pp = (x, y) => {
      const p = project(F.pose, ...H(x, y, 0.8));
      return [p[0] + dx, p[1] + dy];
    };
    return { top: BANG_TOP.map(([x, y]) => Pp(x, y)), edge: BANG_EDGE.map(([k, x, y]) => ({ k, p: Pp(x, y) })) };
  }

  drawBangShadow(ctx, F, oval) {
    const off = rotate(F.pose, 0.2, -0.45, 0);
    const path = this.bangPath(F, off[0] * F.s, off[1] * F.s);
    ctx.save();
    ctx.beginPath();
    smooth(ctx, oval, true);
    ctx.clip();
    ctx.beginPath();
    this.traceBang(ctx, F, path);
    ctx.closePath();
    ctx.fillStyle = W.skinShade;
    ctx.fill();
    ctx.restore();
  }

  drawBangs(ctx, F) {
    const path = this.bangPath(F);
    const { edge, top } = path;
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
    ctx.save();
    ctx.beginPath();
    this.traceBang(ctx, F, path);
    ctx.closePath();
    ctx.fillStyle = W.hair;
    ctx.fill();
    ctx.clip();
    // each lock: shaded on one side, a deep shadow in the notch
    ctx.beginPath();
    for (const sp of spikes) {
      const m = mix2(mix2(sp.a, sp.b, 0.6), sp.t, 0.1);
      ctx.moveTo(m[0], m[1]);
      ctx.lineTo(sp.t[0], sp.t[1]);
      ctx.lineTo(sp.b[0], sp.b[1]);
      ctx.closePath();
    }
    ctx.fillStyle = W.hairShade;
    ctx.fill();
    this.drawBand(ctx, F);
    ctx.restore();

    ctx.beginPath();
    this.traceBang(ctx, F, path, false);
    ctx.strokeStyle = W.ink;
    ctx.lineWidth = F.lw;
    ctx.stroke();
    const part = project(F.pose, ...H(PART[0], PART[1], 0.8));
    const right = rotate(F.pose, 1, 0, 0);
    ctx.lineWidth = F.lw * 0.7;
    for (let i = 1; i < notches.length - 1; i++) {
      const nP = notches[i];
      const end = mix2(nP, part, 0.8);
      const c = mix2(nP, part, 0.35);
      const bend = (i - notches.length / 2) * 0.15;
      ctx.beginPath();
      ctx.moveTo(nP[0], nP[1]);
      ctx.quadraticCurveTo(c[0] + right[0] * F.s * bend, c[1] + right[1] * F.s * bend, end[0], end[1]);
      ctx.stroke();
    }
  }

  // Her open, stand-up collar with the purple lining, on the body frame (cm, y up from the neck).
  drawCollarW(ctx, F) {
    if (!this.neck) return;
    const s = this.bodyScale, th = this.bodyRoll;
    const ex = [Math.cos(th), Math.sin(th)], ey = [Math.sin(th), -Math.cos(th)];
    const B = (x, y) => [this.neck[0] + s * (x * ex[0] + y * ey[0]), this.neck[1] + s * (x * ex[1] + y * ey[1])];
    const poly = (pts, fill, ink = true) => {
      ctx.beginPath();
      pts.forEach((p, i) => { const q = B(p[0], p[1]); if (i) ctx.lineTo(q[0], q[1]); else ctx.moveTo(q[0], q[1]); });
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      if (ink) { ctx.strokeStyle = W.ink; ctx.lineWidth = F.lw; ctx.stroke(); }
    };
    for (const sg of [-1, 1]) {
      const m = (pts) => pts.map(([x, y]) => [x * sg, y]);
      // outer collar (black) and the purple inside face turned toward the neck
      poly(m([[4.6, -6.0], [5.4, 1.6], [7.2, 5.4], [11.6, 1.2], [12.6, -4.4], [9.0, -7.2]]), W.suit);
      poly(m([[4.6, -6.0], [5.4, 1.6], [7.2, 5.4], [7.8, -0.6], [6.4, -5.0]]), W.lining);
      poly(m([[7.2, 5.4], [11.6, 1.2], [10.4, 0.6], [8.0, 3.0]]), W.suitHi, false);
    }
  }

  // Widow's Bite: electric charge crackling around the bracelets (raise your brows, or X).
  drawBite(ctx, F) {
    const a = this.spell;
    const Bd = F.body;
    if (!Bd) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineJoin = 'miter';
    for (const [wi, ei] of [[P.L_WRIST, P.L_ELBOW], [P.R_WRIST, P.R_ELBOW]]) {
      if (Bd.V[wi] < 0.3) continue;
      // centre of the bracelet: just up the forearm from the wrist
      const hx = lerp(Bd.X[wi], Bd.X[ei], 0.18), hy = lerp(Bd.Y[wi], Bd.Y[ei], 0.18);
      const r = F.s * 3.2 * a;
      const g = ctx.createRadialGradient(hx, hy, 0, hx, hy, r);
      g.addColorStop(0, `rgba(190, 240, 255, ${0.55 * a})`);
      g.addColorStop(0.35, `rgba(80, 170, 255, ${0.25 * a})`);
      g.addColorStop(1, 'rgba(40, 90, 255, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(hx - r, hy - r, r * 2, r * 2);
      const n = 3 + Math.floor(Math.random() * 3);
      for (let k = 0; k < n; k++) {
        const ang = Math.random() * TAU, len = F.s * (2 + Math.random() * 4.5) * a;
        const pts = [[hx, hy]];
        const segs = 5;
        for (let i = 1; i <= segs; i++) {
          const t = i / segs, jit = F.s * 0.8 * (1 - t * 0.4);
          pts.push([hx + Math.cos(ang) * len * t + (Math.random() - 0.5) * jit, hy + Math.sin(ang) * len * t + (Math.random() - 0.5) * jit]);
        }
        for (const [lw, col] of [[F.s * 0.55, `rgba(90, 180, 255, ${0.35 * a})`], [F.s * 0.16, `rgba(235, 250, 255, ${0.95 * a})`]]) {
          ctx.beginPath();
          pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
          ctx.strokeStyle = col;
          ctx.lineWidth = lw;
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  // Form on the suit that the shader can't infer: purple light catching the upper bust, on the
  // reshaped body. Faded out as you turn away.
  drawBodyDetails(ctx, B, lw, warp) {
    const front = smoothstep(0.15, 0.5, B.front);
    if (front < 0.04 || !B.hipsOk) return;
    const down = B.down;
    let across = [-down[1], down[0]];
    if (across[0] < 0) across = [-across[0], -across[1]];
    const L = Math.max(Math.hypot(B.sm[0] - B.hm[0], B.sm[1] - B.hm[1]), B.shoulderW * 0.8);
    const Wd = B.shoulderW * 0.5;
    const pt = (u, t) => {
      const k = warpK(t, warp);
      return [B.sm[0] + across[0] * u * Wd * k + down[0] * t * L, B.sm[1] + across[1] * u * Wd * k + down[1] * t * L];
    };
    ctx.save();
    ctx.globalAlpha = front * 0.6;
    for (const sgn of [-1, 1]) {
      // crescent: outer arc over the top of the bust, inner arc back
      const o = [pt(sgn * 0.22, 0.21), pt(sgn * 0.48, 0.17), pt(sgn * 0.66, 0.23), pt(sgn * 0.66, 0.31)];
      const i = [pt(sgn * 0.57, 0.27), pt(sgn * 0.46, 0.215), pt(sgn * 0.28, 0.225)];
      ctx.beginPath();
      smooth(ctx, o, false);
      smooth(ctx, i, false, false);
      ctx.closePath();
      ctx.fillStyle = W.suitHi;
      ctx.fill();
      // a softer under-curve
      const u0 = pt(sgn * 0.12, 0.3), u1 = pt(sgn * 0.62, 0.4), u2 = pt(sgn * 0.42, 0.47);
      ctx.beginPath(); ctx.moveTo(u0[0], u0[1]); ctx.quadraticCurveTo(u1[0], u1[1], u2[0], u2[1]);
      ctx.strokeStyle = W.suitHi;
      ctx.lineWidth = lw * 1.2;
      ctx.lineCap = 'round';
      ctx.stroke();
    }
    ctx.restore();
  }
}

// Long red hair seen from behind (used by Body.drawBackView).
export const WIDOW_BACK = {
  pal: W,
  strand: () => new Strand([[0, 2, 2], [0.4, -9, 2], [0.8, -19, 2], [1.0, -29, 2], [1.0, -38, 2], [0.8, -46, 2]],
    [9.5, 10.5, 11, 10.5, 9, 6], { stiff: 0.14, tips: 4, purpleAt: null, pal: W }),
  cap: [0, 3.8, -3.4, 10.4, 11.4, 10.8],
};

