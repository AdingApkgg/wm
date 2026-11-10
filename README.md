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

Open **音押 / 目押** on the ready card. Both adjustments can be used together:

- **A 音押** aligns to the music: move the drawn chart, its guide clicks and the judged instant
  together. A positive value moves them later relative to the song.
- **B 目押** aligns judgment to the visible arrival: move only the judged instant. Neither the
  picture nor the guide clicks move. A positive value accepts a later press.

The unit is a **60Hz arcade frame**, not the current display's frame: `1.0 = 1/60 s`, one `0.1`
step is about **1.67 ms**, and ±2.0 spans ±33.33 ms per axis. This matches the
[AquaMai unit conversion](https://github.com/MuNET-OSS/AquaMai/blob/23dad87676af0ccdf143a9457f71b4044ed6fc64/AquaMai.Mods/GameSettings/JudgeAdjust.cs).
Neither control changes judgment-window widths. A and B with opposite equal values cancel the
judgment shift relative to music, while still moving the picture and guide clicks.

**正解音** is a chart-driven synthesized guide tick, independent of actual hits; **击打音** follows
player actions. Their switches are independent (guide defaults off, hit sound defaults on). Guide
scheduling uses the output clock, not frame-triggered hits, follows A plus the base device offset,
and ignores B. Pause/exit cancels pending guide nodes; resuming re-arms from the rewind position.
Media-stream fallback retains the browser media clock's precision limits. Calibration's metronome
is separate from both gameplay switches.

The base **device offset** (`-/=`, `K`) stays separate from A/B. Internally:
`visual = music - deviceOffset - A`, `judge = visual - B`.

Preferences use `localStorage.wmai_judgeab_v2`. Earlier versions incorrectly used 0.5 ms per step:
legacy text is preserved in `wmai_judgeab_legacy_backup` before A/B reset to zero, and the UI asks
for recalibration. The old `wmai_judgeab` key is not deleted or overwritten, so rollback still has
its original values. The notice persists until the user explicitly acknowledges recalibration.
If storage is unavailable, controls still work for the current session; no backup success is claimed.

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

Browser integration checks live in `apps/web/test/game.browser.js` and `timing.browser.js`
(async Playwright page functions, run against the dev server on port 3100). They cover retry, cancelled/stale results,
A-tuning alignment, catalogue refresh ordering/errors, import completion, scene shortcut isolation,
and preference persistence.

## Result timing diagnostics

The result screen now includes a key-head timing summary, **判定详情**, and **误差分布** views. The reference is
[MajdataPlay at `33250cf`](https://github.com/TeamMajdata/MajdataPlay/tree/33250cf75ba2d3256d48583797b31b45fcf9e987),
especially `ObjectCounter.ReportResult` and `ResultScreenManager`: keep signed errors, retain hold
head timing, and keep Touch/Slide out of the primary button-calibration average. This is an
independent implementation, not a copy of its Unity code or assets.

- Summary N, FAST/LATE, AVG and population standard deviation σ all use the same union of TAP,
  HOLD heads and STAR heads. Touch, Touch-Hold heads and Slide completion errors appear separately.
- These are **sampled early/late counts including CP**, comparable to an all-judgments display,
  not the current grade-label FAST/LATE count. Zero-error observations count in N but neither F/L.
- MISS, unmatched presses and synthetic timeout deltas are excluded. Heads are sampled once on
  input, before hold-body grading; slide diagnostics keep the signed error while early-free grading
  still uses the original clamped value. No judgment windows, score weights or BREAK bonus rules
  change. Slide errors use wmai's existing tail target, not Majplay's last-zone judgment target.
- No observations means AVG is unavailable (—); fewer than two means σ is unavailable. Per-kind σ,
  these empty states and a frozen opening-settings snapshot are wmai additions, not claims about
  upstream features. The report marks partial play, mid-run setting changes and pause/rewind.
- Results are sealed before navigation or asynchronous score saving. Restart creates a new session;
  later setting edits and previous-run save callbacks cannot rewrite the result. Reports remain in
  memory only; IndexedDB song/best-score schemas are unchanged.

There is currently no autoplay channel. Future automatic/assisted events must be distinguished from
manual input before they can participate in calibration. The existing pause rewind can revisit hold
body time; this work observes and marks that behavior rather than changing hold scoring.

**误差分布** uses the same key-head population as the summary. It follows MajdataPlay's ±150 ms,
72-bin resolution (about 4.17 ms/bin), but is independently accumulated and rendered as a responsive
SVG. Internal bins are left-closed/right-open, with +150 ms included in the final bin: boundary
samples are counted once. Underflow/overflow are reported separately, never clipped into edge bins.
AVG uses the actual unrounded mean, not bin centers; an out-of-range mean is labelled but not drawn
at a false edge position. Colors indicate the signed side of each bin, not judgment grades or F/L
counts: zero belongs to the first nonnegative bin, but counts as neither FAST nor LATE.

The collector keeps six fixed-size histograms, not an unbounded list of inputs. The result seals the
selected histogram and its bins along with the summary. Empty plots have no fabricated zero-error
bar or AVG line; one observation is explicitly insufficient to judge stability. This view is separate
from the six-kind table so neither is squeezed above the other on phones.

`apps/web/test/result.browser.js` covers report isolation, replay, empty/partial results and delayed
saves; `histogram.browser.js` checks frozen key-only data, empty/replayed distributions, navigation,
and narrow/landscape layout.

## Guided timing trials

**校准向导** on a song's ready screen separates two declared reference protocols. Select the purpose
before starting a new trial: **音押试跑** follows the music and evaluates A with B/device offset held
fixed; **目押试跑** follows the visual judgment target and evaluates B with A/device offset held fixed.
First fix the equipment/output chain and check the existing metronome-based device offset. That
measurement includes the player's response, not a hardware-latency ground truth. Guide sounds must
be manually disabled and the chart must contain at least 30 key heads before trial controls appear.
Opening the guide never changes settings. Ordinary play/restart does not inherit a trial label.

The run seals its declared purpose and original note totals at start. The result's guide is read-only:
ordinary or legacy runs cannot be relabelled after finishing. Wmai's own conservative screening—not
an arcade/MajdataPlay standard—requires at least 30 valid key-head observations, at least 90% key-head
coverage, population σ ≤30 ms, |AVG| ≤30 ms, complete uninterrupted play, fixed settings and guide
sounds off. Missing continuity/coverage metadata is not proof that the run was suitable. Comparing
the current settings to the opening snapshot also prevents reusing a candidate with a changed baseline.

A mean within ±1/600 s keeps the selected axis unchanged. Otherwise a passing trial offers just one
manual ±0.1 display-frame step (±1.667 ms): positive AVG increases the declared axis, negative AVG
decreases it. It never applies the full mean, touches the other axis or device offset, or clamps a
candidate past ±2.0 into a false recommendation. No application control is provided. Change only
one value manually, then explicitly start another trial under the same conditions. Ordinary `R`
restart returns to unlabelled gameplay; **音押复测/目押复测** explicitly starts a new labelled trial.

These are coaching heuristics, not a latency diagnosis or proof of accuracy. The app cannot verify
whether the player actually followed the declared reference or changed physical input equipment.
Rejected/low-coverage/unstable runs give reasons, not numeric adjustment targets. Reports remain
in memory; there is no score-storage or preference migration. `calibration.browser.js` covers the
no-write boundary, trial provenance, coverage, pause rejection, live-baseline changes, original note
counts, serial-status-only redraw behavior, and narrow/landscape controls. No real controller port
or deferred hardware sensor-order verification is exercised by these checks.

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
