// Real-time voice feminization, tuned sultry. No AI and no network: a delay-based pitch
// shifter raises pitch AND formants together (so the voice reads female, not chipmunk), then
// a warm/breathy EQ, compression, a touch of reverb and a loud makeup gain shape it.
// Runs entirely in the browser. Use headphones — monitoring to speakers will howl.
//
// The pitch shifter is the classic "Jungle" (Chris Wilson): two delay lines whose delay time
// is swept by looping buffers, cross-faded, which resamples the signal into a constant shift.

const BUFFER_TIME = 0.100;
const FADE_TIME = 0.050;
const DELAY_TIME = 0.100;

function createFadeBuffer(ctx, activeTime, fadeTime) {
  const length1 = activeTime * ctx.sampleRate;
  const length2 = (activeTime - 2 * fadeTime) * ctx.sampleRate;
  const length = length1 + length2;
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const p = buffer.getChannelData(0);
  const fadeLength = fadeTime * ctx.sampleRate;
  const fadeIndex1 = fadeLength;
  const fadeIndex2 = length1 - fadeLength;
  for (let i = 0; i < length1; ++i) {
    let v;
    if (i < fadeIndex1) v = Math.sqrt(i / fadeLength);
    else if (i >= fadeIndex2) v = Math.sqrt(1 - (i - fadeIndex2) / fadeLength);
    else v = 1;
    p[i] = v;
  }
  for (let i = length1; i < length; ++i) p[i] = 0;
  return buffer;
}

function createDelayTimeBuffer(ctx, activeTime, fadeTime, shiftUp) {
  const length1 = activeTime * ctx.sampleRate;
  const length2 = (activeTime - 2 * fadeTime) * ctx.sampleRate;
  const length = length1 + length2;
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const p = buffer.getChannelData(0);
  for (let i = 0; i < length1; ++i) {
    if (shiftUp) p[i] = (length1 - i) / length;
    else p[i] = i / length1;
  }
  for (let i = length1; i < length; ++i) p[i] = 0;
  return buffer;
}

export class Jungle {
  constructor(ctx) {
    this.context = ctx;
    this.input = ctx.createGain();
    this.output = ctx.createGain();

    const mod1 = ctx.createBufferSource();
    const mod2 = ctx.createBufferSource();
    const mod3 = ctx.createBufferSource();
    const mod4 = ctx.createBufferSource();
    const shiftDown = createDelayTimeBuffer(ctx, BUFFER_TIME, FADE_TIME, false);
    const shiftUp = createDelayTimeBuffer(ctx, BUFFER_TIME, FADE_TIME, true);
    mod1.buffer = shiftDown; mod2.buffer = shiftDown;
    mod3.buffer = shiftUp; mod4.buffer = shiftUp;
    mod1.loop = true; mod2.loop = true; mod3.loop = true; mod4.loop = true;

    const mod1Gain = ctx.createGain();
    const mod2Gain = ctx.createGain();
    const mod3Gain = ctx.createGain(); mod3Gain.gain.value = 0;
    const mod4Gain = ctx.createGain(); mod4Gain.gain.value = 0;
    mod1.connect(mod1Gain); mod2.connect(mod2Gain);
    mod3.connect(mod3Gain); mod4.connect(mod4Gain);

    const modGain1 = ctx.createGain();
    const modGain2 = ctx.createGain();
    const delay1 = ctx.createDelay();
    const delay2 = ctx.createDelay();
    mod1Gain.connect(modGain1); mod2Gain.connect(modGain2);
    mod3Gain.connect(modGain1); mod4Gain.connect(modGain2);
    modGain1.connect(delay1.delayTime);
    modGain2.connect(delay2.delayTime);

    const fade1 = ctx.createBufferSource();
    const fade2 = ctx.createBufferSource();
    const fadeBuffer = createFadeBuffer(ctx, BUFFER_TIME, FADE_TIME);
    fade1.buffer = fadeBuffer; fade2.buffer = fadeBuffer;
    fade1.loop = true; fade2.loop = true;
    const mix1 = ctx.createGain(); mix1.gain.value = 0;
    const mix2 = ctx.createGain(); mix2.gain.value = 0;
    fade1.connect(mix1.gain);
    fade2.connect(mix2.gain);

    this.input.connect(delay1);
    this.input.connect(delay2);
    delay1.connect(mix1);
    delay2.connect(mix2);
    mix1.connect(this.output);
    mix2.connect(this.output);

    this.mod1Gain = mod1Gain; this.mod2Gain = mod2Gain;
    this.mod3Gain = mod3Gain; this.mod4Gain = mod4Gain;
    this.modGain1 = modGain1; this.modGain2 = modGain2;

    const t = ctx.currentTime + 0.05;
    const t2 = t + BUFFER_TIME - FADE_TIME;
    mod1.start(t); mod2.start(t2); mod3.start(t); mod4.start(t2);
    fade1.start(t); fade2.start(t2);
    this._sources = [mod1, mod2, mod3, mod4, fade1, fade2];
  }

