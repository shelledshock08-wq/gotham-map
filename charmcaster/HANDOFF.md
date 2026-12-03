# Charmcaster Lens: session handoff

Read this before touching anything. It records where the project stood on 2026-12-03, so a new
session can continue without the old conversation.

## TL;DR

- **What it is:** a real-time camera filter, shipped as a web app, a Windows `.exe` (Electron) and
  an Android `.apk` (WebView). It cartoonizes the user's own body and clothes in their own colors
  (cel shading plus ink outlines), reshapes the silhouette to look more feminine, and replaces their
  head with a vector cartoon head puppet driven by face tracking. It also has spells, a "touch"
  shimmer effect, and a voice changer.
- **Branch:** all of the work is on **`claude/eloquent-hamilton-d44wqf`**. The repo's default branch
  (`claude/2d-sonic-game-6zhxie`) does **not** have it. This branch contains everything on the
  default branch plus about 33 commits, so start your working branch from
  `origin/claude/eloquent-hamilton-d44wqf`.
- **Downloads:** CI uploads both builds to the release `charmcaster-latest` with `--clobber`, so
  these links always point to the newest build:
  - APK: https://github.com/shelledshock08-wq/gotham-map/releases/download/charmcaster-latest/CharmcasterLens.apk
  - EXE: https://github.com/shelledshock08-wq/gotham-map/releases/download/charmcaster-latest/CharmcasterLens-Setup.exe
- **Top open issue:** Android performance. See the next section. The last APK, from commit
  `b78277d`, still needs the user's test report.

## Open issue: Android performance (top priority)

The user tests on a real Android phone and reports back with the on-screen debug stats line.
Here is what has happened so far:

1. The first offline APK froze after about 5 seconds.
2. I cut the work done each frame: face detection now adapts how often it runs, the camera captures
   at 960x540, the canvas is capped at 820px, and only one face is tracked. After that it froze after
   about **1** second. Doing less work made it freeze sooner, so the cause is not an overloaded
   thread. It is a crash close to the first inference.
3. I added a crash overlay and forced the CPU path (`?cpu`). It **stopped freezing**, but it only
   runs at about 11 fps and the tracking is unstable. The user's stats line was:
   `820x461 11 fps | track 1019.7 ms | draw 4.1 ms | face CPU pose CPU seg CPU x2`.
   Conclusion: the **GPU delegate crashes the WebView renderer process** on this phone. That kills
   the process, so JavaScript can't catch it.
4. **Current build (`b78277d`):** on mobile, face and pose run on the GPU, while the selfie segmenter
   is pinned to the CPU. The segmenter is the known Android crasher (selfie_multiclass on the GPU
   delegate). On mobile the segmenter only runs every 4 to 6 frames. `MainActivity.onRenderProcessGone`
   rebuilds the WebView with `SAFE_URL` (`?local&cpu&debug`), so if the renderer crashes, the app
   recovers into CPU mode by itself instead of freezing.

**Waiting on:** whether the head and mouth feel smooth now, and what the stats line says.

What to do next, depending on what the user reports:
- **Stats show `face GPU pose GPU seg CPU` and it feels smooth:** it worked. Remove `&debug` from
  `URL` in `android/app/src/main/java/com/charmcaster/lens/MainActivity.java` and tune from there.
- **It drops back to `face CPU …`** (the renderer crashed and the app reloaded `SAFE_URL`): the GPU
  crashes on face and pose too. Options are to try the GPU for face only, with pose on the CPU
  (extend the per-model CPU pin in `tracker.js` `createTask`), to move inference into a Web Worker
  so CPU inference stops blocking the UI thread, or to turn segmentation off on mobile.
- **It still freezes hard:** `onRenderProcessGone` only exists on API 26+. Getting `adb logcat`
  output from the user would settle it.
- Be honest about the limits. The container can't run Android, so a fix only counts as working on
  the phone once the user confirms it.

## Architecture (`charmcaster/`)

