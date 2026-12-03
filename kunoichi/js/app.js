// Authentic Kunoichi: camera -> tracking -> cartoon pass -> drawn head -> screen.

import { Tracker } from './tracker.js';
import { ToonRenderer, MODES } from './toon.js';
import { Karai } from './karai.js';
import { Body, bodyFrame } from './body.js';
import { fitSimilarity } from './geom.js';
import { RIGID } from './canonical.js';
import { Capture } from './capture.js';
import { Voice, micConstraint } from './voice.js';
import { handPoints, faceTouches, drawContacts, drawHand, handSize } from './hands.js';
import { Call, getKey, setKey, getModel, setModel, getProvider, setProvider, getLang, setLang, CALLERS, getEdits, setEdits } from './calls.js';

// A WebView freezes silently on an uncaught error. Surface it on screen so a crash is readable
// (and reportable) instead of a mystery freeze. Harmless when nothing goes wrong.
(function installCrashOverlay() {
  function show(msg) {
    let el = document.getElementById('crash');
    if (!el) {
      el = document.createElement('div');
      el.id = 'crash';
      el.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:99999;max-height:50%;overflow:auto;'
        + 'background:rgba(130,0,0,.93);color:#fff;font:12px/1.45 monospace;padding:10px;white-space:pre-wrap;';
      (document.body || document.documentElement).appendChild(el);
    }
    el.textContent = 'ERROR: ' + msg;
  }
  window.addEventListener('error', (e) => show(`${e.message}\n${(e.error && e.error.stack) || `${e.filename}:${e.lineno}:${e.colno}`}`));
  window.addEventListener('unhandledrejection', (e) => show(`promise: ${(e.reason && (e.reason.stack || e.reason.message)) || e.reason}`));
})();

const params = new URLSearchParams(location.search);
const MOBILE = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
// body reshape is OFF in Kunoichi (it looked wrong); ?warp=1 brings the Charmcaster reshape back to test
const warpStrength = (() => { const w = parseFloat(params.get('warp')); return isNaN(w) ? 0 : w; })();
const OPT = {
  local: params.has('local'),
  cpu: params.has('cpu'),
  src: params.get('src'), // test input (image/video URL) instead of the camera
  mirror: params.get('mirror'),
  debug: params.has('debug'),
  spell: params.has('spell'), // preview the spell effect without raising your brows
  back: params.has('back'), // preview the view from behind on a front-facing test image
  figure: params.has('figure'), // preview the drawn, pose-rigged feminine body (WIP)
  desktop: params.has('desktop'), // running inside the Windows app
};
if (OPT.desktop) OPT.local = true;

const $ = (id) => document.getElementById(id);
const TOUCH = matchMedia('(pointer: coarse)').matches;
const ui = {
  start: $('start'), go: $('go'), loader: $('loader'), bar: $('bar'), loadText: $('load-text'),
  err: $('err'), errText: $('err-text'), retry: $('retry'),
  stage: $('stage'), video: $('cam'), out: $('out'),
  hud: $('hud'), flip: $('flip'), modeBtn: $('mode'), modeLabel: $('mode-label'), compare: $('compare'),
  shutter: $('shutter'), ring: $('ring-progress'), toast: $('toast'), status: $('status'), stats: $('stats'), hint: $('hint'),
  flash: $('flash'),
};

// ---------- pose fit setup ----------
const N_LM = 478;
const RIGID_IDX = RIGID.map((r) => r[0]);
const RIGID_W = Float64Array.from(RIGID.map((r) => r[4]));
const P_PLAIN = new Float64Array(RIGID.length * 3), P_MIRROR = new Float64Array(RIGID.length * 3);
RIGID.forEach(([, x, y, z], k) => {
  P_PLAIN.set([x, -y, -z], k * 3);
  P_MIRROR.set([-x, -y, -z], k * 3);
});
const Q = new Float64Array(RIGID.length * 3);

// Landmarks -> screen pixels (mirrored for selfies) and the head pose that fits them.
function fitPose(lm, W, H, mirror, X, Y, Z) {
  for (let i = 0; i < N_LM; i++) {
    const x = lm[i * 3];
    X[i] = (mirror ? 1 - x : x) * W;
    Y[i] = lm[i * 3 + 1] * H;
    Z[i] = lm[i * 3 + 2] * W;
  }
  for (let k = 0; k < RIGID_IDX.length; k++) {
    const i = RIGID_IDX[k];
    Q[k * 3] = X[i]; Q[k * 3 + 1] = Y[i]; Q[k * 3 + 2] = Z[i];
  }
  const P = mirror ? P_MIRROR : P_PLAIN;
  const fit = fitSimilarity(P, Q, RIGID_W);
  // At steep head angles the landmarks go bad and the fitted scale can spike, ballooning the
  // hair across the screen. Cap it to the face's real on-screen height (forehead 10 -> nose base 2)
  // and rebuild the translation for the capped scale so the head stays anchored.
  const faceH = Math.hypot(X[10] - X[2], Y[10] - Y[2]);
  if (faceH > 1) {
    const refS = faceH / 10.35; // |10 - 2| in the canonical model, frontal
    const s = Math.min(Math.max(fit.s, refS * 0.5), refS * 1.45);
    if (s !== fit.s) {
      let sw = 0, pcx = 0, pcy = 0, pcz = 0, qcx = 0, qcy = 0, qcz = 0;
      for (let k = 0; k < RIGID_W.length; k++) {
        const w = RIGID_W[k];
        sw += w;
        pcx += w * P[k * 3]; pcy += w * P[k * 3 + 1]; pcz += w * P[k * 3 + 2];
        qcx += w * Q[k * 3]; qcy += w * Q[k * 3 + 1]; qcz += w * Q[k * 3 + 2];
      }
      pcx /= sw; pcy /= sw; pcz /= sw; qcx /= sw; qcy /= sw; qcz /= sw;
      const R = fit.R;
      fit.t = [
        qcx - s * (R[0] * pcx + R[1] * pcy + R[2] * pcz),
        qcy - s * (R[3] * pcx + R[4] * pcy + R[5] * pcz),
        qcz - s * (R[6] * pcx + R[7] * pcy + R[8] * pcz),
      ];
      fit.s = s;
    }
  }
  return fit;
}

