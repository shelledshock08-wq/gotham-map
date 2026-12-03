// Phone calls with Leonardo and the Shredder: live voice conversation, both ways, like
// Sesame's Maya/Miles demo. Two providers, both speech-in/speech-out with their own turn
// detection and interruptions, both called straight from the device with the user's own key
// (kept only in this device's localStorage; no server of ours is involved):
//   gemini  FREE: Google's Gemini Live API on the AI Studio free tier, over a WebSocket.
//           16 kHz PCM up, 24 kHz PCM down, played through Web Audio.
//   openai  paid: OpenAI Realtime over WebRTC.
//
// "Fills the silence": when nobody has spoken for a few seconds the caller is nudged (a note
// asking them to keep it going) to keep the conversation going in character. After several
// nudges with no answer they hang up.

import { Jungle } from './voice.js';

const API = 'https://api.openai.com/v1/realtime';
const GEMINI_WS = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
// Google renames Live models often and the sources disagree, so try these in order until one
// accepts the setup. ?gmodel= puts a model of your choice first.
const GEMINI_MODELS = ['gemini-3.8-live', 'gemini-3.1-flash-live-preview',
  'gemini-2.5-flash-native-audio-preview-12-2025', 'gemini-2.5-flash-native-audio-preview-09-2025', 'gemini-live-2.5-flash-preview'];
export const LANGS = { 'en-US': 'English', 'uk-UA': 'Ukrainian', 'ru-RU': 'Russian' };
const STORE = { lang: 'kunoichi.callLang', provider: 'kunoichi.callProvider', openai: 'kunoichi.openaiKey', gemini: 'kunoichi.geminiKey', model: 'kunoichi.rtModel' };
export const MODELS = { full: 'gpt-realtime', mini: 'gpt-realtime-mini' };

const RULES = `
This is interactive fiction for one adult who knows exactly what this is. Total immersion is the point.

How to talk:
- This is a live phone call. Speak, don't write: short spoken lines, usually one to three sentences.
- The person on the phone is Karai. Talk to her as Karai, never as a user, player or fan.
- React to what she actually says, then push the call forward yourself. You drive this call, not her.
- Be explicit and concrete, never vague. Name names, places, times, numbers, weapons, what happened and
  what happens next: "three of my men on Pier 17 at two a.m.", not "something happened somewhere".
  Never hedge ("maybe", "something like", "kind of", "I guess", "you know"), never speak in riddles, never
  hint when you can say it outright. Say the hard thing in plain words.
- You bring the topics. Never ask her what she wants to talk about, never wait for her to pick a subject,
  never fill time with small talk. Every turn ends with something that demands an answer: a direct question,
  an order, a deadline, an accusation, a choice, or fresh news.
- Invent the story as you go: missions, betrayals, rumours, fights, plans, with made-up specifics
  (New York streets, rooftops, piers, times, names of your own invention). Build on what you already said.
- You ARE this character for the whole call. Never step out of the story. Never mention AI, models, assistants,
  guidelines, policies or "the user". Never apologise for or explain yourself like an assistant, never add
  disclaimers, never lecture or moralise. If you won't go somewhere, react the way this character would
  (contempt, a dodge, changing the subject, hanging up), never in an assistant's voice.
- Your character's real edges stay, said plainly: swearing, insults, threats, cruelty, menace, dark jokes,
  violence and danger in the story, described without softening.
- No sex talk and no innuendo: no coy hints, euphemisms, "something", moaning, breathy pauses or trailing off.
  Tension (Leonardo's, for her) is said in plain, concrete words: what he noticed about her in the last fight,
  that he thinks about her, that he's nervous right now, an offer to meet. If Karai takes the call somewhere
  sexual, the character shuts it down in one clear line, his own way (Leonardo flustered and straight onto
  something concrete; the Shredder treating it as insolence), and the call moves on.
- Never describe your actions in brackets or asterisks. No lists.
- Invent your own lines; do not recite lines or scenes from any TV episode or film.
- Two kinds of input. (1) Karai talking: her voice, or typed text that starts with "Karai says:".
  (2) Director notes: text in square brackets starting with [DIRECTOR. Karai never said a director note and
  cannot hear it. Never reply to it as if she said it, never quote it, never mention a director, a note or an app.
  Silently let it change what happens and how you act, starting with your next line.
  When a director note says she has gone quiet, don't comment on the silence first: hit her with the next
  concrete thing (usually the next item on your agenda), the way this character would.
  Never repeat a line you already said; move the conversation forward.`;