| Path | Role |
|---|---|
| `index.html` | App shell and UI elements |
| `js/app.js` | Boot, camera via `getUserMedia` (smaller on mobile), frame loop (`requestVideoFrameCallback` or rAF), UI, hotkeys, crash overlay, `?debug` stats line, voice wiring |
| `js/tracker.js` | MediaPipe Tasks Vision 1.0.1: FaceLandmarker (478 landmarks, 52 blendshapes), PoseLandmarker (lite on mobile, full on desktop), ImageSegmenter `selfie_multiclass_256x256`. Adaptive cadence for face, pose and segmentation; GPU-to-CPU fallback; per-model CPU pin for the segmenter on mobile; `headInFrame` gate so the cartoon head only shows while the real head is in frame. Blendshapes are read with `tracker.blend(face, name)`, which the puppet sees as `F.bs(name)` |
| `js/toon.js` | WebGL2 toon shader: cel tones, ink outlines (mask iso-contours plus Sobel), palette recolor, backgrounds (comic, lair, glass, off), edge-aware mask refine, white balance, feminine body warp `warpBody` (waist in, hips and rear out, shoulders in; `?warp`, default 1.3) |
| `js/charm.js` | Canvas2D vector head puppet driven by the face landmarks: hair spring physics, mouth, tongue (from the `tongueOut` blendshape; the threshold of 0.12 is in `drawMouth`), spell effects that follow the wrists, and a touch shimmer when a wrist comes near the face or torso |
| `js/body.js` | Turns pose into a body frame (smoothing, hysteresis); chest outline (`drawChest`); back view; drawn-figure beta (key G) |
| `js/voice.js` | Web Audio voice feminizer: delay-line pitch shifter, EQ, compressor, reverb, makeup gain, limiter. Needs headphones |
| `js/capture.js`, `js/geom.js`, `js/canonical.js` | Photo and video capture; geometry helpers |
| `sw.js` | Service worker. **Bump `SHELL_CACHE` (`charm-shell-vNN`, now v25) whenever shell files change.** It is off under `?local` |
| `desktop/` | Electron app (`main.js`). `fetch-assets.mjs` downloads the MediaPipe runtime and models into `charmcaster/vendor/`, which is gitignored and about 57 MB |
| `android/` | WebView wrapper. Serves assets through `WebViewAssetLoader` at `https://appassets.androidplatform.net/assets/charmcaster/`. Uses AGP 8.5.2, compileSdk 34, minSdk 24. CI stages the web assets, including `vendor/`; they are not committed |
| `tools/still.cjs` | Headless render harness (see Testing) |
| `README.md` | User-facing docs. **Partly out of date:** it still says the bare torso is drawn with ab lines, but the body now uses the feminine warp plus a chest outline |

## URL parameters

| Param | Effect |
|---|---|
| `local` | Load MediaPipe from `./vendor` (offline) instead of the CDN; turns off the service worker |
| `cpu` | Force the CPU delegate for every model |
| `gpuseg` | Let the segmenter use the GPU on mobile (by default it is pinned to the CPU) |
| `debug` | Show the on-screen perf line: canvas size, fps, track and draw ms, delegate per model, segmenter cadence |
| `src=URL` | Use an image or video as input instead of the camera (for testing) |
| `mirror=0` | Turn mirroring off |
| `warp=N` | Strength of the body reshape (0 turns it off; default 1.3) |
| `spell`, `back`, `figure` | Preview the spell effect, the back view, or the drawn-figure beta |
| `voice` | Start the voice changer on the first tap (for phones) |
| `vp=N`, `vgain=N` | Voice pitch (default 0.42) and loudness (default 2.4) |
| `desktop` | Running inside Electron (implies `local`) |
| `safe` | Shows the notice for Electron's safe graphics mode |
| `autostart` | Start without pressing the start button |
| `nosw` | Don't register the service worker |

Desktop hotkeys: Space or Enter takes a photo, R records, ← and → change the background, H hides
the UI, M mirrors, C switches camera, F goes fullscreen, X toggles the spell, V toggles the voice,
G toggles the drawn body (beta). In Electron, F9 is safe graphics mode and F12 opens devtools. The
spell also fires when the user raises their eyebrows.

## Testing (headless)