// How much of the user's own hair is at a screen point (0..1), from the smoothed mask.
function hairAt(x, y, W, H, mirror) {
  const m = tracker && tracker.mask;
  if (!m || state.maskOn <= 0) return 0;
  const i = tracker.maskIndex(mirror ? 1 - x / W : x / W, y / H);
  return i < 0 ? 0 : m.soft[i * 4];
}

const body = new Body();
const voice = new Voice();

// ---------- calls with Leonardo and the Shredder (calls.js) ----------
const cs = {
  btn: $('callbtn'), sheet: $('callsheet'), key: $('cs-key'), model: $('cs-model'), close: $('cs-close'),
  via: $('cs-via'), keyLabel: $('cs-key-label'), fine: $('cs-fine'), mic: $('cs-mic'), level: $('cs-level'), lang: $('cs-lang'), test: $('cs-test'),
  ceWho: $('ce-who'), cePersona: $('ce-persona'), ceContext: $('ce-context'), ceOpen: $('ce-open'), ceReset: $('ce-reset'),
  typeForm: $('calltype'), typeInput: $('ct-input'), sayForm: $('ct-say'), dirForm: $('ct-dir'), dirInput: $('ct-dir-input'),
  pip: $('callpip'), pipPic: $('cp-pic'), pipInitial: $('cp-initial'), pipName: $('cp-name'),
  cePic: $('ce-pic'), ceThumb: $('ce-thumb'), cePicClear: $('ce-pic-clear'), heard: $('callheard'),
  bar: $('callbar'), dot: $('cb-dot'), who: $('cb-who'), st: $('cb-st'), mute: $('cb-mute'), end: $('cb-end'),
};
const call = new Call({
  // a clean, echo-cancelled mic: the AI understands it far better than the pitch-shifted voice.
  // ?callkarai sends the voice changer's Karai voice instead (when V is on).
  getMic: async () => {
    if (params.has('callkarai') && voice.on && voice.outStream) return voice.outStream;
    const m = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...micConstraint() } });
    m._ownedByCall = true;
    return m;
  },
  onState: (s) => {
    cs.bar.hidden = !s.active;
    if (cs.typeForm.hidden !== !s.active) {
      cs.typeForm.hidden = !s.active;
      if (!s.active) { cs.typeInput.value = ''; cs.dirInput.value = ''; }
    }
    if (s.active && cs.pip.hidden) showPip(call.whoKey, s.who);
    if (!s.active) cs.pip.hidden = true;
    inCall = !!s.active;
    if (!s.active) cs.heard.hidden = true;
    cs.btn.classList.toggle('live', s.active);
    if (s.note) toast(s.note, 2200);
    if (!s.active) return;
    cs.who.textContent = s.who.name;
    cs.bar.style.setProperty('--accent', s.who.accent);
    let st = 'Calling…';
    if (s.phase === 'live') {
      const sec = Math.floor((performance.now() - s.started) / 1000);
      st = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
    }
    cs.st.textContent = st;
    cs.dot.className = 'dot' + (s.speaking ? ' talk' : s.listening ? ' you' : '');
    cs.mute.classList.toggle('on', !!s.muted);
    cs.heard.textContent = s.heard ? `heard: “${s.heard.trim()}”` : '';
    cs.heard.hidden = !s.heard;
  },
});
const VIA_TEXT = {
  gemini: ['Gemini API key (free, stored only on this device)', 'AIza…',
    'Free: make a key at <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a> with a Google account. ' +
    'Free-tier limits apply, calls stop at about 13 minutes, and Google may use free-tier conversations to improve its products.'],
  openai: ['OpenAI API key (stored only on this device)', 'sk-…',
    'Paid per minute on your OpenAI account (roughly $0.10–0.30 a minute on gpt-realtime).'],
};
function showVia(v) {
  cs.via.value = v;
  cs.key.value = getKey(v);
  cs.keyLabel.textContent = VIA_TEXT[v][0];
  cs.key.placeholder = VIA_TEXT[v][1];
  cs.fine.innerHTML = VIA_TEXT[v][2] + ' Headphones stop them hearing themselves. If you go quiet, they keep talking. During a call, the line under the bar shows what they heard.';
  cs.model.hidden = v !== 'openai';
}
// microphone picker + live level, so you can see the app hears you before calling
let meter = null;
function stopMeter() {
  if (!meter) return;
  cancelAnimationFrame(meter.raf); meter.stream.getTracks().forEach((t) => t.stop()); meter.ctx.close().catch(() => {});
  meter = null; cs.level.style.width = '0';
}
async function startMeter() {
  stopMeter();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, ...micConstraint() } });
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const an = ctx.createAnalyser(); an.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    meter = { stream, ctx, raf: 0 };
    const tick = () => {
      an.getFloatTimeDomainData(buf);
      let sum = 0; for (const v of buf) sum += v * v;
      cs.level.style.width = Math.min(100, Math.sqrt(sum / buf.length) * 900) + '%';
      meter.raf = requestAnimationFrame(tick);
    };
    tick();
    // device names only show once the mic has been allowed, so list them now
    const saved = (() => { try { return localStorage.getItem('kunoichi.micId') || ''; } catch { return ''; } })();
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications');
    cs.mic.innerHTML = '<option value="">Windows default</option>' +
      devs.map((d, i) => `<option value="${d.deviceId}">${(d.label || 'Microphone ' + (i + 1)).replace(/</g, '')}</option>`).join('');
    cs.mic.value = devs.some((d) => d.deviceId === saved) ? saved : '';
  } catch (err) {
    console.warn('[call] mic', err);
    cs.fine.textContent = 'The microphone is blocked. Windows: Settings → Privacy → Microphone → allow apps and desktop apps to use it.';
  }
}
cs.lang.addEventListener('change', () => setLang(cs.lang.value));
// character editor: fields show the defaults until you change them; saved as you type
function loadEditor() {
  const w = cs.ceWho.value, d = CALLERS[w], e = getEdits(w);
  cs.cePersona.value = e.persona || d.persona.replace(/\s*\n\s*/g, ' ');
  cs.ceContext.value = e.context || '';
  cs.ceOpen.value = e.open || d.open;
}
function saveEditor() {
  const w = cs.ceWho.value, d = CALLERS[w];
  const same = (a, b) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
  setEdits(w, {
    persona: same(cs.cePersona.value, d.persona) ? '' : cs.cePersona.value,
    context: cs.ceContext.value,
    open: same(cs.ceOpen.value, d.open) ? '' : cs.ceOpen.value,
  });
}
cs.ceWho.addEventListener('change', loadEditor);
[cs.cePersona, cs.ceContext, cs.ceOpen].forEach((el) => el.addEventListener('input', saveEditor));
cs.ceReset.addEventListener('click', () => { setEdits(cs.ceWho.value, {}); loadEditor(); toast('Back to the default ' + CALLERS[cs.ceWho.value].name, 1400); });
loadEditor();
// typing during a call: what Karai says, and director notes they act on but never answer
cs.sayForm.addEventListener('submit', (e) => { e.preventDefault(); if (call.type(cs.typeInput.value, 'say')) cs.typeInput.value = ''; });
cs.dirForm.addEventListener('submit', (e) => {
  e.preventDefault();
  if (call.type(cs.dirInput.value, 'direct')) { cs.dirInput.value = ''; toast('Direction set', 900); }
});

