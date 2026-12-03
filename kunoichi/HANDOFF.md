# Authentic Kunoichi: session handoff

Read this before touching `kunoichi/`. It records where the project stood on 2026-12-03.

## TL;DR

- **What it is:** a Karai lens (TMNT 2012). It is a copy of Charmcaster Lens (`charmcaster/`, see
  its HANDOFF.md for the shared architecture, URL parameters, the Android performance story and
  the testing harness), with a new head puppet, palette, backgrounds and effects. It is a separate
  app with its own Android package (`com.kunoichi.lens`), its own Electron app id, its own
  service-worker caches and its own release, so both lenses can be installed side by side.
- **Branch:** started on `ccr-637f3e85-9x0gis`, which already contains everything from
  `claude/eloquent-hamilton-d44wqf`.
- **Downloads:** release `kunoichi-latest` (`AuthenticKunoichi.apk`, `AuthenticKunoichi-Setup.exe`),
  built by `.github/workflows/kunoichi-apk.yml` and `kunoichi-exe.yml` on any push touching
  `kunoichi/**`.
- **v4 (this session):** the body reshape (warp) is off by default (`?warp=1` brings it back to
  test); live voice calls with Leonardo and the Shredder (`js/calls.js`: free through Gemini Live, or paid through OpenAI Realtime; see Calls below). The head
  drawing in `karai.js` was not changed in v4: I did not keep refining the drawing toward the show's
  look. Known open issues on the head: on a strongly turned head a dark patch of the far hair sheet
  can still show beside the nose; glaring can read as closed eyes; one raised brow, lowered lids and
  shock are weak.
- **v10 (this session):** touch sync and gloves (`js/hands.js`, see "Hands and Immersion" below), more
  shading on the head (`drawFace`: a three-tone cel face, the jaw's shadow on the neck, hair shadow at the
  temples, eye sockets, under the lower lip), and calls that drive themselves (agenda, below).
- **Target:** the user is using the PC version (Electron EXE) first.
- **Status:** the first build. It was checked headlessly on still photos only (see Testing). It has not
  been tested on the user's phone or PC yet.

## What is different from Charmcaster

| File | Change |
|---|---|
| `js/karai.js` (was `charm.js`) | New puppet `Karai`. Nape layer, cap, bob side panels (`BOB`, x mirrored per side; the side turned away is drawn under the cap), ears with three dark rings and a lobe stud, face with a narrowed jaw (`JAW`), eyes (amber iris, liner with a long wing plus a thick lower liner meeting it, smoky lid shadow), red twin-peak marks on each brow, the beauty mark under her right eye (`EYES[0].mole`), fringe (`BANG_TOP` and `BANG_EDGE`: four big curved locks; the middle one ends between the eyes and the notches above each eye are high so the war paint shows), and two wide side sheets hanging to points at the neck (`Strand`, one sharp tip each). Only her right ear is drawn (tucked out); the left stays under the hair. The chin is pointed (`JAW`; do not squeeze the whole oval across: on a turned head that pushed the far eye off the face), with soft grey shading on the cheeks and nose. Effects: the smoke bomb (`bomb` and `drawSmoke`, set off by puffing the cheeks (`cheekPuff` over 0.45 for 0.15 s) or holding X; never by the brows, because her expressions raise them: solid puffs that swell and shrink, shaded as one cloud) and the blade trails (`trails` and `drawSlash`, a hand moving faster than about 1.1 to 2.2 m/s). The Charmcaster spell, runes and touch shimmer are gone. `drawBack` is empty because the bob is short |
| `js/body.js` | The back view draws a short bob instead of long hair |
| `js/toon.js` | Black hair and pale grey-beige skin. On the night city and dojo backgrounds your real hair is erased to background (no outline), so a bigger hairdo never sticks out around her bob; on comic it stays flat black. `uArmor` recolours clothing: dark becomes the black suit, light becomes silver plate. Mode 1 is now the night city (the old lair), mode 2 is the dojo with shoji screens (the old stained glass); the internal keys `lair` and `glass` are unchanged |
| `js/app.js` | `state.armor` (`?armor`, the A key, a tap on the HUD chip); labels; warp default 0; the call UI (P key, phone button) |
| `js/calls.js` | New: live voice calls (Gemini Live over WebSocket, free; or OpenAI Realtime over WebRTC) |
| `js/voice.js` | Default pitch 0.36 instead of 0.42; exports `Jungle`; `outStream` (the processed voice, which a call sends) |
| `index.html`, `manifest.webmanifest`, `icons/` | Rebranded: night purple, silver and crimson; a crossed-kunai emblem |

