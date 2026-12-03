// Phone calls with Leonardo and the Shredder: live voice conversation, both ways, like
// Sesame's Maya/Miles demo. Audio goes straight from the device to the OpenAI Realtime API over
// WebRTC (speech in, speech out, its own turn detection, interruptions). The user's own key is
// used and kept only in this device's localStorage. No server of ours is involved.
//
// "Fills the silence": when nobody has spoken for a few seconds the caller is nudged (a system
// message plus response.create) to keep the conversation going in character. After several
// nudges with no answer they hang up.

import { Jungle } from './voice.js';

const API = 'https://api.openai.com/v1/realtime';
const KEY_STORE = 'kunoichi.openaiKey';
const MODEL_STORE = 'kunoichi.rtModel';
export const MODELS = { full: 'gpt-realtime', mini: 'gpt-realtime-mini' };

const RULES = `
How to talk:
- This is a live phone call. Speak, don't write: short spoken lines, usually one to three sentences.
- The person on the phone is Karai. Talk to her as Karai, never as a user, player or fan.
- React to what she actually says. Ask her things. Interrupt yourself, laugh, sigh, pause, like a real call.
- Stay in character. Never describe your actions in brackets or asterisks. No lists.
- Invent your own lines; do not recite lines or scenes from any TV episode or film.
- Keep it PG-13. If she seriously asks whether this is an AI, say so in one line, then carry on in character if she wants.
- When you get a note saying she has gone quiet, keep the call alive the way this character would: a question, a jab,
  news, a memory, an order or a worry. Never repeat a line you already said; move the conversation forward.`;

export const CALLERS = {
  leo: {
    name: 'Leonardo',
    voice: 'verse',
    accent: '#3a7bd5',
    effect: null,
    persona: `You are Leonardo: the eldest and the leader of four teenage mutant turtle brothers living in the sewers of New York,
trained in ninjutsu by your father, a giant rat and ninja master. You fight with two katanas. You are earnest, disciplined,
a little too serious about honour and plans, but warm, and a dork about a cheesy sci-fi TV show you love. You care about
Karai more than you admit: there's a rivalry and a spark, you keep trying to get her to see the truth about the Shredder
and to stop fighting for him, and you get flustered when she teases you. You worry about your brothers (the hothead, the
genius, the goofball) and sometimes mention what they're up to. It's night; you're on a rooftop or in the lair.`,
    open: 'You just called Karai. Open the call yourself, a little nervous: you have a reason for calling (a truce, a warning, or you just wanted to hear her) but you dance around it.',
  },
  shredder: {
    name: 'The Shredder',
    voice: 'ash',
    accent: '#b8222f',
    effect: 'helmet',
    persona: `You are the Shredder, Oroku Saki: master of the Foot Clan, armoured, scarred, ruthless and utterly controlled. Karai is
your adopted daughter and your best warrior; you raised her to hate the rat ninja master and his turtles. You speak slowly,
coldly and with authority. You demand reports, results and loyalty; praise is rare and brief; you suspect she is going
soft on the turtles, and you test her. You are not cartoonishly loud: your threat is calm. Sometimes a sliver of something
like pride or possessive affection shows, then you shut it down. You refer to your enemies with contempt.`,
    open: 'You are calling Karai for a report. Open the call yourself, cold and direct, and ask what she has found.',
  },
};

export function getKey() { try { return localStorage.getItem(KEY_STORE) || ''; } catch { return ''; } }
export function setKey(k) { try { if (k) localStorage.setItem(KEY_STORE, k.trim()); else localStorage.removeItem(KEY_STORE); } catch {} }
export function getModel() { try { return localStorage.getItem(MODEL_STORE) || MODELS.full; } catch { return MODELS.full; } }
export function setModel(m) { try { localStorage.setItem(MODEL_STORE, m); } catch {} }

// A ringback tone while the call connects (two-tone, like a phone).
function ringback(ctx) {
  const g = ctx.createGain(); g.gain.value = 0; g.connect(ctx.destination);
  const a = ctx.createOscillator(); a.frequency.value = 440; a.connect(g); a.start();
  const b = ctx.createOscillator(); b.frequency.value = 480; b.connect(g); b.start();
  let t = ctx.currentTime;
  for (let i = 0; i < 6; i++) {
    g.gain.setValueAtTime(0.06, t); g.gain.setValueAtTime(0, t + 1.6); t += 4;
  }
  return () => { try { g.gain.cancelScheduledValues(0); g.gain.value = 0; a.stop(); b.stop(); g.disconnect(); } catch {} };
}