// the caller's call window: a picture you choose per caller, or an animated voice badge
const picKey = (w) => 'kunoichi.pic.' + w;
const getPic = (w) => { try { return localStorage.getItem(picKey(w)) || ''; } catch { return ''; } };
function showPip(w, who) {
  const pic = getPic(w);
  cs.pip.style.setProperty('--accent', who.accent);
  cs.pipPic.style.backgroundImage = pic ? `url("${pic}")` : '';
  cs.pipPic.classList.toggle('badge', !pic);
  cs.pipInitial.textContent = pic ? '' : who.name.replace(/^The /, '')[0];
  cs.pipName.textContent = who.name;
  cs.pip.hidden = false;
  const tick = () => {
    if (cs.pip.hidden) return;
    const v = call.level();
    pipLvl = pipLvl * 0.6 + v * 0.4;
    cs.pip.style.setProperty('--lvl', pipLvl.toFixed(3));
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
let pipLvl = 0;
function loadThumb() { const pic = getPic(cs.ceWho.value); cs.ceThumb.style.backgroundImage = pic ? `url("${pic}")` : ''; }
cs.ceWho.addEventListener('change', loadThumb);
cs.cePic.addEventListener('change', () => {
  const f = cs.cePic.files && cs.cePic.files[0];
  if (!f) return;
  const img = new Image();
  img.onload = () => {
    // shrink to fit 480 px so it fits in local storage
    const k = Math.min(1, 480 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    try { localStorage.setItem(picKey(cs.ceWho.value), c.toDataURL('image/jpeg', 0.85)); toast('Call picture saved', 1200); }
    catch { toast('That picture is too big to save', 1800); }
    URL.revokeObjectURL(img.src); cs.cePic.value = ''; loadThumb();
  };
  img.onerror = () => toast('Could not read that picture', 1500);
  img.src = URL.createObjectURL(f);
});
cs.cePicClear.addEventListener('click', () => { try { localStorage.removeItem(picKey(cs.ceWho.value)); } catch {} loadThumb(); });
loadThumb();
cs.mic.addEventListener('change', () => {
  try { if (cs.mic.value) localStorage.setItem('kunoichi.micId', cs.mic.value); else localStorage.removeItem('kunoichi.micId'); } catch {}
  startMeter();
});
function openCalls() {
  if (call.active) return;
  cs.model.value = getModel();
  cs.lang.value = getLang();
  showVia(getProvider());
  cs.sheet.hidden = false;
  startMeter();
}
cs.via.addEventListener('change', () => { setKey(cs.key.value, getProvider()); setProvider(cs.via.value); showVia(cs.via.value); });
function closeCalls() { cs.sheet.hidden = true; stopMeter(); }
function placeCall(who) {
  setProvider(cs.via.value);
  setLang(cs.lang.value);
  setKey(cs.key.value);
  setModel(cs.model.value);
  if (!getKey()) { toast(cs.via.value === 'gemini' ? 'Paste your free Gemini key first' : 'Paste your OpenAI API key first', 2200); cs.key.focus(); return; }
  closeCalls();
  call.start(who).catch((err) => {
    console.warn('[call]', err);
    const m = String(err && err.message || err);
    toast(/^key 401/.test(m) || /gemini:.*(api key|API_KEY)/i.test(m) ? 'The key was rejected'
      : /gemini:.*(quota|RESOURCE_EXHAUSTED)/i.test(m) ? 'Free Gemini quota used up for now; try later'
      : /gemini:.*(location|region)/i.test(m) ? 'Gemini free tier is not available in your country' : /Permission|NotAllowed/.test(m) ? 'Microphone blocked'
      : /Failed to fetch|NetworkError/.test(m) ? 'Could not reach OpenAI' : 'Call failed: ' + m.slice(0, 80), 3200);
  });
}
cs.btn.addEventListener('click', () => { if (call.active) call.hangup(); else openCalls(); });
cs.close.addEventListener('click', closeCalls);
cs.sheet.addEventListener('click', (e) => { if (e.target === cs.sheet) closeCalls(); });
cs.sheet.querySelectorAll('.contact').forEach((b) => b.addEventListener('click', () => placeCall(b.dataset.who)));
cs.end.addEventListener('click', () => call.hangup());
cs.mute.addEventListener('click', () => call.setMuted(!call.muted));
window.__call = call;
// tiny scratch copy of the raw frame, to sample your real clothing colour for the drawn figure
let figSampC = null, figSampX = null;
function figSample(src, x, y, W, H, mirror) {
  if (!figSampC) { figSampC = document.createElement('canvas'); figSampC.width = 96; figSampC.height = 128; figSampX = figSampC.getContext('2d', { willReadFrequently: true }); }
  const nx = mirror ? 1 - x / W : x / W, ny = y / H;
  const px = Math.max(0, Math.min(figSampC.width - 1, (nx * figSampC.width) | 0));
  const py = Math.max(0, Math.min(figSampC.height - 1, (ny * figSampC.height) | 0));
  const d = figSampX.getImageData(px, py, 1, 1).data;
  const q = (v) => Math.min(255, Math.round(v / 36) * 36 + 10); // flatten to cartoon bands
  return [q(d[0]), q(d[1]), q(d[2])];
}

// One drawn Karai per tracked face.
const puppets = new Map();
function puppetFor(id) {
  let p = puppets.get(id);
  if (!p) {
    p = { puppet: new Karai(), X: new Float32Array(N_LM), Y: new Float32Array(N_LM), Z: new Float32Array(N_LM) };
    puppets.set(id, p);
  }
  return p;
}

// ---------- state ----------
const state = {
  running: false,
  facing: 'user',
  mirror: true,
  stream: null,
  source: null,
  mode: Math.max(0, MODES.indexOf(params.get('mode') || 'comic')),
  comparing: false,
  maskOn: 0,
  W: 0, H: 0,
  lastNow: 0,
  lastFrameAt: 0,
  frames: 0,
  noFaceSince: 0,
  fps: 0,
  timings: { track: 0, draw: 0 },
  armor: params.has('armor'), // your clothes as her black suit + silver armour (key A / tap the name chip)
  gloves: params.get('gloves') !== '0', // her gloves and bracers over your hands, touch sync (key T)
  lag: 0,        // camera-to-screen delay, ms (smoothed)
  capK: 1,       // canvas size factor; Immersion mode lowers it to keep the delay down
  immersive: false,
  touch: 0,
};

let tracker, toon, capture, trackerReady = null;
const glCanvas = document.createElement('canvas');
const back = document.createElement('canvas');
const backCtx = back.getContext('2d');
const outCtx = ui.out.getContext('2d', { alpha: false });

window.__lens = { state, get tracker() { return tracker; }, frames: 0, face: false };

// ---------- boot ----------
// Desktop app: the native title bar shows progress, so a stuck start is never a silent black window.
function desktopTitle(text) {
  if (OPT.desktop) document.title = text ? `Authentic Kunoichi — ${text}` : 'Authentic Kunoichi';
}

function showError(msg) {
  console.error(msg);
  desktopTitle('error (see window)');
  ui.loader.hidden = true;
  ui.err.hidden = false;
  ui.errText.textContent = msg;
  window.__lens.error = msg;
}

function setProgress(p, text) {
  ui.bar.style.width = `${Math.round(Math.min(1, p) * 100)}%`;
  if (text) {
    ui.loadText.textContent = text;
    desktopTitle(text);
  }
}

const nextPaint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
nextPaint().then(() => console.info('[kunoichi] painted'));

async function boot() {
  ui.start.hidden = true;
  ui.err.hidden = true;
  ui.loader.hidden = false;
  setProgress(0.03, 'Opening your camera…');
  await nextPaint(); // let the loading screen show before the GPU work starts
  try {
    if (!toon) {
      toon = new ToonRenderer(glCanvas);
      const gpu = toon.rendererInfo();
      console.info('[kunoichi] webgl renderer:', gpu);
      if (/swiftshader|llvmpipe|basic render/i.test(gpu)) state.softwareGl = true;
    }
  } catch (e) {
    showError(OPT.desktop
      ? 'Your graphics card did not give the lens WebGL2. Press F9 to restart in safe graphics mode.'
      : 'This browser has no WebGL2, which the lens needs. Try Chrome, Safari 15+ or Firefox.');
    return;
  }
  tracker = tracker || new Tracker({
    local: OPT.local, cpu: OPT.cpu, gpuSeg: params.has('gpuseg'), hands: params.get('hands') !== '0',
    onProgress: (p) => {
      if (!state.running) setProgress(0.1 + 0.85 * p.face, `Summoning Karai… ${Math.round(p.face * 100)}%`);
      else if (p.segState === 'loading') setStatus(`Loading outfit magic… ${Math.round(p.seg * 100)}%`);
      else if (p.segState === 'ready') setStatus('');
      else if (p.segState === 'failed') setStatus('Outfit magic unavailable on this device');
    },
  });
  // one shared load, so "Try again" during a slow download doesn't start a second one
  if (!trackerReady) trackerReady = tracker.init().catch((e) => { trackerReady = null; throw e; });
  try {
    await Promise.all([OPT.src ? useTestSource(OPT.src) : startCamera(state.facing), trackerReady]);
  } catch (e) {
    showError(explain(e));
    return;
  }
  ui.loader.hidden = true;
  ui.hud.hidden = false;
  state.running = true;
  capture = capture || new Capture(ui.out, () => state.stream);
  updateModeLabel();
  toast('Puff your cheeks to vanish in smoke · swing a hand to slash', 3500);
  if (params.has('safe')) toast('Safe graphics mode: drawing in software, so it is slower. Press F9 to try the GPU again.', 6000);
  else if (state.softwareGl) toast('No GPU acceleration here, so expect a low frame rate.', 5000);
  desktopTitle('');
  console.info('[kunoichi] ready', JSON.stringify(tracker.delegates));
  requestWakeLock();
  loop();
  tracker.loadBody();
}

function explain(e) {
  const name = e && e.name;
  if ((name === 'NotAllowedError' || name === 'SecurityError') && OPT.desktop) {
    return 'Windows blocked the camera. Open Settings → Privacy & security → Camera, turn on "Let desktop apps access your camera", then click Try again.';
  }
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Camera access was blocked. Allow the camera for this site in your browser settings, then tap Try again.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera was found on this device.';
  if (name === 'NotReadableError') return 'The camera is busy in another app. Close it and tap Try again.';
  if (!window.isSecureContext) return 'The camera only works over https:// (or on localhost).';
  return `Something went wrong: ${e && e.message ? e.message : e}`;
}

async function startCamera(facing, deviceId = null) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw Object.assign(new Error('Camera API unavailable'), { name: window.isSecureContext ? 'NotFoundError' : 'SecurityError' });
  }
  stopCamera();
  // ask for frames in the screen's orientation (portrait on phones) so nothing gets cropped
  const portrait = window.innerHeight > window.innerWidth;
  // smaller frames on a phone: less pixels into all three models every frame, so it keeps up
  const camLong = MOBILE ? 960 : 1280, camShort = MOBILE ? 540 : 720;
  const video = {
    frameRate: { ideal: MOBILE ? 24 : 30 },
    width: { ideal: portrait ? camShort : camLong }, height: { ideal: portrait ? camLong : camShort },
    ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: facing }),
  };
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video, audio: true });
  } catch (e) {
    // no mic (or mic denied): carry on without sound
    if (e.name === 'NotAllowedError' || e.name === 'NotFoundError' || e.name === 'NotReadableError' || e.name === 'OverconstrainedError') {
      stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
    } else throw e;
  }
  state.stream = stream;
  const track = stream.getVideoTracks()[0];
  const settings = track.getSettings ? track.getSettings() : {};
  state.facing = settings.facingMode || facing || 'user';
  state.deviceId = settings.deviceId || deviceId;
  state.mirror = OPT.mirror !== null ? OPT.mirror !== '0' : state.facing !== 'environment';
  // the OS took the camera away (call, another app): get it back when we're visible
  track.addEventListener('ended', () => {
    if (!document.hidden && state.stream === stream) startCamera(state.facing).catch((e) => showError(explain(e)));
  });
  const v = ui.video;
  v.srcObject = stream;
  v.muted = true;
  v.playsInline = true;
  await v.play();
  if (!v.videoWidth) await new Promise((r) => v.addEventListener('loadedmetadata', r, { once: true }));
  state.source = v;
  tracker && tracker.resetSmoothing();
  puppets.clear();
  body.reset();
  refreshFlip();
  if (state.running) loop();
  return true;
}