## Testing

As for Charmcaster, with the paths changed to `kunoichi/`:

```bash
node kunoichi/desktop/fetch-assets.mjs
mkdir -p kunoichi/tools/testmedia
curl -sfo kunoichi/tools/testmedia/business-person.png https://storage.googleapis.com/mediapipe-assets/business-person.png
IMG=kunoichi/tools/testmedia/business-person.png node kunoichi/tools/still.cjs /tmp/out.png "&mode=lair&armor"
```

On a still image the face tracker sometimes drops a frame, so a screenshot can show the plain toon
pass with no drawn head. Run it again before treating that as a bug. Add `&spell` to see the smoke.

## Boundaries (keep these)

- The user asked for Karai as an adult (18 or older, late in the series). Keep the design adult
  and the body treatment as in Charmcaster minus the silhouette reshape (the user asked for the
  warp to go in v4): the chest outline, nothing more.
- Do not render genitals, nipples or an anus on the user's real body. This is the same boundary
  as Charmcaster, which the user has already been refused on.

## History

- v1 looked too little like her (the user compared it with a frame from the show). v2 reworked the
  fringe into big curved locks, swapped the thin locks for wide side sheets, made the eyes narrow,
  upswept and heavy-lidded with thick liner, turned the war paint into a slanted brush flame,
  narrowed the face and added grey shading.
- v4: warp removed, calls added. The head drawing was left as it was (see TL;DR).

## Expressions (v3)

The user labelled 8 frames from the show: 1 smirk, 2 turned to the side, 3 unhappy, 4 "really?",
5 unimpressed, 6 sad, 7 mildly shocked, 8 really shocked. Tracked landmarks give a 1:1 copy, and
`karai.js` exaggerates on top of that, like the show:
- **Brows** (`browDown*`, `browInnerUp`, `browOuterUp*`): a hard V when frowning, inner ends up for
  sad or worried, the outer end up for "really?".
- **Lids:** they droop from a partial blink (a glare or unimpressed narrows them), and only a real blink
  closes them. A squint pushes the lower lid up.
- **Shock:** `eyeWide`, or `browInnerUp` together with `jawOpen`. The eyes go round, taller, with the
  lid up and the iris 30% smaller.
- **Mouth:** each corner's height relative to the middle of the lips is exaggerated by 0.9. This is
  geometric, so it is always on the correct side: a one-sided smile becomes her smirk.
- **Turned head:** the far side of the face outline is pushed out along the eye axis (so it can't fold);
  the hair sheet on the far side (`sin(yaw)`: positive means her left is away) is drawn behind the face.

Test expressions on a real person's face (the user's, or the test photos in `tools/testmedia`).

## Calls (v4)

`js/calls.js`, opened with the phone button or the P key. The user picks a voice service and
Leonardo or the Shredder, pastes their key once (kept in `localStorage`: `kunoichi.geminiKey`,
`kunoichi.openaiKey`, `kunoichi.callProvider`; never in the repo), and talks. Two providers:

**Gemini Live (default, free on the AI Studio free tier).** A WebSocket to
`wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=…`.
- Setup message: `models/<id>`, `responseModalities: ['AUDIO']`, a prebuilt voice (Leo `Puck`,
  Shredder `Charon`), the persona as `systemInstruction`, plus `inputAudioTranscription` and
  `contextWindowCompression`. If Google rejects a setup, the same model is retried with a bare
  setup, then the next id in `GEMINI_MODELS` (Google renames these often; `?gmodel=` goes first).
- Mic: an AudioWorklet (`CAPTURE_WORKLET`, on the audio thread) box-filters down to 16 kHz PCM16 and sends a chunk every 100 ms as `realtimeInput.audio`. ScriptProcessor is only the fallback: on the user's 2-core laptop it ran on the busy main thread and dropped most of a sentence (Leo heard "a sparrow").
- Setup levels: 2 adds `realtimeInputConfig.automaticActivityDetection` (start HIGH, end LOW, 300 ms prefix, 900 ms silence), 1 adds transcription and compression, 0 is bare. Each model is tried at 2, then 1, then 0.
- The line under the call bar shows the input transcription (what they heard). On the user's laptop (Pentium 4415U,
  2 cores) it showed random German and Spanish: garbled input. A tone test proved the pipeline itself is clean
  (440 and 1000 Hz arrive exact at 16 kHz, no gaps). So during a call the lens drops to 12 fps (`?callfps=`), and the
  call's AudioContext uses `latencyHint: 'playback'`. The sheet also has a language choice (`kunoichi.callLang`:
  sent as `speechConfig.languageCode` at setup level 3, plus a persona rule to treat other-language or nonsense
  transcripts as a bad line) and a "Test mic" button (3 s record and playback).
