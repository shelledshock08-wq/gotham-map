// WebGL2 cartoon pass for everything that isn't the drawn head:
// flattens the camera image, cel-shades it, recolors body parts into
// Charmcaster's palette (white hair, magenta outfit with a black panel,
// pink skin) and inks the outlines. Backgrounds: comic, lair, stained glass, off.

const VS = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

// Edge-preserving blur (bilateral) at half resolution.
const FS_SMOOTH = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uStep;
in vec2 vUv;
out vec4 o;
void main() {
  vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
  vec3 c0 = texture(uSrc, uv).rgb;
  vec3 acc = c0;
  float ws = 1.0;
  for (int j = -2; j <= 2; j++) {
    for (int i = -2; i <= 2; i++) {
      if (i == 0 && j == 0) continue;
      vec3 c = texture(uSrc, uv + vec2(float(i), float(j)) * uStep).rgb;
      vec3 d = c - c0;
      float w = exp(-dot(d, d) * 22.0 - float(i * i + j * j) * 0.15);
      acc += c * w;
      ws += w;
    }
  }
  o = vec4(acc / ws, 1.0);
}`;

const FS_COMPOSE = `#version 300 es
precision highp float;
uniform sampler2D uS;
uniform sampler2D uSrc;
uniform sampler2D uMask;
uniform vec2 uRes;
uniform float uMirror;
uniform float uMaskOn;
uniform int uMode;
uniform float uTime;
uniform vec4 uPanelA[2];  // per person: panel top xy, bottom xy (px)
uniform vec4 uPanelB[2];  // half width at top, at bottom, on
uniform vec4 uMaskRoi;    // where the mask sits in the (unmirrored) frame, normalized
uniform vec2 uMaskTexel;  // one mask texel in frame-normalized units (edge-aware refine)
uniform float uWarp;      // feminine body-reshape strength (0 = off)
uniform vec2 uShoulder;   // shoulder-mid in output uv
uniform vec2 uHip;        // hip-mid in output uv
uniform float uBodyHalfW; // body half-width in uv, for the reshape falloff
uniform vec4 uArm[6];     // limb segments in px: upper arm, forearm, hand (left then right)
uniform vec3 uArmR;
uniform vec4 uLeg[6];     // thigh, shin, foot (left then right)
uniform vec3 uLegR;
uniform vec4 uHem;        // point on the jacket hem line + unit normal pointing down the body
uniform float uBody;
uniform float uHideUpper;  // 1 = erase the real body above the hip line (the drawn figure covers it)
uniform float uInk;
uniform int uChar;        // 0 = Charmcaster, 1 = Black Widow (your clothes, cartooned), 2 = Black Widow + painted catsuit (?suit)
uniform vec4 uSuitA;      // neck point (px) + body-down unit vector
uniform vec4 uSuitB;      // px per cm, facing camera (0..1), suit frame on, belt on
uniform vec4 uBelt;       // belt line: left and right hip (px)
uniform vec3 uFace;       // drawn face: centre (px) + radius (px); radius 0 = unknown
in vec2 vUv;
out vec4 o;

const vec3 INK = vec3(0.02, 0.0, 0.03);

float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

// cel shading: 4 flat tones picked by brightness relative to the neighbourhood
vec3 tone4(float r, float L, vec3 deep, vec3 shade, vec3 base, vec3 hi, float hiAt) {
  vec3 c = mix(deep, shade, smoothstep(0.575, 0.605, r) * smoothstep(0.035, 0.075, L));
  c = mix(c, base, smoothstep(0.85, 0.88, r));
  return mix(c, hi, smoothstep(hiAt, hiAt + 0.05, r));
}

// Black Widow palette (sampled from the show)
const vec3 W_SUIT = vec3(0.055, 0.051, 0.063);
const vec3 W_SUIT_DEEP = vec3(0.012, 0.01, 0.016);
const vec3 W_PURP = vec3(0.231, 0.224, 0.357);
const vec3 W_PURP_HI = vec3(0.30, 0.29, 0.47);
const vec3 W_GOLD = vec3(0.753, 0.659, 0.22);
const vec3 W_GOLD_SH = vec3(0.471, 0.376, 0.094);
const vec3 W_GOLD_HI = vec3(0.91, 0.85, 0.53);
const vec3 W_RED = vec3(0.78, 0.17, 0.15);

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  float e = 1.0e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}
vec3 hsv2rgb(vec3 c) {
  vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}