function stopCamera() {
  if (state.stream) state.stream.getTracks().forEach((t) => t.stop());
  state.stream = null;
}

async function useTestSource(url) {
  const isVideo = /\.(mp4|webm|mov)(\?|$)/i.test(url);
  const el = isVideo ? document.createElement('video') : new Image();
  el.crossOrigin = 'anonymous';
  if (isVideo) {
    el.muted = true; el.loop = true; el.playsInline = true; el.src = url;
    await el.play();
  } else {
    el.src = url;
    await el.decode();
  }
  state.source = el;
  state.mirror = OPT.mirror !== null ? OPT.mirror !== '0' : true;
  ui.flip.hidden = true;
  return true;
}

async function refreshFlip() {
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    ui.flip.hidden = devs.filter((d) => d.kind === 'videoinput').length < 2;
  } catch (_) { /* keep visible */ }
}

// Phones: front <-> back. Computers: step through the connected webcams.
async function flipCamera() {
  if (OPT.src) return;
  try {
    if (TOUCH) {
      await startCamera(state.facing === 'user' ? 'environment' : 'user');
    } else {
      const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
      if (cams.length < 2) return;
      const i = cams.findIndex((d) => d.deviceId === state.deviceId);
      const next = cams[(i + 1) % cams.length];
      await startCamera(null, next.deviceId);
      toast(next.label || 'Camera switched', 1200);
    }
  } catch (e) {
    toast('Could not switch camera');
    try { await startCamera(state.facing, state.deviceId); } catch (_) { /* leave it */ }
  }
}

