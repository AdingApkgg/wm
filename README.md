# wmai

A maimai-style rhythm game that runs in a browser tab: the chart scrolls around a ring of eight
buttons, you hit notes with the keyboard or by dragging a finger around the sensors.

Built on the renderer from [maimai-prober-frontend](https://github.com/Lxns-Network/maimai-prober-frontend)
(vendored verbatim in `packages/chart-engine`) with the judgment rules and geometry from
[simai_flutter](https://github.com/Project-Fukakai/simai_flutter)'s `GAMEPLAY.md`.

## Layout

```
apps/web               Vite + React front end: router shell, song select, play, result, import, online catalogue
packages/chart-engine  vendored chart parser, renderer and effects (upstream code, import paths only)
packages/gameplay      headless judgment: playables, sensor pads, slide geometry, slide tracing
packages/audio         track clock and sound effects on one AudioContext
```

The rule that keeps this testable: `packages/gameplay` never touches the DOM, the renderer or the
audio engine. `JudgeSession` is driven by timestamps alone, so a whole chart can be judged in a test
without a browser (`packages/gameplay/test/session.test.ts`).

## Development

```sh
bun install
bun run dev          # http://localhost:3000
bun run typecheck    # tsc -b across all projects
bun run test         # gameplay, audio loading and web source/preferences tests
bun run test:hud     # isolated Chromium HUD checks (requires Chromium)
```

Charts are `.adx` packages (`maidata.txt`, `track.mp3`, `bg.*`). Drop one onto the selection screen or
press <kbd>O</kbd>; bundled demo charts live in `apps/web/public/songs`. <kbd>Tab</kbd> opens the
online catalogue.

Controls: <kbd>Q W E</kbd> / <kbd>A D</kbd> / <kbd>Z X C</kbd> for the eight buttons, drag for slides,
<kbd>Esc</kbd> to pause, <kbd>K</kbd> to calibrate the offset. <kbd>-</kbd>/<kbd>=</kbd> shift the
whole timeline, <kbd>[</kbd> <kbd>]</kbd> and <kbd>,</kbd> <kbd>.</kbd> tune judgment A and B.

## Judgment tuning (A / B)

Two per-player alignment values in the arcade's own units (0.1 steps, 0.5 ms each, ±2.0 = ±10 ms),
shown on the ready card, kept in `localStorage`:

- **A** moves the notes *and* the instant they are judged against — the whole field drifts later
  together, so note-to-note spacing stays exact.
- **B** moves only the judged instant, so the notes stay where they are drawn.

Neither is a window size: they align <em>when</em> the game listens, which is how the cabinet's
K/D/A keys work. Both shift by the same amount late, so the total on the ready card is the sum —
move A to fix a systematic lag, then B to correct the rest without moving the picture.

## Routes

Screens are addresses, so refresh, back/forward and shared links work:

| Path | Screen |
| --- | --- |
| `/` | song list |
| `/online` | online catalogue |
| `/play/<id>` | a song (`builtin:demo`, a library id, or `url:<url>` for a remote package) |
| `/play/<id>/calibrate` | offset calibration for that song |
| `/result/<id>` | the result of the run still in memory; on a fresh load it falls back to `/play/<id>` |

The game stays one long-lived instance — `apps/web/src/routes.tsx` only maps the URL onto
`Game.applyRoute()` and back through an injected navigator. In-run phases (ready → playing → paused)
are internal: the URL names the song, not the phase, so refreshing never drops you into a half-judged
run. `?song=<folder>` and `?adx=<url>` are kept as legacy deep links and rewritten to `/play/...`.

## Online loading and playfield

Online songs report chart/audio preparation separately. A failed load offers **Retry** and **Back**;
a pending load can be cancelled. Leaving the page invalidates late results instead of pulling the
player back into a ready screen. Catalogue/chart requests and audio preparation have a 15-second
deadline each. Audio still falls back to media streaming when the source does not allow CORS.

**画面设置** on the ready card adjusts background brightness (0–40%), the judgment ring/points, and
extra hit rings. These display-only preferences persist in `localStorage.wmai_scene`; input geometry
and judgment windows do not change. Background images composite below the opaque note canvas and
never taint it. Hit rings fire on actual successful judgments, not scheduled chart times; MISS only
shows its label. Reduced-motion users get a short fade. The engine's preview-timed hit effects are
disabled during gameplay to avoid showing false hits on untouched notes.

Browser integration checks live in `apps/web/test/game.browser.js` (an async Playwright page
function, run against the dev server on port 3100). They cover retry, cancelled/stale results,
A-tuning alignment, catalogue refresh ordering/errors, import completion, scene shortcut isolation,
and preference persistence.

## Production

The public site uses Caddy behind Cloudflare Tunnel, serving a built snapshot rather than Vite's
dev server. Deployment, cache policy and rollback: [ops/README.md](ops/README.md).

## Notes

- The engine encodes note times as `audioSec = (note.timingMs - 240000 / bpm) / 1000 + firstMs / 1000`;
  `chartTiming()` performs that conversion once, in `packages/gameplay/src/play.ts`.
- Slides are judged by tracing their sensor sequence, not by position: the sequence is sampled off the
  slide's own geometry and cached per layout radius.
- Holds are graded on the ratio of body time actually held.
- Track audio is decoded when the host allows reading it, otherwise it falls back to a streaming media
  element so a host without CORS headers still plays.

## Hand console (手台)

A cabinet console can drive the inner screen over USB serial. Only browsers with Web Serial support it
(Chromium desktop, `https://` or `localhost`); the port picker needs a user gesture, so it is bound to
<kbd>P</kbd> on the ready card rather than to page load. A port granted once is reopened on the next
visit, and the last state is remembered in `localStorage.wmai_serial`.

The wire format is what the console sends unprompted at ~100 Hz: 9-byte frames `(` + 7 body bytes +
`)`, body = 35 five-bit flags, least significant bit first. Bit order is the cabinet sensor order —
`A1`-`A8`, `B1`-`B8`, `C1`, `C2`, `D1`-`D8`, `E1`-`E8`, then one spare flag. A set bit means touched.

- `apps/web/src/serial.ts` opens the port at 115200 8N1, writes the handshake, and diffs consecutive
  frames into sensor edges, so held sensors stay held across frames.
- `packages/gameplay/src/panel.ts` is the protocol itself: the slot table, decoding, and a parser that
  resyncs by delimiter (a `(` only counts once a `)` follows eight bytes later) and counts junk.
- `C1`/`C2` collapse into the single centre pad (`padOf()`), so both centre halves behave as one.
- The console's `A` sensors double as the eight buttons, so a tap on the outer ring presses button *n*.
  B/C/D/E stay pure sensors.
- Frame arrival time is stamped at parse time, so judging keeps the timestamped-press path: a sensor
  edge is judged at its frame's arrival instant, not at the next render tick.
- `apps/web/public/io.html` is a standalone capture page (rate, inter-frame gaps, per-sensor histogram)
  for checking baud rate and jitter before blaming the game.