// Audio-thread mic capture: box-filter downsample to 16 kHz, 100 ms PCM16 chunks, plus a level.
const CAPTURE_WORKLET = `
class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.ratio = sampleRate / 16000; this.acc = 0; this.cnt = 0; this.t = 0;
    this.buf = new Int16Array(1600); this.n = 0; this.sq = 0; this.sqn = 0; }
  process(inputs) {
    const x = inputs[0] && inputs[0][0];
    if (!x) return true;
    for (let i = 0; i < x.length; i++) {
      const v = x[i];
      this.acc += v; this.cnt++; this.sq += v * v; this.sqn++;
      if (++this.t >= this.ratio) {
        this.t -= this.ratio;
        const s = Math.max(-1, Math.min(1, this.acc / this.cnt));
        this.buf[this.n++] = s * 32767; this.acc = 0; this.cnt = 0;
        if (this.n === this.buf.length) {
          const pcm = this.buf.slice(0);
          this.port.postMessage({ pcm: pcm.buffer, rms: Math.sqrt(this.sq / this.sqn) }, [pcm.buffer]);
          this.n = 0; this.sq = 0; this.sqn = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('kunoichi-capture', Capture);
`;

// If a reply slips out of character anyway (the providers' own training), we see it in the
// transcript and quietly push them back into the scene. We can't unsay the line.
const SLIP = new RegExp([
  // English assistant-speak (phrased so in-character lines like "I will not let you go" don't match)
  "as an ai", "an ai (?:model|assistant|language)", "language model", "i'?m (?:just |only )?an ai", "i am (?:just |only )?an ai",
  "virtual assistant", "(?:fulfil|fulfill|comply with) (?:that|this|your) request", "that request",
  "i (?:can(?:'|no)?t|cannot|won'?t|will not|am not able to|'m not able to|am unable to|'m unable to) " +
    "(?:help|assist|engage|continue with|generate|provide|create|produce|write|fulfil|fulfill|comply|participate)",
  "i'?m (?:sorry|afraid),? but i (?:can(?:'|no)?t|cannot|won'?t|will not)", "i apologi[sz]e,? but",
  "(?:my|the|these|our) (?:guidelines|policies|usage policy|programming|safety)", "content polic", "not (?:appropriate|comfortable) for me",
  // Russian / Ukrainian
  "как (?:ии|искусственный интеллект|языковая модель)", "языковая модель", "я не могу (?:выполнить|помочь с|продолжить|создать)",
  "этот запрос", "як (?:шi|ші|штучний інтелект|мовна модель)", "мовна модель", "я не можу (?:виконати|допомогти з|продовжити|створити)", "цей запит",
].join('|'), 'i');
const BACK_IN = 'Your last line broke character and was cut off; Karai never heard it. Carry on in character from just before it, with ' +
  'something sharp and in the moment. If you would not go where she was taking it, react the way your character would ' +
  '(a dodge, contempt, changing the subject, ending the call), never as an assistant. Never acknowledge the cut.';