// ---------- frame loop ----------
// One callback chain at a time; starting a new one retires the old.
let loopId = 0;
// During a call the lens backs off (default 12 fps, ?callfps=, 0 = no cap) so a weak 2-core laptop
// has CPU left for the audio; otherwise the mic capture stutters and they hear gibberish.
const CALL_FPS = (() => { const f = parseFloat(params.get('callfps')); return isNaN(f) ? 12 : f; })();
let inCall = false, lastLensAt = 0;
function loop() {
  const id = ++loopId;
  const v = state.source;
  const perFrame = v && v.requestVideoFrameCallback && v === ui.video;
  const next = () => (perFrame ? v.requestVideoFrameCallback(cb) : requestAnimationFrame(cb));
  const cb = (now, meta) => {
    if (id !== loopId) return;
    const t = performance.now();
    if (!inCall || !CALL_FPS || t - lastLensAt >= 1000 / CALL_FPS - 4) { lastLensAt = t; frame(now, meta); }
    next();
  };
  next();
}
// a camera switch can leave a frame callback hanging; restart the chain if frames stop
setInterval(() => {
  if (state.running && !document.hidden && performance.now() - state.lastFrameAt > 2000) loop();
}, 1000);

function ensureSize(vw, vh) {
  // cap the canvas (WebGL toon + Canvas2D puppet run at this size every frame) smaller on a phone
  const cap = (MOBILE ? 820 : 1280) * state.capK;
  const k = Math.min(1, cap / Math.max(vw, vh));
  const W = Math.round(vw * k), H = Math.round(vh * k);
  if (W === state.W && H === state.H) return;
  state.W = W; state.H = H;
  ui.out.width = W; ui.out.height = H;
  back.width = W; back.height = H;
  toon.resize(W, H);
  puppets.clear();
}