float sdSeg(vec2 p, vec4 s) {
  vec2 pa = p - s.xy, ba = s.zw - s.xy;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-3), 0.0, 1.0);
  return length(pa - ba * h);
}
float capsule(vec2 p, vec4 s, float r) { return 1.0 - smoothstep(r - 1.5, r + 1.5, sdSeg(p, s)); }
// short line across a limb at the start of segment s (glove cuff, boot top)
float cuff(vec2 p, vec4 s, float r, float w) {
  vec2 d = normalize(s.zw - s.xy + vec2(1e-4));
  vec2 q = p - s.xy;
  float along = dot(q, d), across = abs(dot(q, vec2(-d.y, d.x)));
  return (1.0 - smoothstep(w * 0.5 - 0.6, w * 0.5 + 0.6, abs(along))) * (1.0 - smoothstep(r - 1.0, r + 1.0, across));
}

vec4 maskAt(vec2 raw) {
  vec2 q = (clamp(raw, 0.0, 1.0) - uMaskRoi.xy) / uMaskRoi.zw;
  float inside = step(0.0, q.x) * step(q.x, 1.0) * step(0.0, q.y) * step(q.y, 1.0);
  return texture(uMask, q) * inside * uMaskOn;
}

// Joint-bilateral refine: pull the coarse 256px mask's edges onto the real image edges using
// the source colour, so thin limbs/hands read cleanly instead of blocky/blobby. A 3x3 kernel
// with a wide reach snaps the boundary harder than a cross. c0 = this pixel's colour.
vec4 maskRefined(vec2 muv, vec3 c0) {
  vec2 tp = uMaskTexel * 1.5;
  vec4 acc = vec4(0.0);
  float wsum = 0.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 mp = muv + vec2(float(i), float(j)) * tp;
      vec3 d = textureLod(uS, vec2(mp.x, 1.0 - mp.y), 0.0).rgb - c0;
      float w = (i == 0 && j == 0) ? 1.6 : exp(-dot(d, d) * 22.0) * exp(-float(i * i + j * j) * 0.4);
      acc += maskAt(mp) * w;
      wsum += w;
    }
  }
  return acc / max(wsum, 1e-4);
}

// Line along the 0.5 contour of a soft mask channel, constant width in pixels.
float iso(float v, float gx, float gy, float halfW) {
  float g = length(vec2(gx, gy));
  float d = abs(v - 0.5) / max(g, 1e-4);
  return (1.0 - smoothstep(halfW - 0.75, halfW + 0.75, d)) * smoothstep(0.004, 0.02, g);
}

vec3 comic(vec3 s) {
  vec3 hsv = rgb2hsv(s);
  float v = hsv.z * 4.0;
  float vq = (floor(v) + smoothstep(0.35, 0.65, fract(v))) / 4.0;
  hsv.z = clamp(mix(vq, hsv.z, 0.25) * 1.05, 0.0, 1.0);
  hsv.y = clamp(hsv.y * 1.3, 0.0, 1.0);
  return hsv2rgb(hsv);
}

vec3 lair(float L, vec2 uv) {
  vec3 c = vec3(0.035, 0.016, 0.06);
  c = mix(c, vec3(0.10, 0.05, 0.17), smoothstep(0.10, 0.16, L));
  c = mix(c, vec3(0.19, 0.11, 0.31), smoothstep(0.30, 0.36, L));
  c = mix(c, vec3(0.33, 0.21, 0.50), smoothstep(0.52, 0.58, L));
  c = mix(c, vec3(0.56, 0.40, 0.78), smoothstep(0.78, 0.84, L));
  float vig = 1.0 - smoothstep(0.35, 0.95, length((uv - 0.5) * vec2(1.0, 1.2)));
  float n = sin(uv.x * 7.0 + uTime * 0.4) * sin(uv.y * 5.0 - uTime * 0.3) * 0.5 + 0.5;
  c += vec3(0.22, 0.03, 0.25) * n * (1.0 - vig) * 0.35;
  return c * mix(0.45, 1.0, vig);
}