  setDelay(d) {
    this.modGain1.gain.setTargetAtTime(0.5 * d, this.context.currentTime, 0.01);
    this.modGain2.gain.setTargetAtTime(0.5 * d, this.context.currentTime, 0.01);
  }

  // mult > 0 shifts up, < 0 down; |mult| ~ octaves (0.4 ≈ a feminine, non-chipmunk lift)
  setPitchOffset(mult) {
    const up = mult > 0 ? 1 : 0;
    this.mod1Gain.gain.value = up ? 0 : 1;
    this.mod2Gain.gain.value = up ? 0 : 1;
    this.mod3Gain.gain.value = up ? 1 : 0;
    this.mod4Gain.gain.value = up ? 1 : 0;
    this.setDelay(DELAY_TIME * Math.abs(mult));
  }
}

// the microphone picked in the call sheet (calls.js), shared with the voice changer
export function micConstraint() {
  let id = '';
  try { id = localStorage.getItem('kunoichi.micId') || ''; } catch {}
  return id ? { deviceId: { exact: id } } : {};
}

export class Voice {
  constructor() {
    this.on = false;
    this.ctx = null;
    this.stream = null;
  }

  async toggle() {
    if (this.on) { this.stop(); return false; }
    await this.start();
    return this.on;
  }

  async start() {
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC();
    this.ctx = ctx;
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false, ...micConstraint() },
    });
    const params = new URLSearchParams(location.search);
    const pitch = parseFloat(params.get('vp')) || 0.36;  // feminine lift, kept low and cool for Karai
    const loud = parseFloat(params.get('vgain')) || 2.4;  // louder than input

    const src = ctx.createMediaStreamSource(this.stream);
    const jungle = new Jungle(ctx);
    jungle.setPitchOffset(pitch);

    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 85;
    const warm = ctx.createBiquadFilter(); warm.type = 'peaking'; warm.frequency.value = 240; warm.Q.value = 0.8; warm.gain.value = 3.5;
    const deharsh = ctx.createBiquadFilter(); deharsh.type = 'peaking'; deharsh.frequency.value = 3000; deharsh.Q.value = 1.1; deharsh.gain.value = -3;
    const air = ctx.createBiquadFilter(); air.type = 'highshelf'; air.frequency.value = 7500; air.gain.value = 3.5;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -26; comp.knee.value = 24; comp.ratio.value = 4; comp.attack.value = 0.006; comp.release.value = 0.18;

    const makeup = ctx.createGain(); makeup.gain.value = loud;

    const conv = ctx.createConvolver(); conv.buffer = this._impulse(ctx, 0.5, 2.6);
    const wet = ctx.createGain(); wet.gain.value = 0.16;
    const dry = ctx.createGain(); dry.gain.value = 1.0;
    const mixOut = ctx.createGain();

    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -2; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.1;

    src.connect(jungle.input);
    jungle.output.connect(hp);
    hp.connect(warm); warm.connect(deharsh); deharsh.connect(air); air.connect(comp); comp.connect(makeup);
    makeup.connect(dry); dry.connect(mixOut);
    makeup.connect(conv); conv.connect(wet); wet.connect(mixOut);
    mixOut.connect(limiter); limiter.connect(ctx.destination);
    // the same processed voice as a stream, so a call (calls.js) hears Karai, not you
    this.dest = ctx.createMediaStreamDestination();
    limiter.connect(this.dest);
    this.outStream = this.dest.stream;

    await ctx.resume();
    this.on = true;
  }

  stop() {
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    if (this.ctx) this.ctx.close().catch(() => {});
    this.ctx = null; this.stream = null; this.outStream = null; this.on = false;
  }

  _impulse(ctx, dur, decay) {
    const n = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const b = ctx.createBuffer(2, n, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch);
      for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, decay);
    }
    return b;
  }
}