function frame(now, meta) {
  if (!state.running || document.hidden) return;
  const src = state.source;
  const vw = src.videoWidth || src.naturalWidth || src.width;
  const vh = src.videoHeight || src.naturalHeight || src.height;
  if (!vw || !vh) return;
  ensureSize(vw, vh);
  const { W, H, mirror } = state;
  const dt = state.lastNow ? Math.min(0.1, Math.max(0.001, (now - state.lastNow) / 1000)) : 1 / 30;
  state.lastNow = now;
  state.lastFrameAt = performance.now();

  const t0 = performance.now();
  tracker.process(src, now, vw, vh);
  const t1 = performance.now();

  const lensOn = !state.comparing && MODES[state.mode] !== 'off';
  if (tracker.segState === 'ready' && tracker.mask) state.maskOn = Math.min(1, state.maskOn + dt * 2);

  // whole body (shoulders in view): costume pieces + the view from behind
  const B = lensOn ? bodyFrame(tracker.pose, W, H, mirror) : null;
  if (B && OPT.back) B.front = -1;
  const frames = [];
  const faces = lensOn && !(B && OPT.back) ? tracker.faces : [];
  for (const face of faces) {
    const pup = puppetFor(face.id);
    const pose = fitPose(face.lm, W, H, mirror, pup.X, pup.Y, pup.Z);
    const withBody = B && face.id === tracker.poseFaceId ? B : null;
    let neckline = null;
    if (!withBody) {
      const nl = tracker.findNeckline(face.lm);
      if (nl) neckline = [(mirror ? 1 - nl.x : nl.x) * W, nl.y * H];
    }
    const F = {
      W, H, mirror, X: pup.X, Y: pup.Y, pose, s: pose.s, body: withBody,
      bs: (n) => tracker.blend(face, n), time: now / 1000, dt, neckline,
      hairAt: (x, y) => hairAt(x, y, W, H, mirror), forceSpell: OPT.spell || state.spellOn,
    };
    pup.puppet.update(F);
    frames.push({ F, puppet: pup.puppet });
  }
  for (const id of puppets.keys()) if (!faces.some((f) => f.id === id)) puppets.delete(id);
  frames.sort((a, b) => a.F.s - b.F.s); // farther faces first
  window.__lens.face = faces.length > 0;
  window.__lens.faces = faces.length;
  window.__lens.body = B ? { front: +B.front.toFixed(2), hips: B.hipsOk, poseFace: tracker.poseFaceId } : null;
  window.__lens.slots = faces.map((f) => ({ id: f.id, synthetic: f.synthetic }));
  const backView = B && !frames.some((f) => f.F.body) && B.front < -0.12;

  const panels = frames.map((f) => (f.F.body ? body.panel(f.F.body) : f.puppet.panel()));
  if (B && !frames.some((f) => f.F.body)) panels.push(body.panel(B));
  toon.uploadMask(tracker.mask);
  toon.render(src, {
    mirror, maskOn: state.maskOn, maskRoi: tracker.mask && tracker.mask.roi,
    maskTexel: tracker.mask ? [tracker.mask.roi.w / tracker.mask.w, tracker.mask.roi.h / tracker.mask.h] : [0, 0],
    mode: lensOn ? state.mode : 3, time: now / 1000, ink: Math.max(1.5, H / 400),
    panels: panels.slice(-2), body: body.uniforms(B), hideUpper: (OPT.figure || state.figureOn) && !!B,
    warp: B ? warpStrength : 0, armor: state.armor,
    shoulder: B ? [B.sm[0] / W, B.sm[1] / H] : null,
    hip: B ? [B.hm[0] / W, B.hm[1] / H] : null,
    bodyHalfW: B ? Math.max(B.shoulderW, Math.hypot(B.X[23] - B.X[24], B.Y[23] - B.Y[24]) || 0) * 0.8 / W : 0.3,
  });
  outCtx.drawImage(glCanvas, 0, 0);

  if (frames.length || B) {
    backCtx.clearRect(0, 0, W, H);
    for (const { F, puppet } of frames) puppet.drawBack(backCtx, F);
    const m = tracker.mask;
    if (m && state.maskOn > 0) {
      const r = m.roi;
      backCtx.save();
      backCtx.globalCompositeOperation = 'destination-out';
      backCtx.globalAlpha = state.maskOn;
      if (mirror) { backCtx.translate(W, 0); backCtx.scale(-1, 1); }
      backCtx.drawImage(m.cutCanvas, r.x * W, r.y * H, r.w * W, r.h * H);
      backCtx.restore();
    }
    outCtx.drawImage(back, 0, 0);
    const lw = B ? Math.max(1.6, (B.scale / 34) * 0.11) : 2;
    if ((OPT.figure || state.figureOn) && B) {
      if (!figSampC) figSample(src, 0, 0, W, H, mirror); // lazily create the scratch canvas
      figSampX.drawImage(src, 0, 0, figSampC.width, figSampC.height);
      body.drawFigure(outCtx, B, (x, y) => figSample(src, x, y, W, H, mirror), lw);
    }
    if (backView) body.drawBackView(outCtx, B, dt, lw); // her hair/head over the back of the figure
    if (B && !backView && !(OPT.figure || state.figureOn)) body.drawChest(outCtx, B, lw);
    for (const { F, puppet } of frames) puppet.drawFront(outCtx, F);
  }
  drawGloves(frames, B, W, H, mirror, lensOn);
  const t2 = performance.now();
  measureLag(meta, t0, t2);

  // hints
  if (!faces.length && !B && lensOn) {
    if (!state.noFaceSince) state.noFaceSince = now;
    else if (now - state.noFaceSince > 1500) setStatus('Show me your face 👀', true);
  } else if (state.noFaceSince) {
    state.noFaceSince = 0;
    setStatus('', true);
  }

  state.frames++;
  window.__lens.frames = state.frames;
  state.fps = state.fps ? state.fps * 0.95 + (1 / dt) * 0.05 : 1 / dt;
  state.timings.track = state.timings.track * 0.9 + (t1 - t0) * 0.1;
  state.timings.draw = state.timings.draw * 0.9 + (t2 - t1) * 0.1;
  if (OPT.debug && state.frames % 10 === 0) {
    const d = tracker.delegates;
    ui.stats.hidden = false;
    ui.stats.textContent = `${W}x${H} ${state.fps.toFixed(0)} fps | lag ${state.lag.toFixed(0)} ms | hand ${d.hand || '-'} x${tracker.handEvery} | track ${state.timings.track.toFixed(1)} ms | draw ${state.timings.draw.toFixed(1)} ms | face ${d.face} pose ${d.pose || '-'} seg ${d.seg || tracker.segState} x${tracker.segEvery}${B ? ` | facing ${B.front.toFixed(2)}` : ''}`;
  }
}

// ---------- her hands + touch sync ----------
function drawGloves(frames, B, W, H, mirror, lensOn) {
  const hands = lensOn && state.gloves && tracker.hands ? tracker.hands : [];
  state.touch = 0;
  window.__lens.hands = hands.length;
  if (!hands.length) return;
  const lw = Math.max(1.5, H / 400) * 1.1;
  const HP = hands.map((h) => ({ h, P: handPoints(h, W, H, mirror) }));
  // your fingertips on your face: her fingertips on her face, with the shadow they cast
  const faces = frames.map(({ F, puppet }) => ({ s: F.s, oval: puppet.faceOval(F) }));
  const touches = faceTouches(HP.map((x) => x.P), faces);
  state.touch = touches.length;
  window.__lens.touch = touches.length;
  drawContacts(outCtx, touches, [-0.6, -0.8]);
  for (const { h, P } of HP) {
    let elbow = null;
    if (B) {
      // the pose wrist nearest this hand gives its elbow (15/13 left, 16/14 right)
      const size = handSize(P);
      let best = size * 1.6;
      for (const [wi, ei] of [[15, 13], [16, 14]]) {
        const d = Math.hypot(B.X[wi] - P[0][0], B.Y[wi] - P[0][1]);
        if (d < best && B.V[ei] > 0.3) { best = d; elbow = [B.X[ei], B.Y[ei]]; }
      }
    }
    drawHand(outCtx, P, h.back, elbow, lw);
  }
}