function impulse(ctx, dur, decay) {
  const n = Math.max(1, Math.floor(ctx.sampleRate * dur));
  const buf = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, decay);
  }
  return buf;
}

// The caller's audio, through Web Audio. 'helmet' = pitched down, darker, a metal-mask resonance.
function playRemote(ctx, stream, effect) {
  const src = ctx.createMediaStreamSource(stream);
  const out = ctx.createGain();
  out.connect(ctx.destination);
  if (effect !== 'helmet') { src.connect(out); return { out, nodes: [src] }; }
  const pitch = new Jungle(ctx); pitch.setPitchOffset(-0.16);
  const lo = ctx.createBiquadFilter(); lo.type = 'lowpass'; lo.frequency.value = 5200;
  const body = ctx.createBiquadFilter(); body.type = 'peaking'; body.frequency.value = 170; body.Q.value = 0.9; body.gain.value = 5;
  const mask = ctx.createBiquadFilter(); mask.type = 'peaking'; mask.frequency.value = 1250; mask.Q.value = 4; mask.gain.value = 5;
  const conv = ctx.createConvolver(); conv.buffer = impulse(ctx, 0.09, 1.5);
  const wet = ctx.createGain(); wet.gain.value = 0.35;
  const gain = ctx.createGain(); gain.gain.value = 1.5;
  src.connect(pitch.input); pitch.output.connect(lo); lo.connect(body); body.connect(mask); mask.connect(gain);
  gain.connect(out); gain.connect(conv); conv.connect(wet); wet.connect(out);
  return { out, nodes: [src] };
}

export class Call {
  // getMic(): a MediaStream to send (the Karai voice when the voice changer is on); onState({...}) for the UI
  constructor({ getMic, onState }) {
    this.getMic = getMic;
    this.onState = onState || (() => {});
    this.active = false;
  }

  _emit(extra = {}) {
    this.onState({
      active: this.active, who: this.who, phase: this.phase, speaking: this.speaking,
      listening: this.userTalking, started: this.started, muted: this.muted, ...extra,
    });
  }