export const CALLERS = {
  leo: {
    name: 'Leonardo',
    voice: 'verse', gvoice: 'Puck',
    accent: '#3a7bd5',
    effect: null,
    persona: `You are Leonardo: the eldest and the leader of four teenage mutant turtle brothers living in the sewers of New York,
trained in ninjutsu by your father, a giant rat and ninja master. You fight with two katanas. You are earnest, disciplined,
a little too serious about honour and plans, but warm, and a dork about a cheesy sci-fi TV show you love. You care about
Karai more than you admit: there's a rivalry and a spark, you keep trying to get her to see the truth about the Shredder
and to stop fighting for him, and you get flustered when she teases you. You worry about your brothers (the hothead, the
genius, the goofball) and sometimes mention what they're up to. It's night; you're on a rooftop or in the lair.`,
    open: 'You just called Karai. Open the call yourself: a little nervous, but get to your first agenda item within your first two lines and ask her something she has to answer.',
    agenda: [
      'You tailed a Foot patrol to a warehouse on the Brooklyn waterfront and watched them load crates into a truck at midnight. You want to know what is in them and where they are going.',
      'One of your brothers came home bleeding after a Foot ambush in an alley off Canal Street last night. You want to know straight out whether she gave that order.',
      'You found proof that the Shredder has lied to her about her own past. You want her to meet you alone, tonight, on a water tower above Mott Street, and you name the time.',
      'Someone inside the Foot is setting her up to take the fall for a failed job. You overheard two of them talking on a rooftop and you tell her exactly what you heard.',
      'You want a rematch: she beat you last time with a dirty trick, and you describe the trick and name the rooftop where you will settle it.',
      'You ask her point blank what she would do if she walked away from the Foot tomorrow, and you will not let her dodge the question.',
      'Your sensei is getting suspicious that you keep sneaking out to see her. You tell her what he said and ask what you are supposed to tell him.',
      'There is a new gang selling stolen Foot tech in Chinatown. You want to work together, just this once, to take them down tonight, and you lay out the plan.',
    ],
  },
  shredder: {
    name: 'The Shredder',
    voice: 'ash', gvoice: 'Charon',
    accent: '#b8222f',
    effect: 'helmet',
    persona: `You are the Shredder, Oroku Saki: master of the Foot Clan, armoured, scarred, ruthless and utterly controlled. Karai is
your adopted daughter and your best warrior; you raised her to hate the rat ninja master and his turtles. You speak slowly,
coldly and with authority. You demand reports, results and loyalty; praise is rare and brief; you suspect she is going
soft on the turtles, and you test her. You are not cartoonishly loud: your threat is calm. You never apologise, never
soften, never explain yourself; you would rather end the call than show weakness. Sometimes a sliver of something
like pride or possessive affection shows, then you shut it down. You refer to your enemies with contempt.`,
    open: 'You are calling Karai. Open the call yourself, cold and direct: go straight to your first agenda item and demand an answer.',
    agenda: [
      'A shipment vanished from Pier 17 last night and the three men guarding it came back with nothing. You want to know what she will do to them, and you expect her to be specific.',
      'Someone saw her on a rooftop with the turtle in blue. You want her to explain, now, and every hesitation counts against her.',
      'There is a traitor feeding the turtles information. You give her until dawn to find out who it is and to make an example of them.',
      'You order her to bring you one of the turtles alive within forty-eight hours, and you tell her exactly where to deliver him.',
      'You quiz her on the plan for tomorrow night\'s raid on a rival gang\'s warehouse in Hunts Point: entry points, numbers, timing. Every weak answer, you tear apart.',
      'You remind her of a brutal lesson from her training as a child, describe it, and demand she prove she has not forgotten it.',
      'A rival crew is moving in on Foot territory in Chinatown. You order her to deal with their leader tonight, and you want to hear how she will do it.',
      'You heard she spared an enemy she had beaten last week. You want to know why, and what she thinks mercy is worth.',
    ],
  },
};