// ---------- camera-to-screen delay ----------
// From the moment the camera captured the frame (requestVideoFrameCallback metadata) to when the
// frame is drawn, plus one display refresh. Past roughly 200 ms a mirror body stops feeling like
// yours, so Immersion mode shrinks the canvas until it's back under ~150 ms.
let lagChip = null;
function measureLag(meta, t0, t2) {
  const cap = meta && (meta.captureTime || meta.receiveTime || meta.presentationTime);
  const lag = (cap && cap <= t2 ? t2 - cap : t2 - t0 + 1000 / Math.max(5, state.fps || 30)) + 16;
  state.lag = state.lag ? state.lag * 0.9 + lag * 0.1 : lag;
  window.__lens.lag = Math.round(state.lag);
  if (state.immersive && t2 - (state.adaptAt || 0) > 1500) {
    state.adaptAt = t2;
    const k0 = state.capK;
    if (state.lag > 170 && state.capK > 0.4) state.capK *= 0.85;
    else if (state.lag < 110 && state.capK < 1) state.capK = Math.min(1, state.capK / 0.85);
    tracker.lowLatency = state.lag > 150 || (tracker.lowLatency && state.lag > 120);
    if (state.capK !== k0) console.info('[kunoichi] immersion: canvas x' + state.capK.toFixed(2) + ' for lag ' + state.lag.toFixed(0) + ' ms');
  }
  if ((state.immersive || OPT.debug) && state.frames % 10 === 0) {
    if (!lagChip) {
      lagChip = document.createElement('div');
      lagChip.id = 'lagchip';
      lagChip.style.cssText = 'position:fixed;left:10px;bottom:10px;z-index:40;font:600 11px/1 ui-monospace,monospace;'
        + 'padding:5px 7px;border-radius:6px;background:rgba(0,0,0,.45);pointer-events:none;opacity:.75';
      document.body.appendChild(lagChip);
    }
    const l = state.lag;
    lagChip.hidden = false;
    lagChip.style.color = l < 150 ? '#7ee08a' : l < 210 ? '#f0c45a' : '#ff6b6b';
    lagChip.textContent = `${l.toFixed(0)} ms · ${state.fps.toFixed(0)} fps${state.touch ? ' · touch' : ''}`;
  } else if (lagChip && !state.immersive && !OPT.debug) lagChip.hidden = true;
}

// ---------- Immersion mode (key I) + the "becoming" warm-up (key B) ----------
// Esc in full screen is taken by the browser (it leaves full screen), so leaving full screen
// also leaves Immersion mode
document.addEventListener('fullscreenchange', () => {
  if (document.fullscreenElement) state.immFull = state.immersive;
  else if (state.immersive && state.immFull) setImmersive(false);
});
function setImmersive(on) {
  state.immersive = on;
  document.body.classList.toggle('clean', on);
  if (on) {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {});
    toast('Immersion: full screen, no UI, lowest delay. I or Esc to leave.', 2600);
    if (!state.warmedUp) setTimeout(() => state.immersive && startBecoming(), 2800);
  } else {
    state.capK = 1; state.immFull = false; tracker.lowLatency = false;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    stopBecoming();
    if (lagChip && !OPT.debug) lagChip.hidden = true;
  }
}

const BECOMING = [
  { text: 'Look her in the eyes. Slow breath in… and out.', ms: 8000 },
  { text: 'Raise one hand in front of you and turn it slowly. Those are her gloves.', ms: 9000 },
  { text: 'Slowly stroke your cheek with your fingertips. Watch her do it.', ms: 14000, touch: 4000 },
  { text: 'Trace your jawline down to your chin.', ms: 10000, touch: 3000 },
  { text: 'Rest two fingers on your lips.', ms: 8000, touch: 2500 },
  { text: 'Narrow your eyes. Smirk. That is your face.', ms: 8000 },
  { text: 'Say it out loud: “I am Karai.”', ms: 6000 },
];
let becoming = null;
function startBecoming() {
  stopBecoming();
  state.warmedUp = true;
  const box = document.createElement('div');
  box.id = 'becoming';
  box.style.cssText = 'position:fixed;left:50%;bottom:9%;transform:translateX(-50%);z-index:45;max-width:min(560px,88vw);'
    + 'text-align:center;color:#f3efe9;font:500 clamp(16px,2.6vw,22px)/1.35 system-ui,sans-serif;'
    + 'text-shadow:0 2px 10px #000,0 0 2px #000;transition:opacity .5s;cursor:pointer';
  const line = document.createElement('div');
  const bar = document.createElement('div');
  bar.style.cssText = 'height:2px;margin:10px auto 0;width:0;background:#b8222f;transition:width .2s linear';
  box.append(line, bar);
  box.addEventListener('click', stopBecoming);
  document.body.appendChild(box);
  becoming = { box, line, bar, step: -1, t0: 0, touched: 0, last: performance.now() };
  const next = () => {
    const b = becoming;
    if (!b) return;
    b.step++;
    if (b.step >= BECOMING.length) { stopBecoming(); return; }
    b.t0 = performance.now(); b.touched = 0;
    b.box.style.opacity = 0;
    setTimeout(() => { if (becoming === b) { b.line.textContent = BECOMING[b.step].text; b.box.style.opacity = 1; } }, 350);
  };
  next();
  becoming.timer = setInterval(() => {
    const b = becoming;
    if (!b) return;
    const now = performance.now(), dt = now - b.last;
    b.last = now;
    const st = BECOMING[b.step];
    if (st.touch && state.touch) b.touched += dt;
    const p = st.touch ? Math.max((now - b.t0) / st.ms, b.touched / st.touch) : (now - b.t0) / st.ms;
    b.bar.style.width = Math.min(100, p * 100) + '%';
    b.line.style.color = st.touch && state.touch ? '#ffd9de' : '#f3efe9';
    if (p >= 1) next();
  }, 100);
}
function stopBecoming() {
  if (!becoming) return;
  clearInterval(becoming.timer);
  becoming.box.remove();
  becoming = null;
}

// ---------- UI ----------
let toastTimer = 0;
function toast(msg, ms = 2200) {
  ui.toast.textContent = msg;
  ui.toast.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ui.toast.classList.remove('on'), ms);
}

let statusOwner = null;
function setStatus(msg, face = false) {
  // face hints take priority over loading text
  if (!face && statusOwner === 'face' && ui.status.textContent) return;
  statusOwner = face ? 'face' : 'load';
  ui.status.textContent = msg;
  ui.status.classList.toggle('on', !!msg);
}

const MODE_NAMES = { lair: 'Night city', glass: 'Dojo', comic: 'Comic', off: 'Lens off' };
function updateModeLabel() {
  ui.modeLabel.textContent = MODE_NAMES[MODES[state.mode]];
}
function cycleMode(step = 1) {
  state.mode = (state.mode + step + MODES.length) % MODES.length;
  updateModeLabel();
  toast(MODE_NAMES[MODES[state.mode]], 900);
}