// night sky over the city, with stars (Widow's backdrop)
vec3 night(float L, vec2 uv) {
  vec3 c = vec3(0.016, 0.04, 0.10);
  c = mix(c, vec3(0.035, 0.09, 0.20), smoothstep(0.12, 0.18, L));
  c = mix(c, vec3(0.07, 0.16, 0.31), smoothstep(0.34, 0.40, L));
  c = mix(c, vec3(0.13, 0.26, 0.44), smoothstep(0.58, 0.64, L));
  c = mix(c, vec3(0.30, 0.45, 0.62), smoothstep(0.82, 0.88, L));
  vec2 g = uv * vec2(uRes.x / uRes.y, 1.0) * 46.0;
  vec2 id = floor(g);
  float h = hash12(id);
  vec2 sp = hash22(id) * 0.6 + 0.2;
  float d = length(fract(g) - sp);
  float tw = 0.65 + 0.35 * sin(uTime * (1.5 + 3.0 * h) + h * 40.0);
  float star = step(0.86, h) * (1.0 - smoothstep(0.03, 0.09 + 0.05 * h, d)) * tw;
  float vig = 1.0 - smoothstep(0.4, 1.0, length((uv - 0.5) * vec2(1.0, 1.2)));
  return mix(c * mix(0.55, 1.0, vig), vec3(0.85, 0.92, 1.0), star * (1.0 - smoothstep(0.3, 0.5, L)));
}

// position along segment s (0..1) and signed distance across it, px
vec2 segUV(vec2 p, vec4 s) {
  vec2 ba = s.zw - s.xy;
  float l2 = max(dot(ba, ba), 1e-3);
  vec2 pa = p - s.xy;
  return vec2(dot(pa, ba) / l2, dot(pa, vec2(-ba.y, ba.x)) / sqrt(l2));
}

vec3 glass(vec2 uv, float L) {
  vec2 p = uv * vec2(uRes.x / uRes.y, 1.0) * 10.0;
  vec2 ip = floor(p), fp = fract(p);
  float d1 = 9.0, d2 = 9.0;
  vec2 id = vec2(0.0);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 h = hash22(ip + g);
      vec2 r = g + 0.5 + 0.38 * sin(uTime * 0.35 + 6.2831 * h) - fp;
      float d = dot(r, r);
      if (d < d1) { d2 = d1; d1 = d; id = ip + g; }
      else if (d < d2) { d2 = d; }
    }
  }
  float edge = sqrt(d2) - sqrt(d1);
  float h = hash12(id);
  float y = 1.0 - uv.y;
  vec3 top = vec3(0.70, 0.30, 0.86), mid = vec3(0.98, 0.42, 0.78), bot = vec3(1.0, 0.80, 0.42);
  vec3 grad = y < 0.5 ? mix(top, mid, y * 2.0) : mix(mid, bot, y * 2.0 - 1.0);
  vec3 col = grad * (0.78 + 0.36 * h);
  col = mix(col, vec3(1.0, 0.95, 1.0), step(0.92, h) * 0.55);
  col *= 0.9 + 0.2 * L;
  return mix(vec3(0.30, 0.10, 0.36), col, smoothstep(0.03, 0.08, edge));
}

// Feminine reshape: scale the image horizontally around the shoulder->hip axis so the waist
// cinches, the hips widen and the shoulders narrow, following a vertical profile and fading
// out beyond the body so the background is left alone.
vec2 warpBody(vec2 uv) {
  if (uWarp < 0.01) return uv;
  vec2 A = uShoulder, B = uHip;
  vec2 ax = B - A;
  float len = max(length(ax), 1e-3);
  vec2 dir = ax / len;
  vec2 q = uv - A;
  float along = dot(q, dir);
  float t = along / len;                 // 0 shoulders, 1 hips
  vec2 lateral = q - dir * along;
  float d0 = (t - 0.0) / 0.20, dW = (t - 0.5) / 0.20, dH = (t - 0.95) / 0.24, dB = (t - 1.18) / 0.24;
  float k = 1.0 + (-0.13 * exp(-d0 * d0) - 0.22 * exp(-dW * dW) + 0.32 * exp(-dH * dH) + 0.18 * exp(-dB * dB)) * uWarp;
  float fall = 1.0 - smoothstep(uBodyHalfW, uBodyHalfW * 1.9, length(lateral));
  k = mix(1.0, k, fall);
  return A + dir * along + lateral / max(k, 0.3);
}