```bash
node charmcaster/desktop/fetch-assets.mjs            # MediaPipe runtime + models -> charmcaster/vendor/
mkdir -p charmcaster/tools/testmedia
for f in pose.jpg business-person.png woman_hands.jpg; do
  curl -sfo charmcaster/tools/testmedia/$f https://storage.googleapis.com/mediapipe-assets/$f
done
IMG=charmcaster/tools/testmedia/business-person.png node charmcaster/tools/still.cjs /tmp/out.png
```

The last command prints something like `body {"front":0.99,"hips":true,"poseFace":1} errors none` and
saves a screenshot. It loads the lens with `?local&cpu&debug&mirror=0&src=…` from a local server,
using the Playwright Chromium that comes pre-installed (don't install Playwright). The harness runs
with a desktop user agent, so the mobile-only code paths are **not** exercised; checking mobile
performance needs the user's phone. A single frame can show `poseFace:null` by timing alone; run it
again before treating that as a regression.

## CI, release and hosting

- `.github/workflows/charmcaster-apk.yml` (Ubuntu): JDK 17, `android-actions/setup-android@v3` with
  explicit `packages:` (the old `tools` package no longer exists), Gradle 8.7, Node 20. It runs
  `fetch-assets.mjs`, stages `index.html js sw.js manifest.webmanifest icons vendor` into the app
  assets, builds with `assembleDebug`, and uploads `CharmcasterLens.apk` (debug-signed, about 40 MB).
- `.github/workflows/charmcaster-exe.yml` (Windows): Node 22, `npm ci`, `fetch-assets`, then
  electron-builder with NSIS produces `CharmcasterLens-Setup.exe` (about 134 MB).
- Both run on any push that touches `charmcaster/**`, on **any** branch, and upload to
  `charmcaster-latest`.
- GitHub from the container: use `gh api` REST only. GraphQL is refused, so `gh pr` and
  `gh release list` fail. Check CI with `gh api repos/shelledshock08-wq/gotham-map/commits/<sha>/check-runs`
  or `.../actions/runs`. The proxy blocked editing release notes, so the release title still says
  Windows; that's only cosmetic.
- **GitHub Pages** (the phone web URL `https://shelledshock08-wq.github.io/gotham-map/charmcaster/`)
  is **not enabled yet**. The Pages API is blocked from the container, so the user has to turn it on
  once: Settings → Pages → Deploy from a branch → *(the branch with the latest charmcaster)* →
  `/ (root)`. `.nojekyll` is already at the repo root.

## Feature status

**Done:** a stable filter that cartoons the user's own clothes instead of painting on a costume; the
feminine reshape (waist, hips, rear, narrower shoulders); outlines on the body, limbs and fingers; a
chest outline; the collar removed; the cartoon head strictly tied to the real head; spells (X or
raised brows) whose magic follows the hands; a touch shimmer when a hand touches the face, hair or
body; the voice changer (the user said "voice is good"); the tongue (via the `tongueOut` blendshape,
which is a weak signal, so tune it from the user's feedback); the Windows exe; and the offline
Android APK with the models bundled.

**Open:** smooth playback on Android (see above); removing the debug line once it is smooth;
optionally, a cartoon-hand overlay so the user's hand really appears on the face; refreshing the
README.

**Dropped at the user's request:** using the drawn, pose-rigged figure as the default. The user said
"forget the drawn model, work on the filter", so it stays a hidden beta on key G. Hand-landmark
tracking was prototyped and then discarded.

## Boundaries (keep these)

- Do not render genitals or an anus on the user's real body (sexual imagery of a real person). The
  user asked for this and was refused more than once. Earlier, "bird" meant the middle finger, not
  genitals.

## Working with this user

- Tests on a real Android phone and a Windows PC. Replies are short, often with screenshots,
  frequently of the debug stats line. When diagnosing a mobile problem, ask for that line.
- Wants the experience to be as immersive as possible, and has given standing permission to
  propose additions that clearly make it more immersive.
- Their standing preferences arrive with each session; follow them.
- The container can't run Android or play audio. Don't present a phone or voice fix as verified
  until the user confirms it.