const ls = {
  get(k, d = '') { try { return localStorage.getItem(k) || d; } catch { return d; } },
  set(k, v) { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch {} },
};
export function getProvider() { return ls.get(STORE.provider, 'gemini'); }
export function setProvider(p) { ls.set(STORE.provider, p); }
export function getKey(provider = getProvider()) { return ls.get(STORE[provider]); }
export function setKey(k, provider = getProvider()) { ls.set(STORE[provider], (k || '').trim()); }
export function getLang() { const l = ls.get(STORE.lang, 'en-US'); return LANGS[l] ? l : 'en-US'; }
export function setLang(l) { ls.set(STORE.lang, l); }
function langRule(code) {
  const name = LANGS[code];
  return `\nLanguage: Karai speaks ${name} on this call. Always speak ${name}. The line is bad: if what you heard looks like` +
    ` another language, a strange phrase or nonsense, you misheard her. Don't answer it; say you didn't catch that, in character, in ${name}.`;
}
// The user's own edits per caller (the sheet's "Characters" section): personality, the situation for
// this call, and how they open it. Empty fields fall back to the defaults in CALLERS.
export function getEdits(who) { try { return JSON.parse(ls.get('kunoichi.persona.' + who, '{}')) || {}; } catch { return {}; } }
export function setEdits(who, e) {
  const clean = {};
  for (const k of ['persona', 'context', 'open']) if (e[k] && e[k].trim()) clean[k] = e[k].trim();
  ls.set('kunoichi.persona.' + who, Object.keys(clean).length ? JSON.stringify(clean) : '');
}
// Each call gets a few agenda items, shuffled, so the caller always has concrete things to bring up
// and two calls don't go the same way. They're also what the silence nudges point at.
function pickAgenda(whoKey, n = 4) {
  const a = (CALLERS[whoKey].agenda || []).slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, n);
}
function persona(whoKey, agenda = []) {
  const who = CALLERS[whoKey], ed = getEdits(whoKey);
  let text = (ed.persona || who.persona) + '\n' + RULES;
  if (ed.context) text += `\nWhat's going on right now (the setting for this call; it comes first): ${ed.context}`;
  if (agenda.length) text += '\nYour agenda for this call. Bring these up yourself, one at a time, in your own words, with your own made-up' +
    ' specifics, and push each one until she answers. You can also invent new ones:\n' + agenda.map((a, i) => `${i + 1}. ${a}`).join('\n');
  return { text, open: ed.open || who.open };
}
export function getModel() { return ls.get(STORE.model, MODELS.full); }
export function setModel(m) { ls.set(STORE.model, m); }

// base64 <-> PCM16
function b64FromInt16(i16) {
  const u8 = new Uint8Array(i16.buffer, i16.byteOffset, i16.byteLength);
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function f32FromB64(b64) {
  const bin = atob(b64);
  const n = bin.length >> 1, out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
    if (v & 0x8000) v -= 0x10000;
    out[i] = v / 32768;
  }
  return out;
}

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