void main() {
  vec2 uv = vUv;
  if (uMode == 3) {
    float mx0 = mix(uv.x, 1.0 - uv.x, uMirror);
    o = vec4(texture(uSrc, vec2(mx0, 1.0 - uv.y)).rgb, 1.0);
    return;
  }
  vec2 wuv = warpBody(uv);
  float mx = mix(wuv.x, 1.0 - wuv.x, uMirror);
  vec2 suv = vec2(mx, wuv.y);
  vec2 muv = vec2(mx, 1.0 - wuv.y);

  vec3 s = textureLod(uS, suv, 0.0).rgb;
  // gentle gray-world white balance: neutralise coloured room light (magenta LEDs etc.) so the
  // cartoonised background reads natural instead of a colour-cast mess. Her palette is untouched.
  vec3 wbAvg = textureLod(uS, vec2(0.5), 10.0).rgb;
  float wbGray = max((wbAvg.r + wbAvg.g + wbAvg.b) / 3.0, 0.05);
  vec3 wbGain = mix(vec3(1.0), clamp(wbGray / max(wbAvg, vec3(0.05)), 0.5, 2.0), 0.6);
  vec3 sWB = clamp(s * wbGain, 0.0, 1.0);
  float L = luma(s);
  float Lm = luma(textureLod(uS, suv, 4.0).rgb);
  float r = L / max(Lm, 0.04);

  vec2 px = 1.0 / uRes;
  float tl = luma(textureLod(uS, suv + vec2(-px.x, px.y), 0.0).rgb);
  float tc = luma(textureLod(uS, suv + vec2(0.0, px.y), 0.0).rgb);
  float tr = luma(textureLod(uS, suv + vec2(px.x, px.y), 0.0).rgb);
  float ml = luma(textureLod(uS, suv + vec2(-px.x, 0.0), 0.0).rgb);
  float mr = luma(textureLod(uS, suv + vec2(px.x, 0.0), 0.0).rgb);
  float bl = luma(textureLod(uS, suv + vec2(-px.x, -px.y), 0.0).rgb);
  float bc = luma(textureLod(uS, suv + vec2(0.0, -px.y), 0.0).rgb);
  float br = luma(textureLod(uS, suv + vec2(px.x, -px.y), 0.0).rgb);
  float gx = (tr + 2.0 * mr + br) - (tl + 2.0 * ml + bl);
  float gy = (tl + 2.0 * tc + tr) - (bl + 2.0 * bc + br);
  float edge = length(vec2(gx, gy));

  vec4 m = maskRefined(muv, s);
  float person = m.a, hair = m.r, skin = m.g, cloth = m.b;
  float other = max(person - hair - skin - cloth, 0.0);

  vec3 bg;
  if (uMode == 1) bg = uChar >= 1 ? night(L, uv) : lair(L, uv);
  else if (uMode == 2) bg = glass(uv, L);
  else bg = comic(sWB);
  bg = mix(comic(sWB), bg, uMaskOn);

  // body parts are toned from blurrier brightness so fabric/hair texture flattens out
  float L1 = luma(textureLod(uS, suv, 1.5).rgb), r1 = L1 / max(Lm, 0.04);
  float L2 = luma(textureLod(uS, suv, 2.5).rgb), r2 = L2 / max(Lm, 0.04);
  // flatter brightness for the outfit/skin so it reads as drawn, not photographed
  float LB = mix(L1, L2, 0.5), rB = mix(r1, r2, 0.5);
  // her hair is white; only real shadows turn blue-grey
  vec3 hairC = mix(vec3(0.776, 0.839, 0.882), vec3(0.984, 0.992, 0.996), smoothstep(0.62, 0.7, r2));
  hairC = mix(vec3(0.62, 0.70, 0.78), hairC, smoothstep(0.38, 0.45, r2) * smoothstep(0.02, 0.05, L2));
  vec3 skinC = tone4(rB, LB, vec3(0.541, 0.31, 0.369), vec3(0.718, 0.451, 0.486), vec3(0.835, 0.592, 0.592), vec3(0.91, 0.69, 0.678), 1.22);
  // cartoon YOUR real clothes: flatten the real colour into drawn cel bands (hue kept), not her outfit
  vec3 clothC = comic(textureLod(uS, suv, 1.5).rgb);
  vec3 otherC = comic(sWB);
  float hw2 = uInk * 0.5;

  if (uChar >= 1) {
    // her red hair and pale skin (your clothes stay your own, cartooned)
    hairC = mix(vec3(0.486, 0.082, 0.071), vec3(0.659, 0.173, 0.133), smoothstep(0.5, 0.56, r2));
    hairC = mix(vec3(0.298, 0.059, 0.043), hairC, smoothstep(0.26, 0.32, r2) * smoothstep(0.015, 0.035, L2));
    skinC = tone4(rB, LB, vec3(0.659, 0.376, 0.345), vec3(0.796, 0.573, 0.51), vec3(0.949, 0.773, 0.761), vec3(0.98, 0.86, 0.85), 1.22);
  }
  vec3 col;
  float suitAmt = 0.0; // how much of this pixel is painted catsuit (Widow)
  float wInk = 0.0;    // Widow's drawn suit lines
  float bareAmt = 0.0; // shirt painted over as bare neck / neckline
  if (uChar != 2) {
    col = bg * (1.0 - person) + hairC * hair + skinC * skin + clothC * cloth + otherC * other;
  } else {
    float cm = max(uSuitB.x, 0.5);
    vec2 ppS = vec2(wuv.x * uRes.x, (1.0 - wuv.y) * uRes.y); // un-reshaped display px (pose space)
    // gloves and sleeves: anything inside the arm capsules is suit
    float armIn = 0.0;
    for (int i = 0; i < 6; i++) {
      float rr = (i == 2 || i == 5) ? uArmR.z * 1.7 : (i == 1 || i == 4) ? uArmR.y * 1.25 : uArmR.x * 1.25;
      armIn = max(armIn, capsule(ppS, uArm[i], rr));
    }
    float facing = uSuitB.y;
    float region = 0.0, bareNeck = 0.0;
    vec2 dn = uSuitA.zw, ac = vec2(-dn.y, dn.x);
    float along = 0.0, across = 0.0;
    if (uSuitB.z > 0.5) {
      vec2 q = ppS - uSuitA.xy;
      along = dot(q, dn) / cm;
      across = dot(q, ac) / cm;
      // skin above the neck base and inside the V neckline (down to the chest ring)
      float vHalf = 6.0 * clamp(1.0 - along / 16.0, 0.0, 1.0);
      float vd = abs(across) - vHalf;
      float inV = (1.0 - smoothstep(-0.25, 0.25, vd)) * (1.0 - step(16.0, along)) * facing;
      // above the neck base only the neck column stays bare (shoulder tops are suit), and
      // everything well above it is the head
      float neckCol = 1.0 - smoothstep(5.6, 6.8, abs(across));
      float high = 1.0 - smoothstep(-7.5, -6.5, along);
      // with the face known, only the face itself is bare up there: a raised hand is gloved
      if (uFace.z > 0.0) high *= 1.0 - smoothstep(uFace.z * 0.95, uFace.z * 1.1, length(ppS - uFace.xy));
      float above = (1.0 - smoothstep(-0.4, 0.4, along)) * max(neckCol, high);
      region = 1.0 - max(above, inV);
      bareNeck = (1.0 - region) * smoothstep(-8.0, -7.0, along); // neck + V: skin, even over a shirt
      float vLine = (1.0 - smoothstep(hw2 * 0.9 - 0.75, hw2 * 0.9 + 0.75, abs(vd) * cm * 0.85)) * step(0.0, along) * (1.0 - step(15.6, along));
      wInk = max(wInk, vLine * facing);
    }
    float suitR = max(region, armIn);
    float sSkin = skin * suitR, sCloth = cloth * (uSuitB.z > 0.5 ? suitR : 1.0), sOther = other * suitR;
    suitAmt = clamp(sSkin + sCloth + sOther, 0.0, 1.0);
    float cSkin = (cloth - sCloth) * bareNeck * (1.0 - armIn), oSkin = (other - sOther) * bareNeck * (1.0 - armIn);
    bareAmt = clamp(cSkin + oSkin, 0.0, 1.0);

    // catsuit: near-black, purple where light catches it (rims toward the light + bright folds)
    vec2 lightPx = vec2(-0.6, -0.8) * cm * 2.4;
    vec2 dm = vec2(lightPx.x / uRes.x * (uMirror > 0.5 ? -1.0 : 1.0), lightPx.y / uRes.y);
    float rimA = 1.0 - smoothstep(0.3, 0.6, maskAt(muv + dm).a);
    float rimB = 1.0 - smoothstep(0.3, 0.6, maskAt(muv - dm * 0.45).a);
    float fold = smoothstep(1.2, 1.26, r2) * smoothstep(0.05, 0.1, L2);
    float purp = max(max(rimA, rimB * 0.85), fold);
    vec3 suitC = mix(W_SUIT_DEEP, W_SUIT, smoothstep(0.5, 0.56, rB) * smoothstep(0.03, 0.06, LB));
    suitC = mix(suitC, W_PURP, purp);
    suitC = mix(suitC, W_PURP_HI, rimA * smoothstep(1.0, 1.1, rB));

    col = bg * (1.0 - person) + hairC * hair + skinC * (skin - sSkin + cSkin + oSkin) + clothC * (cloth - sCloth - cSkin)
        + otherC * (other - sOther - oSkin) + suitC * suitAmt;
    float onBody = smoothstep(0.35, 0.6, person) * (1.0 - hair);

    // gold bracelets on the forearms, ribbed, with a dark band at the wrist
    for (int k = 0; k < 2; k++) {
      vec4 fa = k == 0 ? uArm[1] : uArm[4];
      vec2 sv = segUV(ppS, fa);
      float R = uArmR.y * 0.8;
      float len = length(fa.zw - fa.xy);
      float band = step(0.56, sv.x) * (1.0 - step(0.99, sv.x)) * (1.0 - smoothstep(R - 1.0, R + 1.0, abs(sv.y)));
      band *= onBody;
      if (band > 0.0) {
        float n = sv.y / R;
        float side = sign((fa.w - fa.y) + 1e-4); // which way "across" points on screen
        vec3 g = mix(W_GOLD_HI, W_GOLD, smoothstep(-0.7, -0.3, n * side));
        g = mix(g, W_GOLD_SH, smoothstep(0.35, 0.55, n * side));
        g = mix(g, W_GOLD_SH * 0.7, step(0.88, sv.x));
        float rib = 1.0 - smoothstep(0.03, 0.09, abs(fract(n * 2.0 + 0.5) - 0.5));
        float ends = 1.0 - smoothstep(hw2 - 0.5, hw2 + 0.5, min(min(abs(sv.x - 0.56), abs(sv.x - 0.99)), abs(sv.x - 0.88)) * len);
        col = mix(col, g, band);
        wInk = max(wInk, band * max(rib * 0.8 * (1.0 - step(0.88, sv.x)), ends));
      }
    }

    if (uSuitB.z > 0.5) {
      // gold ring at the point of the V, and the zip running down to the belt
      float rd = length(vec2(across, along - 16.8));
      float ring = (1.0 - smoothstep(0.32, 0.45, abs(rd - 1.25))) * onBody * facing * (1.0 - armIn);
      col = mix(col, mix(W_GOLD, W_GOLD_HI, step(along, 16.6)), ring);
      wInk = max(wInk, (1.0 - smoothstep(hw2 - 0.5, hw2 + 0.5, abs(abs(rd - 1.25) - 0.45) * cm)) * onBody * facing * (1.0 - armIn));
      float beltAlong = uSuitB.w > 0.5 ? dot((uBelt.xy + uBelt.zw) * 0.5 - uSuitA.xy, dn) / cm - 2.0 : 60.0;
      float zip = (1.0 - smoothstep(hw2 * 0.5, hw2 * 0.5 + 0.8, abs(across) * cm)) * step(18.2, along) * (1.0 - step(beltAlong, along));
      wInk = max(wInk, zip * 0.7 * facing * onBody * (1.0 - armIn));
    }

    if (uSuitB.w > 0.5) {
      // belt of gold discs with the red hourglass buckle
      vec2 hc = (uBelt.xy + uBelt.zw) * 0.5;
      vec2 hx = uBelt.zw - hc;
      float hh = max(length(hx), 1.0);
      vec2 hu = hx / hh, hv = vec2(-hu.y, hu.x);
      float upSgn = dot(hv, dn) > 0.0 ? -1.0 : 1.0;
      vec2 b = ppS - hc;
      float bu = dot(b, hu) / hh, bv = dot(b, hv) / cm * upSgn; // bv > 0 is up
      float du = abs(bu);
      float ok = onBody * (1.0 - armIn);
      float idx = clamp(floor((du - 0.6) / 0.4 + 0.5), 0.0, 4.0);
      float dc = 0.6 + idx * 0.4;
      float e = length(vec2((du - dc) * hh / cm / 2.0, bv / 1.45));
      float disc = (1.0 - smoothstep(0.94, 1.0, e)) * step(0.42, du) * ok;
      vec3 dg = mix(W_GOLD_SH, W_GOLD, smoothstep(-1.0, -0.2, bv));
      dg = mix(dg, W_GOLD_HI, smoothstep(0.5, 0.9, bv) * (1.0 - smoothstep(0.0, 0.5, (du - dc) * sign(bu) * -1.0)));
      col = mix(col, dg, disc);
      wInk = max(wInk, (1.0 - smoothstep(0.0, 0.06, abs(e - 1.0))) * step(0.42, du) * ok);
      vec2 bq = vec2(bu * hh / cm, bv);
      float bd = length(bq);
      float buckle = (1.0 - smoothstep(2.9, 3.0, bd)) * ok * smoothstep(0.0, 0.25, facing);
      vec3 bc = abs(bq.x) < abs(bq.y) * 0.72 ? W_RED : vec3(0.03, 0.02, 0.03);
      bc = mix(bc, mix(W_GOLD, W_GOLD_HI, step(0.0, bv)), step(2.15, bd));
      col = mix(col, bc, buckle);
      wInk = max(wInk, buckle * (1.0 - smoothstep(hw2 - 0.5, hw2 + 0.5, min(abs(bd - 2.15), abs(bd - 2.95)) * cm)));
    }
  }
  if (uHideUpper > 0.5) {
    vec2 ppH = vec2(uv.x * uRes.x, (1.0 - uv.y) * uRes.y);
    float belowHip = smoothstep(-3.0, 3.0, dot(ppH - uHem.xy, uHem.zw)); // 1 below hips, 0 above
    col = mix(col, bg, (1.0 - belowHip) * person); // erase real upper body so the drawn figure replaces it
  }

  vec2 mo = vec2(px.x * 1.5, 0.0), no = vec2(0.0, px.y * 1.5);
  vec4 mR = maskAt(muv + mo), mL = maskAt(muv - mo), mU = maskAt(muv + no), mD = maskAt(muv - no);
  vec4 gxm = (mR - mL) / 3.0;
  vec4 gym = (mU - mD) / 3.0;
  float line = iso(person, gxm.a, gym.a, hw2 * 1.45);
  line = max(line, iso(hair, gxm.r, gym.r, hw2 * 0.8));
  line = max(line, iso(cloth, gxm.b, gym.b, hw2 * 0.8) * (1.0 - max(suitAmt, bareAmt)));

  float edgeInk = smoothstep(0.26, 0.55, edge) * mix(0.08, 1.0, person) * (1.0 - 0.85 * hair) * (1.0 - 0.35 * cloth);
  edgeInk *= 1.0 - 0.85 * max(suitAmt, bareAmt); // painted suit / bare neck: no creases from your real clothes
  if (uMode == 2) edgeInk *= person + (1.0 - uMaskOn);
  float ink = max(max(line, edgeInk), wInk);
  o = vec4(mix(col, INK, ink), 1.0);
}`;

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error('Shader compile failed: ' + log);
  }
  return sh;
}

function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, 'aPos');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Program link failed: ' + gl.getProgramInfoLog(p));
  const uni = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i);
    uni[info.name] = gl.getUniformLocation(p, info.name);
  }
  return { p, uni };
}

export const MODES = ['comic', 'lair', 'glass', 'off'];
const NO_LIMBS = new Float32Array(24).fill(-1e5);

export class ToonRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.lost = false;
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; });
    canvas.addEventListener('webglcontextrestored', () => { this.init(); this.lost = false; });
    this.init();
  }

  init() {
    const gl = this.canvas.getContext('webgl2', {
      alpha: false, antialias: false, depth: false, stencil: false,
      premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    this.smooth = program(gl, VS, FS_SMOOTH);
    this.compose = program(gl, VS, FS_COMPOSE);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    const tex = () => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    this.texSrc = tex();
    this.texMask = tex();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    this.maskVersion = -1;
    this.texS = null;
    this.fbo = gl.createFramebuffer();
    this.w = this.h = 0;
  }

  // GPU name as WebGL reports it (e.g. "ANGLE (Intel ... Direct3D11)" or "SwiftShader" in software)
  rendererInfo() {
    const gl = this.gl;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  }

  resize(w, h) {
    if (w === this.w && h === this.h && this.texS) return;
    const gl = this.gl;
    this.w = w;
    this.h = h;
    this.canvas.width = w;
    this.canvas.height = h;
    const sw = Math.max(1, Math.ceil(w / 2)), sh = Math.max(1, Math.ceil(h / 2));
    if (this.texS) gl.deleteTexture(this.texS);
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    const levels = Math.floor(Math.log2(Math.max(sw, sh))) + 1;
    gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA8, sw, sh);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.texS = t;
    this.sw = sw;
    this.sh = sh;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  uploadMask(mask) {
    if (!mask || mask.version === this.maskVersion) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.texMask);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, mask.w, mask.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, mask.rgba);
    this.maskVersion = mask.version;
  }

  // opts: { mirror, maskOn, maskRoi, mode, time, ink,
  //         panels: up to 2 of [topX, topY, botX, botY, halfTop, halfBot, on],
  //         body: { arms[24], armR[3], legs[24], legR[3], hem[4] } | null }
  render(source, opts) {
    if (this.lost) return false;
    const gl = this.gl;
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindVertexArray(this.vao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texSrc);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);

    // pass 1: bilateral smooth -> half-res texture with mips
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.sw, this.sh);
    gl.useProgram(this.smooth.p);
    gl.uniform1i(this.smooth.uni.uSrc, 0);
    gl.uniform2f(this.smooth.uni.uStep, 2 / this.w, 2 / this.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, this.texS);
    gl.generateMipmap(gl.TEXTURE_2D);

    // pass 2: compose to screen
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.w, this.h);
    const u = this.compose.uni;
    gl.useProgram(this.compose.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texS);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.texSrc);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.texMask);
    gl.uniform1i(u.uS, 0);
    gl.uniform1i(u.uSrc, 1);
    gl.uniform1i(u.uMask, 2);
    gl.uniform2f(u.uRes, this.w, this.h);
    gl.uniform1f(u.uMirror, opts.mirror ? 1 : 0);
    gl.uniform1f(u.uMaskOn, opts.maskOn || 0);
    gl.uniform1i(u.uMode, opts.mode || 0);
    gl.uniform1f(u.uTime, opts.time || 0);
    const pa = new Float32Array(8), pb = new Float32Array(8);
    (opts.panels || []).slice(0, 2).forEach((p, k) => {
      pa.set(p.slice(0, 4), k * 4);
      pb.set([p[4], p[5], p[6], 0], k * 4);
    });
    gl.uniform4fv(u['uPanelA[0]'], pa);
    gl.uniform4fv(u['uPanelB[0]'], pb);
    const roi = opts.maskRoi || { x: 0, y: 0, w: 1, h: 1 };
    gl.uniform4f(u.uMaskRoi, roi.x, roi.y, roi.w, roi.h);
    gl.uniform2f(u.uMaskTexel, (opts.maskTexel && opts.maskTexel[0]) || 0, (opts.maskTexel && opts.maskTexel[1]) || 0);
    gl.uniform1f(u.uWarp, opts.warp || 0);
    gl.uniform2f(u.uShoulder, opts.shoulder ? opts.shoulder[0] : 0.5, opts.shoulder ? opts.shoulder[1] : 0.0);
    gl.uniform2f(u.uHip, opts.hip ? opts.hip[0] : 0.5, opts.hip ? opts.hip[1] : 1.0);
    gl.uniform1f(u.uBodyHalfW, opts.bodyHalfW || 0.3);
    const b = opts.body;
    gl.uniform1f(u.uBody, b ? 1 : 0);
    gl.uniform1f(u.uHideUpper, opts.hideUpper ? 1 : 0);
    gl.uniform4fv(u['uArm[0]'], b ? b.arms : NO_LIMBS);
    gl.uniform4fv(u['uLeg[0]'], b ? b.legs : NO_LIMBS);
    gl.uniform3fv(u.uArmR, b ? b.armR : [0, 0, 0]);
    gl.uniform3fv(u.uLegR, b ? b.legR : [0, 0, 0]);
    gl.uniform4fv(u.uHem, b ? b.hem : [0, 1e6, 0, 1]);
    gl.uniform1f(u.uInk, opts.ink || 2.5);
    const sf = opts.suit;
    gl.uniform1i(u.uChar, opts.char || 0);
    gl.uniform4f(u.uSuitA, sf ? sf.neck[0] : 0, sf ? sf.neck[1] : 0, sf ? sf.down[0] : 0, sf ? sf.down[1] : 1);
    gl.uniform4f(u.uSuitB, sf ? sf.cm : this.h / 170, sf ? sf.front : 1, sf ? 1 : 0, sf && sf.belt ? 1 : 0);
    gl.uniform4fv(u.uBelt, sf && sf.belt ? sf.belt : [0, 0, 1, 0]);
    gl.uniform3fv(u.uFace, sf && sf.face ? sf.face : [0, 0, 0]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(null);
    return true;
  }
}