- Their voice: `serverContent.modelTurn.parts[].inlineData` (24 kHz PCM16) is scheduled back to back
  in Web Audio. `interrupted` stops it straight away. Notes to the model are sent as user turns in
  round brackets (the persona says those are stage notes).
- "Is she talking" uses the mic level plus input transcription. Calls wrap up at 13 minutes,
  because Google caps audio sessions at about 15.

**OpenAI Realtime (paid).** `POST /v1/realtime/client_secrets` with the user's key and the session
gives a short-lived secret. Then WebRTC: the SDP offer goes to `POST /v1/realtime/calls`, events
travel on the `oai-events` data channel, and the caller is nudged with a system item plus `response.create`.

Both providers:
- Character editor in the sheet ("Characters"): personality, the situation for the call and the
  opening line per caller, saved as you type (`kunoichi.persona.<who>`; empty fields fall back to
  `CALLERS`). The situation is added to the instructions; "Reset to default" clears the edits.
- Typing during a call: two fields above the shutter. "Karai" (`call.type(text, 'say')`) is sent as
  `Karai says: "…"`. "Direction" (`'direct'`) goes out like every other app note, in one wrapper:
  `[DIRECTOR (not Karai; she can't hear this; don't answer it, act on it): …]`, and RULES explain both kinds.
  The user reported that the older `/` prefix and round-bracket notes were mistaken for Karai's words.
- Call window (`#callpip`): the caller's picture, chosen per caller in the Characters section and
  shrunk to 480 px in `kunoichi.pic.<who>`, or an animated initial badge. It pulses with the
  caller's voice (`call.level()`, an analyser on the output). I don't draw the characters themselves.
- The tracker keeps a face through the detector's own skipped frames (`faces` uses `faceEvery`).
  Without that, the head vanished in calls on the user's laptop (12 fps and face detection every 3rd frame = 250 ms gaps).
- On connect the caller speaks first. After 6 s of silence (`?callgap=`), measured when nobody is
  talking and no reply is running, the caller is nudged to keep the conversation going, with a
  longer gap each time. After 5 unanswered nudges they hang up.
- The call sends the clean mic (picked in the sheet; `kunoichi.micId`). The voice changer's pitch shift made speech recognition worse, so the Karai voice (`voice.outStream`) only goes out with `?callkarai`.
- The Shredder's audio goes through a "helmet" chain (`makeOut`): pitched down with `Jungle`, a
  low-end boost, a narrow resonance and a short metallic reverb.
- The personas describe the characters in my own words and tell the model to make up its own
  lines, not recite the show.
- Immersion rules (the user asked for no "as an AI" talk): the callers never step out of the story,
  never mention AI, policies or "the user", never add disclaimers or moralise, and keep their real edges
  (swearing, threats, cruelty, violence in the story). Flirting is fine; anything sexual stays implied,
  never explicit.
- Assistant-speak is cut live (v9, the user asked to "completely remove" lines like "as an AI I cannot" /
  "I will not fulfil that request"). The caller's transcript is checked against `SLIP` (English, Russian
  and Ukrainian refusal/AI phrasings, worded so in-character lines like "I will not let you go" pass)
  as it streams: Gemini `outputTranscription` chunks, OpenAI `response.output_audio_transcript.delta`.
  On a match, Gemini playback is flushed and the rest of that reply's audio is dropped (`dropTurn`,
  cleared on `turnComplete`/`interrupted` or after 4 s); OpenAI gets `output_audio_buffer.clear` and
  `response.cancel`. Then a director note tells the caller to carry on in character and, if it won't go
  there, dodge the way the character would. After 9 cuts in one call the caller hangs up. The first chunk
  of each Gemini reply is held 350 ms (`?holdms=`) so the transcript can catch an opening slip before it's
  heard; a word or two can still get through when the transcript lags the audio. The provider's own hard
  blocks can't be removed, only replaced by the character dodging.
  Tested with a fake Gemini that streams a refusal transcript mid-reply: one chunk played, then the
  flush, the other three chunks dropped, and the note sent (`scratchpad/sliptest.cjs` pattern).
