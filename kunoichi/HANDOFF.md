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
- **Status:** the first build. It was checked headlessly on still photos only (see Testing). It has not
  been tested on the user's phone or PC yet.

## What is different from Charmcaster

| File | Change |
|---|---|
| `js/karai.js` (was `charm.js`) | New puppet `Karai`. Nape layer, cap, bob side panels (`BOB`, x mirrored per side; the side turned away is drawn under the cap), ears with three dark rings and a lobe stud, face with a narrowed jaw (`JAW`), eyes (amber iris, liner with a long wing plus a thick lower liner meeting it, smoky lid shadow), red twin-peak marks on each brow, the beauty mark under her right eye (`EYES[0].mole`), fringe (`BANG_TOP` and `BANG_EDGE`: four big curved locks; the middle one ends between the eyes and the notches above each eye are high so the war paint shows), and two wide side sheets hanging to points at the neck (`Strand`, one sharp tip each). Only her right ear is drawn (tucked out); the left stays under the hair. The chin is pointed (`JAW`; do not squeeze the whole oval across: on a turned head that pushed the far eye off the face), with soft grey shading on the cheeks and nose. Effects: the smoke bomb (`bomb` and `drawSmoke`, set off by puffing the cheeks (`cheekPuff` over 0.45 for 0.15 s) or holding X; never by the brows, because her expressions raise them: solid puffs that swell and shrink, shaded as one cloud) and the blade trails (`trails` and `drawSlash`, a hand moving faster than about 1.1 to 2.2 m/s). The Charmcaster spell, runes and touch shimmer are gone. `drawBack` is empty because the bob is short |
| `js/body.js` | The back view draws a short bob instead of long hair |
| `js/toon.js` | Black hair and pale grey-beige skin. On the night city and dojo backgrounds your real hair is erased to background (no outline), so a bigger hairdo never sticks out around her bob; on comic it stays flat black. `uArmor` recolours clothing: dark becomes the black suit, light becomes silver plate. Mode 1 is now the night city (the old lair), mode 2 is the dojo with shoji screens (the old stained glass); the internal keys `lair` and `glass` are unchanged |
| `js/app.js` | `state.armor` (`?armor`, the A key, a tap on the HUD chip); labels |
| `js/voice.js` | Default pitch 0.36 instead of 0.42 |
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
  and the body treatment exactly as in Charmcaster: the silhouette reshape and the chest outline,
  nothing more.
- Do not render genitals, nipples or an anus on the user's real body. This is the same boundary
  as Charmcaster, which the user has already been refused on.

## History

- v1 looked too little like her (the user compared it with a frame from the show). v2 reworked the
  fringe into big curved locks, swapped the thin locks for wide side sheets, made the eyes narrow,
  upswept and heavy-lidded with thick liner, turned the war paint into a slanted brush flame,
  narrowed the face and added grey shading. Compare new tweaks against the show's frames, not by eye.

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

**Best test trick:** MediaPipe tracks her CG face from the show. Feed a show frame in as the input
(`IMG=frame.jpg node kunoichi/tools/still.cjs out.png`) and compare the lens with the original.
Her CG face gives weak blendshapes (frame 3 reads as nearly closed eyes, frame 8 doesn't register
shock), so tune blendshape responses on the user's real face, not on show frames. Do not commit the
show frames: they are copyrighted screenshots.

## Ideas not done yet

- Her tanto or sword as a drawn prop in the hand during a slash.
- A mutant-snake form (from later seasons) as a toggle.
- Tuning against the user's own face: the size of the war paint, the length of the wing, the bob width.