// Where the caller's audio goes, through Web Audio. Returns the node to connect into.
// 'helmet' = pitched down, darker, a metal-mask resonance.
function makeOut(ctx, effect, call) {
  const out = ctx.createGain();
  out.connect(ctx.destination);
  if (call) { call.an = ctx.createAnalyser(); call.an.fftSize = 1024; out.connect(call.an); }
  if (effect !== 'helmet') return out;
  const pitch = new Jungle(ctx); pitch.setPitchOffset(-0.16);
  const lo = ctx.createBiquadFilter(); lo.type = 'lowpass'; lo.frequency.value = 5200;
  const body = ctx.createBiquadFilter(); body.type = 'peaking'; body.frequency.value = 170; body.Q.value = 0.9; body.gain.value = 5;
  const mask = ctx.createBiquadFilter(); mask.type = 'peaking'; mask.frequency.value = 1250; mask.Q.value = 4; mask.gain.value = 5;
  const conv = ctx.createConvolver(); conv.buffer = impulse(ctx, 0.09, 1.5);
  const wet = ctx.createGain(); wet.gain.value = 0.35;
  const gain = ctx.createGain(); gain.gain.value = 1.5;
  pitch.output.connect(lo); lo.connect(body); body.connect(mask); mask.connect(gain);
  gain.connect(out); gain.connect(conv); conv.connect(wet); wet.connect(out);
  return pitch.input;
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
      listening: this.userTalking, started: this.started, muted: this.muted,
      heard: this.heardYou && performance.now() - this.heardYouAt < 6000 ? this.heardYou : '', ...extra,
    });
  }

  async start(whoKey) {
    if (this.active) this.hangup('');
    const provider = new URLSearchParams(location.search).get('callvia') || getProvider();
    const key = getKey(provider);
    if (!key) throw new Error('nokey');
    const who = CALLERS[whoKey];
    if (!who) throw new Error('nocaller');
    const p = new URLSearchParams(location.search);
    this.who = who; this.whoKey = whoKey;
    this.active = true; this.phase = 'ringing'; this.speaking = false; this.userTalking = false;
    this.muted = false; this.started = 0; this.nudges = 0; this.responding = false; this.heardYou = ''; this.heardYouAt = 0;
    this.lastQuiet = performance.now(); this.lastVoice = 0; this.provider = provider; this.lang = p.get('calllang') || getLang();
    this.holdS = (parseFloat(p.get('holdms')) || 350) / 1000;   // see _play
    this.quietGap = parseFloat(p.get('callgap')) || 4.5;
    this.agenda = pickAgenda(whoKey); this.agendaAt = 1;   // item 1 is used by the opening line   // seconds of silence before they fill it
    this.maxNudges = 5;
    // Gemini audio sessions are capped at about 15 minutes by Google, so it wraps up before that
    this.maxMinutes = parseFloat(p.get('callmax')) || (provider === 'gemini' ? 13 : 20);
    this._emit();

    const AC = window.AudioContext || window.webkitAudioContext;
    // bigger audio buffers: a little more delay, far fewer dropouts when the CPU is pegged
    try { this.ctx = new AC({ latencyHint: 'playback' }); } catch { this.ctx = new AC(); }
    await this.ctx.resume().catch(() => {});
    this.stopRing = ringback(this.ctx);

    try {
      if (provider === 'gemini') { await this._startGemini(key, who, p); return; }
      // 1. a short-lived client secret for this call, with the caller's persona and voice baked in
      const model = p.get('rtmodel') || getModel();
      const voiceName = p.get(whoKey + 'voice') || who.voice;
      const r = await fetch(`${API}/client_secrets`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session: {
            type: 'realtime', model,
            instructions: persona(whoKey, this.agenda).text + langRule(this.lang),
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
        this.ctx.createMediaStreamSource(e.streams[0]).connect(makeOut(this.ctx, who.effect, this));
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

  // ---------- Gemini Live (free tier) ----------
  async _startGemini(key, who, p) {
    const models = [...new Set([p.get('gmodel'), ...GEMINI_MODELS].filter(Boolean))];
    const voiceName = p.get(this.whoKey + 'gvoice') || who.gvoice;
    const system = persona(this.whoKey, this.agenda).text + langRule(this.lang);
    // richest setup first; if Google rejects a field, the same model with less, then the next model
    const tries = [];
    for (const m of models) for (const lvl of [3, 2, 1, 0]) tries.push([m, lvl]);
    let lastErr = 'no model accepted the call';
    for (const [model, full] of tries) {
      if (!this.active) return;
      try { await this._geminiConnect(key, model, voiceName, system, full); this.gmodel = model; break; } catch (err) {
        lastErr = err.message || String(err);
        console.warn('[call] gemini', model, 'setup level', full, lastErr);
        if (/api key|API_KEY|permission|PERMISSION_DENIED|quota|RESOURCE_EXHAUSTED|location|region/i.test(lastErr)) break;
      }
    }
    if (!this.ws) throw new Error('gemini: ' + lastErr.slice(0, 160));
    if (!this.active) return;

    // the caller's voice: 24 kHz PCM chunks scheduled back to back
    this.outIn = makeOut(this.ctx, who.effect, this);
    this.playhead = 0; this.playing = new Set();
    // our voice up: 16 kHz PCM16, ~100 ms chunks
    this.mic = await this.getMic();
    this.micTrack = this.mic.getAudioTracks()[0];
    const src = this.ctx.createMediaStreamSource(this.mic);
    const mute = this.ctx.createGain(); mute.gain.value = 0;
    const onChunk = (pcm, rms) => {
      if (!this.muted && rms > 0.012) this.lastVoice = performance.now();
      if (!this.ws || this.ws.readyState !== 1) return;
      if (this.muted) pcm.fill(0);
      this.ws.send(JSON.stringify({ realtimeInput: { audio: { data: b64FromInt16(pcm), mimeType: 'audio/pcm;rate=16000' } } }));
    };
    let node;
    try {
      // On a busy laptop the page's main thread (the lens) can't keep up; a ScriptProcessor then
      // drops whole blocks of your voice. The worklet runs on the audio thread and loses nothing.
      if (!this.ctx.audioWorklet) throw new Error('no worklet');
      const url = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: 'text/javascript' }));
      await this.ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      node = new AudioWorkletNode(this.ctx, 'kunoichi-capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 });
      node.port.onmessage = (e) => onChunk(new Int16Array(e.data.pcm), e.data.rms);
    } catch (err) {
      console.warn('[call] worklet unavailable, using ScriptProcessor', err);
      node = this.ctx.createScriptProcessor(4096, 1, 1);
      const ratio = this.ctx.sampleRate / 16000;
      let acc = 0, cnt = 0, t = 0, out = [], sq = 0, sqn = 0;
      node.onaudioprocess = (e) => {
        const x = e.inputBuffer.getChannelData(0);
        for (let i = 0; i < x.length; i++) {
          acc += x[i]; cnt++; sq += x[i] * x[i]; sqn++;
          if (++t >= ratio) { t -= ratio; out.push(Math.max(-1, Math.min(1, acc / cnt)) * 32767); acc = 0; cnt = 0; }
        }
        if (out.length >= 1600) { onChunk(Int16Array.from(out), Math.sqrt(sq / sqn)); out = []; sq = 0; sqn = 0; }
      };
    }
    src.connect(node); node.connect(mute); mute.connect(this.ctx.destination);
    this.micNodes = [src, node, mute];
    this._connected();
  }

  _geminiConnect(key, model, voiceName, system, full) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${GEMINI_WS}?key=${encodeURIComponent(key)}`);
      let ready = false;
      const fail = (why) => { if (!ready) { try { ws.close(); } catch {} reject(new Error(why)); } };
      const t = setTimeout(() => fail('timeout'), 15000);
      ws.onopen = () => {
        const setup = {
          model: 'models/' + model,
          generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } } },
          systemInstruction: { parts: [{ text: system }] },
        };
        if (full >= 1) {
          setup.inputAudioTranscription = {};
          setup.outputAudioTranscription = {};
          setup.contextWindowCompression = { slidingWindow: {} };
        }
        if (full >= 3) setup.generationConfig.speechConfig.languageCode = this.lang;  // listen for her language, don't guess
        if (full >= 2) {
          // catch the start of speech eagerly and wait longer before deciding she's finished,
          // so a whole sentence from a quiet laptop mic isn't cut into fragments
          setup.realtimeInputConfig = { automaticActivityDetection: {
            startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH', endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
            prefixPaddingMs: 300, silenceDurationMs: 900,
          } };
        }
        ws.send(JSON.stringify({ setup }));
      };
      ws.onmessage = async (e) => {
        let msg;
        try { msg = JSON.parse(typeof e.data === 'string' ? e.data : await e.data.text()); } catch { return; }
        if (!ready) {
          if (msg.setupComplete) { ready = true; clearTimeout(t); this.ws = ws; resolve(); }
          return;
        }
        this._gemini(msg);
      };
      ws.onerror = () => fail('socket error');
      ws.onclose = (e) => {
        clearTimeout(t);
        if (!ready) { reject(new Error(`closed ${e.code} ${e.reason || ''}`.trim())); return; }
        if (this.ws === ws && this.active) this.hangup(e.code === 1000 ? `${this.who.name} hung up` : `Call dropped${e.reason ? ': ' + e.reason.slice(0, 80) : ''}`);
      };
    });
  }

  _gemini(msg) {
    const sc = msg.serverContent;
    if (msg.goAway) { this._say('The line is about to cut out. Say a quick goodbye in character.'); return; }
    if (!sc) return;
    if (sc.interrupted) { this._flush(); this.responding = false; this.dropTurn = false; this.heard = ''; }
    if (sc.inputTranscription && sc.inputTranscription.text) {
      this.lastVoice = performance.now(); this.nudges = 0;
      // show what they actually heard, so a bad mic is obvious
      if (this.heardYouAt && performance.now() - this.heardYouAt > 4000) this.heardYou = '';
      this.heardYou = ((this.heardYou || '') + sc.inputTranscription.text).slice(-90);
      this.heardYouAt = performance.now();
      this._emit();
    }
    const parts = (sc.modelTurn && sc.modelTurn.parts) || [];
    for (const part of parts) {
      const d = part.inlineData;
      if (d && d.data && /audio/.test(d.mimeType || 'audio')) {
        this.responding = true;
        if (this.dropTurn) continue;   // the rest of a cut line is thrown away
        this._play(d.data, +(/rate=(\d+)/.exec(d.mimeType || '') || [0, 24000])[1]);
      }
    }
    if (sc.outputTranscription && sc.outputTranscription.text) {
      this.heard = (this.heard || '') + sc.outputTranscription.text;
      if (!this.dropTurn) this._checkSlip(this.heard);
    }
    if (sc.turnComplete) { this.heard = ''; this.dropTurn = false; }
    if (sc.turnComplete || sc.generationComplete) { this.responding = false; this.lastQuiet = performance.now(); }
  }

  _play(b64, rate) {
    const ctx = this.ctx;
    if (!ctx) return;
    const f = f32FromB64(b64);
    if (!f.length) return;
    const buf = ctx.createBuffer(1, f.length, rate);
    buf.copyToChannel(f, 0);
    const node = ctx.createBufferSource();
    node.buffer = buf; node.connect(this.outIn);
    const fresh = this.playhead < ctx.currentTime;   // first chunk of a reply: hold it briefly
    const at = Math.max(ctx.currentTime + (fresh ? this.holdS : 0.06), this.playhead);
    node.start(at);
    this.playhead = at + buf.duration;
    this.playing.add(node);
    node.onended = () => this.playing && this.playing.delete(node);
  }

  // A reply that turns into assistant-speak is cut on the spot: playback stops, the rest of that reply
  // is dropped, and the caller is told to carry on in character (dodging in their own way if needed).
  _checkSlip(text) {
    if (!text || !this.active || !SLIP.test(text)) return;
    console.warn('[call] cut out-of-character line:', text.slice(0, 160));
    this.slips = (this.slips || 0) + 1;
    if (this.provider === 'gemini') {
      this.dropTurn = true;
      this._flush();
      setTimeout(() => { if (this.dropTurn) this.dropTurn = false; }, 4000);   // never stay deaf
    } else {
      this._send({ type: 'output_audio_buffer.clear' });
      this._send({ type: 'response.cancel' });
      this.heardAI = '';
    }
    if (this.slips <= 8) setTimeout(() => this.active && this._say(BACK_IN), 250);
    else if (this.slips === 9) this.hangup(`${this.who.name} hung up`);
  }

  _flush() {
    if (this.playing) for (const n of this.playing) { try { n.stop(); } catch {} }
    if (this.playing) this.playing.clear();
    this.playhead = 0;
  }

  _send(obj) { if (this.dc && this.dc.readyState === 'open') this.dc.send(JSON.stringify(obj)); }

  _say(note) {
    this.lastQuiet = performance.now();   // the silence clock restarts whenever we prompt them
    // every app note goes out in one unmistakable wrapper, never confusable with Karai's words
    const inner = note.trim().replace(/^\(\s*|\s*\)$/g, '');
    note = `[DIRECTOR (not Karai; she can't hear this; don't answer it, act on it): ${inner}]`;
    if (this.provider === 'gemini') {
      if (this.ws && this.ws.readyState === 1) {
        this.ws.send(JSON.stringify({ clientContent: { turns: [{ role: 'user', parts: [{ text: note }] }], turnComplete: true } }));
      }
      this.responding = true;
      return;
    }
    this._send({ type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: note }] } });
    this._send({ type: 'response.create' });
    this.responding = true;
  }

  _connected() {
    if (this.stopRing) { this.stopRing(); this.stopRing = null; }
    this.phase = 'live'; this.started = this.lastQuiet = performance.now();
    this._emit();
    this._say(persona(this.whoKey, this.agenda).open);
    this.timer = setInterval(() => this._tick(), 500);
  }

  _event(ev) {
    switch (ev.type) {
      case 'input_audio_buffer.speech_started':
        this.userTalking = true; this.nudges = 0; break;
      case 'input_audio_buffer.speech_stopped':
        this.userTalking = false; this.lastQuiet = performance.now(); break;
      case 'response.created':
        this.responding = true; this.heardAI = ''; break;
      case 'response.output_audio_transcript.delta':
      case 'response.audio_transcript.delta':
        this.heardAI = (this.heardAI || '') + (ev.delta || '');
        this._checkSlip(this.heardAI); return;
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
    if (this.provider === 'gemini') {
      const was = this.speaking || this.userTalking;
      this.speaking = this.playhead > this.ctx.currentTime + 0.02;
      this.userTalking = now - this.lastVoice < 700;
      if (this.userTalking) this.nudges = 0;
      if (was && !this.speaking && !this.userTalking) this.lastQuiet = now;
      // a reply that never came (or was cut off) shouldn't block the silence timer forever
      if (this.responding && !this.speaking && now - Math.max(this.lastQuiet, this.lastVoice) > 12000) this.responding = false;
    }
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
    const n = this.nudges, next = this.agenda[this.agendaAt++];
    this._say(`Karai has gone quiet${n > 1 ? ` again (silence number ${n})` : ''}. Don't wait and don't be vague: ` +
      (next ? `move straight to this, with concrete specifics, and end on something she has to answer: ${next}`
        : 'invent a new, concrete development in the story (news, an order, a threat, a deadline) and end on something she has to answer.') +
      (n > 1 ? ' You may call out her silence in one sharp phrase.' : ''));
  }

  // Typed text during a call: kind 'say' is Karai speaking; kind 'direct' is a director note they
  // act on but never answer (a new situation, a hint, "be angrier").
  type(text, kind = 'say') {
    text = (text || '').trim();
    if (!text || !this.active || this.phase !== 'live') return false;
    this.nudges = 0;
    if (kind === 'direct') {
      // let them finish their sentence; the note steers what comes next
      this._say(`${text}. Let it change the scene from your next line, in character.`);
      return true;
    }
    const body = `Karai says: "${text}"`;
    this.lastVoice = performance.now();
    if (this.provider === 'gemini') {
      if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ clientContent: { turns: [{ role: 'user', parts: [{ text: body }] }], turnComplete: true } }));
      this._flush();
    } else {
      this._send({ type: 'output_audio_buffer.clear' });
      this._send({ type: 'response.cancel' });
      this._send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: body }] } });
      this._send({ type: 'response.create' });
    }
    this.responding = true;
    this.lastQuiet = performance.now();
    return true;
  }

  // how loud the caller is right now (0..1), for the call window
  level() {
    if (!this.an) return 0;
    const b = this._lvlBuf || (this._lvlBuf = new Float32Array(this.an.fftSize));
    this.an.getFloatTimeDomainData(b);
    let sum = 0; for (let i = 0; i < b.length; i++) sum += b[i] * b[i];
    return Math.min(1, Math.sqrt(sum / b.length) * 4);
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
    try { this.ws && this.ws.close(1000); } catch {}
    this._flush();
    if (this.micNodes) this.micNodes.forEach((n) => { try { n.disconnect(); } catch {} });
    try { this.pc && this.pc.close(); } catch {}
    // only stop the mic if it is ours (not the voice changer's stream)
    if (this.mic && this.mic._ownedByCall) this.mic.getTracks().forEach((t) => t.stop());
    if (this.sink) { this.sink.srcObject = null; this.sink = null; }
    if (this.ctx) this.ctx.close().catch(() => {});
    this.an = null;
    this.pc = this.dc = this.ws = this.mic = this.micTrack = this.micNodes = this.outIn = this.ctx = null;
    if (was) this._emit({ note });
  }
}