- Testing: both were checked headlessly against stand-ins (a fake Gemini socket that sends real
  PCM, and a fake WebRTC peer). Neither was checked against the real services, because the build
  container can't reach Google or OpenAI. A failure shows a toast; the console logs each model it tried.
- URL overrides: `?callvia=gemini|openai`, `?gmodel=`, `?leogvoice=`, `?shreddergvoice=`,
  `?rtmodel=`, `?leovoice=`, `?shreddervoice=`, `?callmax=` (minutes).

## Hands and Immersion (v10)

The user asked how to feel more "in her body". The plan rests on body-ownership research: delay under
roughly 200 ms between moving and seeing (PMC7044746: ownership held at 90–190 ms delay, gone by ~290 ms),
and synchronous seen/felt touch on the face (the enfacement illusion, Tsakiris 2008, Sforza et al. 2010).
- `tracker.js`: a HandLandmarker (2 hands, `hand_landmarker.task`, added to `fetch-assets.mjs` and the
  Electron file list; the APK stages all of `vendor/`). Loaded after the body. Runs only while no pose is
  known or a pose wrist is visible (`handsLikely`), with its own cadence (`handEvery` 1–3 by cost). A light
  One Euro filter (3.0, 40) per hand, keyed by handedness; a missed hand is held until stale. `back` (+1
  back of the hand toward the camera, -1 palm) comes from the world points; the sign was checked on
  `woman_hands.jpg` (both hands show their backs). `?hands=0` turns it off; the stats line shows the delegate.
- `hands.js`: `drawHand` (bracer toward the pose elbow when known, glove silhouette in one ink pass + one
  fill pass, sheen, a plate and studs on the back or a crease on the palm), `faceTouches` (fingertips,
  extended past the landmark, inside a face outline at about the face's depth: hand size / `F.s` in 5–17),
  `drawContacts` (a shadow under each touching fingertip, clipped to the face). Drawn after the heads, so a
  hand in front of the face is in front of her face. Gloves are on by default (`?gloves=0`, key T).
- Delay meter: `measureLag` uses `requestVideoFrameCallback` metadata (`captureTime`, else
  `receiveTime`/`presentationTime`) + one refresh; without it, the frame's own time + one frame.
  `window.__lens.lag`. Shown in Immersion mode and with `?debug`.
- Immersion mode (I): full screen, `body.clean`, the chip, and every 1.5 s it shrinks the canvas
  (`state.capK`, down to ~0.38) while the delay is over 170 ms and grows it back under 110 ms; over 150 ms
  it also sets `tracker.lowLatency` (segmentation every 3rd frame or rarer). Leaving full screen leaves it.
- "Becoming" warm-up (first Immersion entry, or B): seven timed prompts at the bottom; the face-touch steps
  advance early once a touch has been seen for a few seconds.
- Tested headlessly: real hands from `woman_hands.jpg`, and a hand moved onto a face (`touch 3`, gloved
  fingers over her cheek with contact shadows). Not yet tested on the user's laptop; hand tracking adds
  work there, so ask for the delay chip's numbers.

## Calls: agenda (v10)

The user asked for calls that are never vague, use explicit language, bring their own topics and are
always proactive. `RULES` now say: be concrete (names, places, times, numbers), no hedging, you bring
the topics, every turn ends on something she has to answer, invent the story; swearing, threats and
violence said plainly. v11: the user mocked "implied" sex as vague mumbling ("you're doing SOMETHING"). The rule is now no sex talk and no innuendo at all: Leonardo is a teenager in the show and the Shredder raised her as her father, so no sexual content with either; tension is said in plain words, and a sexual turn is shut down in one clear in-character line. Gemini's own policy also bans sexually explicit output. Each caller has an `agenda` of 8 situations
in my own words; `pickAgenda` shuffles 4 into the system prompt per call. The opening goes to item 1,
and each silence nudge (`_tick`, now after 4.5 s by default) points at the next item, then at inventing
a new development.

## Ideas not done yet

- Her tanto or sword as a drawn prop in the hand during a slash.
- A mutant-snake form (from later seasons) as a toggle.
- Tuning against the user's own face: the size of the war paint, the length of the wing, the bob width.