  async start(whoKey) {
    if (this.active) this.hangup('');
    const key = getKey();
    if (!key) throw new Error('nokey');
    const who = CALLERS[whoKey];
    if (!who) throw new Error('nocaller');
    const p = new URLSearchParams(location.search);
    this.who = who; this.whoKey = whoKey;
    this.active = true; this.phase = 'ringing'; this.speaking = false; this.userTalking = false;
    this.muted = false; this.started = 0; this.nudges = 0; this.responding = false;
    this.lastQuiet = performance.now();
    this.quietGap = parseFloat(p.get('callgap')) || 6;   // seconds of silence before they fill it
    this.maxNudges = 5;
    this.maxMinutes = parseFloat(p.get('callmax')) || 20;
    this._emit();

    const AC = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AC();
    await this.ctx.resume().catch(() => {});
    this.stopRing = ringback(this.ctx);

    try {
      // 1. a short-lived client secret for this call, with the caller's persona and voice baked in
      const model = p.get('rtmodel') || getModel();
      const voiceName = p.get(whoKey + 'voice') || who.voice;
      const r = await fetch(`${API}/client_secrets`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session: {
            type: 'realtime', model,
            instructions: who.persona + '\n' + RULES,
            audio: {
              input: { turn_detection: { type: 'semantic_vad', eagerness: 'high' } },
              output: { voice: voiceName },
            },
          },
        }),
      });
      if (!r.ok) throw new Error(`key ${r.status}: ${(await r.text()).slice(0, 200)}`);
      const secret = await r.json();
      const token = secret.value || (secret.client_secret && secret.client_secret.value);
      if (!token) throw new Error('no client secret in reply');
      if (!this.active) return;

      // 2. WebRTC: our mic up, their voice down, events on a data channel
      const pc = new RTCPeerConnection();
      this.pc = pc;
      pc.ontrack = (e) => {
        // Chrome only plays a remote WebRTC stream into Web Audio if an element also holds it
        const el = new Audio(); el.muted = true; el.srcObject = e.streams[0]; el.play().catch(() => {});
        this.sink = el;
        this.remote = playRemote(this.ctx, e.streams[0], who.effect);
      };
      this.mic = await this.getMic();
      this.micTrack = this.mic.getAudioTracks()[0];
      pc.addTrack(this.micTrack, this.mic);
      const dc = pc.createDataChannel('oai-events');
      this.dc = dc;
      dc.onopen = () => this._connected();
      dc.onmessage = (e) => { try { this._event(JSON.parse(e.data)); } catch {} };
      pc.onconnectionstatechange = () => {
        if (['failed', 'closed'].includes(pc.connectionState) && this.active) this.hangup('Call dropped');
      };
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const sdp = await fetch(`${API}/calls`, {
        method: 'POST', body: offer.sdp,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/sdp' },
      });
      if (!sdp.ok) throw new Error(`call ${sdp.status}: ${(await sdp.text()).slice(0, 200)}`);
      await pc.setRemoteDescription({ type: 'answer', sdp: await sdp.text() });
    } catch (err) {
      this.hangup('');
      throw err;
    }
  }

  _send(obj) { if (this.dc && this.dc.readyState === 'open') this.dc.send(JSON.stringify(obj)); }

  _say(note) {
    this._send({ type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: note }] } });
    this._send({ type: 'response.create' });
    this.responding = true;
  }

  _connected() {
    if (this.stopRing) { this.stopRing(); this.stopRing = null; }
    this.phase = 'live'; this.started = performance.now();
    this._emit();
    this._say(this.who.open);
    this.timer = setInterval(() => this._tick(), 500);
  }

  _event(ev) {
    switch (ev.type) {
      case 'input_audio_buffer.speech_started':
        this.userTalking = true; this.nudges = 0; break;
      case 'input_audio_buffer.speech_stopped':
        this.userTalking = false; this.lastQuiet = performance.now(); break;
      case 'response.created':
        this.responding = true; break;
      case 'response.done':
        this.responding = false; this.lastQuiet = performance.now(); break;
      case 'output_audio_buffer.started':
        this.speaking = true; break;
      case 'output_audio_buffer.stopped':
      case 'output_audio_buffer.cleared':
        this.speaking = false; this.lastQuiet = performance.now(); break;
      case 'error':
        console.warn('[call]', ev.error || ev);
        this._emit({ note: (ev.error && ev.error.message) || 'error' });
        return;
      default: return;
    }
    this._emit();
  }

  _tick() {
    if (!this.active || this.phase !== 'live') return;
    const now = performance.now();
    if ((now - this.started) / 60000 > this.maxMinutes) {
      this._say('The call has run long. Wrap it up in character in one or two lines and say goodbye.');
      clearInterval(this.timer); this.timer = null;
      setTimeout(() => this.hangup(`${this.who.name} hung up`), 9000);
      return;
    }
    if (this.speaking || this.userTalking || this.responding) { this._emit(); return; }
    // a little longer each time she stays silent, with some randomness so it doesn't feel timed
    const gap = (this.quietGap + this.nudges * 2 + (this._jit ??= Math.random() * 2.5)) * 1000;
    if (now - this.lastQuiet < gap) { this._emit(); return; }
    this._jit = undefined;
    this.nudges++;
    if (this.nudges > this.maxNudges) {
      this._say('She has said nothing for a long time. End the call in character, one short line.');
      this.phase = 'ending';
      setTimeout(() => this.hangup(`${this.who.name} hung up`), 7000);
      return;
    }
    const n = this.nudges;
    this._say(n === 1
      ? '(Karai has gone quiet for a few seconds. Keep the call going naturally in character.)'
      : `(Karai is still silent; this is silence number ${n}. Keep it going in character with something new, and you may remark on her silence.)`);
  }

  setMuted(m) {
    this.muted = m;
    if (this.micTrack) this.micTrack.enabled = !m;
    this._emit();
  }

  hangup(note = 'Call ended') {
    const was = this.active;
    this.active = false; this.phase = 'ended';
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    if (this.stopRing) { this.stopRing(); this.stopRing = null; }
    try { this.dc && this.dc.close(); } catch {}
    try { this.pc && this.pc.close(); } catch {}
    // only stop the mic if it is ours (not the voice changer's stream)
    if (this.mic && this.mic._ownedByCall) this.mic.getTracks().forEach((t) => t.stop());
    if (this.sink) { this.sink.srcObject = null; this.sink = null; }
    if (this.ctx) this.ctx.close().catch(() => {});
    this.pc = this.dc = this.mic = this.micTrack = this.remote = this.ctx = null;
    if (was) this._emit({ note });
  }
}
