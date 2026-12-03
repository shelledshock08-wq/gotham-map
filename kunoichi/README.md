# Authentic Kunoichi

A live camera lens that turns you into Karai (Teenage Mutant Ninja Turtles, 2012), the adult
version. Unofficial fan project. It is built on the same pipeline as Charmcaster Lens
(`../charmcaster`): your own body and clothes are cel-shaded and outlined (no body reshape: `?warp=1`
brings Charmcaster's back), and your head is replaced by a vector cartoon head driven by face tracking.

Ships as a web app, a Windows installer (Electron) and an Android APK (WebView), all offline.

## Downloads

CI uploads every build to the release `kunoichi-latest`:

- APK: https://github.com/shelledshock08-wq/gotham-map/releases/download/kunoichi-latest/AuthenticKunoichi.apk
- EXE: https://github.com/shelledshock08-wq/gotham-map/releases/download/kunoichi-latest/AuthenticKunoichi-Setup.exe

## What she does

- **Head:** a sleek black bob with a fringe of big curved locks and wide side sheets that swing.
  Narrow, heavy-lidded amber eyes with thick winged liner, red war paint over the brows, a beauty mark under her
  right eye, dark red lips, and dark rings on both ears. Blinks, smirks, glares and talking are
  all yours.
- **Body:** your own clothes, cartooned in their own colours. Press **A** (or tap the "Karai" chip)
  to turn them into her black bodysuit and silver armour instead.
- **Smoke bomb:** puff your cheeks out for a moment, or hold the **X** key.
- **Blade trails:** swing a hand fast and a silver slash follows it.
- **Voice:** **V** (use headphones). It is lower and cooler than Charmcaster's (`?vp=0.36`).
- **Calls:** the phone button or **P**. Leonardo or the Shredder calls you, live, two-way voice:
  you talk, they answer, and if you go quiet they keep the conversation going. **Free** by default:
  Google's Gemini Live with a free key from https://aistudio.google.com/apikey (free-tier limits,
  about 13 minutes per call). Or paid: OpenAI Realtime with your OpenAI key. Keys stay on the
  device. Wear headphones.
  They hear your clean mic (the voice changer's pitch shift confuses them); `?callkarai` sends the Karai voice instead.
- **Backgrounds:** comic, night city, dojo, or off (← / → or swipe).

Keys: Space photo · R record · ← → background · X smoke bomb · A armour · V voice · P call · H hide UI ·
M mirror · C camera · F fullscreen · G drawn body (beta).

URL parameters are the same as Charmcaster's (see `../charmcaster/HANDOFF.md`), plus `armor`
(start with the armour recolour) and `mode=lair|glass` (night city or dojo).

## Run it locally

```bash
node kunoichi/desktop/fetch-assets.mjs           # MediaPipe runtime + models -> kunoichi/vendor/
npx http-server -p 8080 .                        # then open http://localhost:8080/kunoichi/?local
```