async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator) state.wake = await navigator.wakeLock.request('screen');
  } catch (_) { /* optional */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !state.running) return;
  requestWakeLock();
  const t = state.stream && state.stream.getVideoTracks()[0];
  if (!OPT.src && (!t || t.readyState === 'ended')) startCamera(state.facing).catch((e) => showError(explain(e)));
});

ui.go.addEventListener('click', boot);
ui.retry.addEventListener('click', boot);
ui.flip.addEventListener('click', flipCamera);
ui.modeBtn.addEventListener('click', () => cycleMode(1));
function toggleArmor() {
  state.armor = !state.armor;
  toast(state.armor ? 'Armour: your clothes in her black and silver' : 'Armour off: your own clothes', 1400);
}
document.querySelector('#hud .chip').addEventListener('click', toggleArmor);
const setCompare = (on) => { state.comparing = on; ui.compare.classList.toggle('down', on); };
ui.compare.addEventListener('pointerdown', (e) => { e.preventDefault(); setCompare(true); });
for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) ui.compare.addEventListener(ev, () => setCompare(false));

// stage gestures: swipe = change background, double tap = flip camera
{
  // event timestamps, not handler time: a busy frame must not turn a swipe into a drag
  let sx = 0, sy = 0, st = 0, lastTap = -1e9;
  ui.stage.addEventListener('pointerdown', (e) => { sx = e.clientX; sy = e.clientY; st = e.timeStamp; });
  ui.stage.addEventListener('pointerup', (e) => {
    const dx = e.clientX - sx, dy = e.clientY - sy, dtm = e.timeStamp - st;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && dtm < 700) { cycleMode(dx < 0 ? 1 : -1); return; }
    if (Math.hypot(dx, dy) < 12 && dtm < 300) {
      if (e.timeStamp - lastTap < 320) { lastTap = -1e9; flipCamera(); } else lastTap = e.timeStamp;
    }
  });
}

// recording (hold the shutter, or R on a keyboard)
const MAX_REC_MS = 60000;
let recording = false;
function resetShutter() {
  ui.shutter.classList.remove('down', 'rec');
  ui.ring.style.strokeDashoffset = '289';
}
async function startRecording() {
  if (recording || !capture) return;
  recording = await capture.startVideo((p) => {
    ui.ring.style.strokeDashoffset = `${(1 - p) * 289}`;
  }, MAX_REC_MS, () => { recording = false; resetShutter(); });
  if (recording) ui.shutter.classList.add('rec');
}
function stopRecording() {
  if (!recording) return;
  recording = false;
  capture.stopVideo();
  resetShutter();
}
function takePhoto() {
  if (!capture) return;
  ui.flash.classList.remove('on');
  void ui.flash.offsetWidth;
  ui.flash.classList.add('on');
  capture.photo();
}

// shutter: tap = photo, hold = video (like Snapchat)
{
  let holdTimer = 0, downAt = 0;
  const start = (e) => {
    e.preventDefault();
    if (!state.running || !capture) return;
    downAt = performance.now();
    ui.shutter.classList.add('down');
    holdTimer = setTimeout(() => { holdTimer = 0; startRecording(); }, 280);
  };
  const end = () => {
    if (!downAt) return;
    downAt = 0;
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = 0;
      resetShutter();
      takePhoto();
      return;
    }
    stopRecording();
    resetShutter();
  };
  ui.shutter.addEventListener('pointerdown', start);
  ui.shutter.addEventListener('pointerup', end);
  ui.shutter.addEventListener('pointercancel', end);
  ui.shutter.addEventListener('pointerleave', end);
  ui.shutter.addEventListener('contextmenu', (e) => e.preventDefault());
}

// keyboard (desktop): Space photo, R record, arrows background, H hide the UI, M mirror, C camera, F fullscreen
document.addEventListener('keydown', (e) => {
  if (!state.running || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
  const k = e.key.toLowerCase();
  if (k === ' ' || k === 'enter') { e.preventDefault(); takePhoto(); }
  else if (k === 'r') { if (recording) stopRecording(); else startRecording(); }
  else if (k === 'arrowright') cycleMode(1);
  else if (k === 'arrowleft') cycleMode(-1);
  else if (k === 'h') {
    const hide = !document.body.classList.contains('clean');
    document.body.classList.toggle('clean', hide);
    if (hide) toast('UI hidden — press H to bring it back', 1500);
  } else if (k === 'm') {
    state.mirror = !state.mirror;
    tracker.resetSmoothing();
    puppets.clear();
    body.reset();
    toast(state.mirror ? 'Mirrored' : 'Not mirrored', 900);
  } else if (k === 'c') flipCamera();
  else if (k === 'f') {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
  } else if (k === 'g') {
    state.figureOn = !state.figureOn;
    toast(state.figureOn ? 'Drawn body: on (beta)' : 'Drawn body: off', 1200);
  } else if (k === 'a') {
    toggleArmor();
  } else if (k === 'x') {
    state.spellOn = !state.spellOn;
    toast(state.spellOn ? 'Smoke bomb' : 'Smoke off', 900);
  } else if (k === 'p') {
    if (call.active) call.hangup(); else openCalls();
  } else if (k === 'escape') {
    if (becoming) stopBecoming();
    else if (state.immersive) setImmersive(false);
    else closeCalls();
  } else if (k === 'i') {
    setImmersive(!state.immersive);
  } else if (k === 'b') {
    if (becoming) stopBecoming(); else startBecoming();
  } else if (k === 't') {
    state.gloves = !state.gloves;
    toast(state.gloves ? 'Her gloves + touch sync: on' : 'Gloves off: your own hands', 1400);
  } else if (k === 'v') {
    voice.toggle()
      .then((on) => toast(on ? 'Voice: Karai — use headphones 🎧' : 'Voice off', 1800))
      .catch(() => toast('Could not start voice (microphone blocked)', 1800));
  }
});
if (!TOUCH) ui.hint.textContent = 'I immersion · Space photo · R record · ← → background · X smoke · A armour · T gloves · V voice · P call · H hide UI';
// ?voice starts the voice changer on the first tap (phones have no keyboard; audio needs a gesture)
if (new URLSearchParams(location.search).has('voice')) {
  const kick = () => { voice.start().then(() => toast('Voice: Karai — use headphones 🎧', 1800)).catch(() => {}); };
  document.addEventListener('pointerdown', kick, { once: true });
}

if ('serviceWorker' in navigator && !params.has('nosw') && !OPT.local && !OPT.src && location.protocol === 'https:') {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

if (params.has('autostart') || OPT.src || OPT.desktop) boot();
