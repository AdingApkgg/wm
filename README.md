# wmai

A maimai-style rhythm game that runs in a browser tab: the chart scrolls around a ring of eight
buttons, you hit notes with the keyboard or by dragging a finger around the sensors.

Built on the renderer from [maimai-prober-frontend](https://github.com/Lxns-Network/maimai-prober-frontend)
(vendored verbatim in `packages/chart-engine`) with the judgment rules and geometry from
[simai_flutter](https://github.com/Project-Fukakai/simai_flutter)'s `GAMEPLAY.md`.

## Layout

```
apps/web               Vite + React front end: router shell, song select, play, result, import, online catalogue
apps/api               Hono + native Bun: same-origin catalogue cache, search, pages and ID lookup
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
bun run dev:api      # second terminal: metadata API on 127.0.0.1:3102
bun run typecheck    # tsc -b across all projects
bun run test         # all Vitest projects, including real-browser checks
bun run test:unit    # headless logic + generated view checks
bun run test:hud     # native Chromium HUD checks, normal + reduced motion
```

Charts are `.adx` packages (`maidata.txt`, `track.mp3`, `bg.*`). Drop one onto the selection screen,
press <kbd>O</kbd>, or pick a song from the online catalogue (<kbd>Tab</kbd>). No chart ships inside the
site: `/songs/*` is only a path convention, and the browser tests fulfil it from
`apps/web/test/fixtures/songs` through a route.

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
| `/play/<id>` | a song — `adxdl:<catalogId>`, the same **bare** `<catalogId>`, the source-site **chart number** (the id's numeric head, as in `/charts/100022`), `builtin:<dir>` fixture, a library id, or `url:<url>` for a remote package |
| `/play/<id>/calibrate` | offset calibration for that song |
| `/result/<id>` | the result of the run still in memory; on a fresh load it falls back to `/play/<id>` |

The game stays one long-lived instance — `apps/web/src/routes.tsx` only maps the URL onto
`Game.applyRoute()` and back through an injected navigator. In-run phases (ready → playing → paused)
are internal: the URL names the song, not the phase, so refreshing never drops you into a half-judged
run. `?song=<folder>` and `?adx=<url>` are kept as legacy deep links and rewritten to `/play/...`.

A bare catalogue id in `/play/<id>` is resolved like its `adxdl:` form and the address bar is then
replaced with the canonical one, so a copied link is unambiguous. Library ids survive a bare link
(the catalogue alphabet has no `:`), and `builtin:` / `url:` keep their prefix. A miss ends in the
load-error card with `没有这首曲子`.

A number-only id is also accepted as the source site's chart number (`/charts/100022` ↔
`100022-in-chaos`). Exact ids win first; otherwise `GET /api/catalog/<number>` matches the single
entry whose `page_url` ends in that number. A number two entries claim stays a 404 instead of a guess,
and the whole thing costs the same one detail request on a miss.

## Online loading and playfield

Online songs report chart/audio preparation separately. A failed load offers **Retry** and **Back**;
a pending load can be cancelled. Leaving the page invalidates late results instead of pulling the
player back into a ready screen. Catalogue/chart requests and audio preparation have a 15-second
deadline each. Audio still falls back to media streaming when the source does not allow CORS.

### Same-origin catalogue API

The browser requests `/api/catalog?q=...&offset=0&limit=60`, not the upstream multi-megabyte index.
Hono fetches one fixed GitHub metadata URL, validates it and keeps a process-wide last-good snapshot.
Search ranks exact/prefix/contains matches across the entire library before paging; pages include
`total`, `matched`, `nextOffset`, `revision`, update date and attribution. Pagination supplies the
revision and restarts at page zero on a 409 rather than mixing catalogue versions. Deep links outside
the visible pages use `/api/catalog/<id>`; existing `adxdl:<id>` score/library identities do not change.
Audio, artwork and selected chart text retain their existing direct-source paths: the API is not an
arbitrary URL or media proxy. Collection downloads are not redesigned into a new media service.

The API uses a five-minute TTL, one shared refresh, a 30-second refresh cooldown, conditional upstream
ETag/Last-Modified requests, and a maximum 24-hour last-good fallback marked `stale`. Upstream reads
have a 10-second whole-response/parse budget and a 16MiB decoded-body limit. JSON parse cannot be
preempted, but a result finishing over budget is rejected. Optional disk snapshots are validated and
atomically replaced; corrupt/error/oversize responses cannot replace good data. API responses have
ETags and bounded HTTP caching; refresh/error/stale responses are not presented as a fresh update.

The client debounces search for 180ms, cancels superseded requests, checks response ownership and
updates the list without replacing the focused search field. Only a valid default page is persisted
under a new IndexedDB key for explicitly stale offline fallback; searches do not silently reuse an
unrelated page or the old whole-catalogue cache. An already-started IDB transaction is not retractable,
but serialized writes prevent an older completion from finally replacing a newer successful page.

Run `bun run dev:api` beside `bun run dev`; Vite dev/preview proxies `/api` to loopback 3102
(`WMAI_API_ORIGIN` overrides it). `bun run test:api` exercises real Hono Request/Response handling under
Node/Vitest. Production runs a bundled Bun USER service behind Caddy through a Unix socket, without
a new public port or a shared Tunnel change. See `ops/README.md` for the API-first rollout, persistent
cache, socket permissions and paired rollback. `/api/health` is liveness only; verify catalogue data
before publishing its dependent frontend.

**画面设置** on the ready card adjusts background brightness (0–40%), the judgment ring/points, and
extra hit rings. These display-only preferences persist in `localStorage.wmai_scene`; input geometry
and judgment windows do not change. Background images composite below the opaque note canvas and
never taint it. Hit rings fire on actual successful judgments, not scheduled chart times; MISS only
shows its label. Reduced-motion users get a short fade. The engine's preview-timed hit effects are
disabled during gameplay to avoid showing false hits on untouched notes.

Browser integration checks live in `apps/web/test/*.browser.js` as independently reported Vitest
cases driven by Playwright. `bun run test:e2e` automatically owns a dedicated loopback Vite server
(default `127.0.0.1:4173`), isolated browser contexts and cleanup; it does not require the development
server on port 3100 or an MCP session. The checks cover retry, cancelled/stale results, A-tuning
alignment, catalogue ordering/errors, import completion, shortcut isolation, preferences and results.

## Testing with Vitest and Bun

Use Bun for dependency installation, the pinned `bun.lock` and all commands; Vitest 5.1 executes
with the supported Node/V8 runtime (tested on Node 24), not `bun test` or `bun --bun`. Browser tests
use Playwright 1.65 with real headless Chromium. No runtime or production application behavior is
changed by this test-runner setup.

- `bun run test`: all projects, one exit status; a failed browser assertion fails the command.
- `bun run test:unit`: pure Node tests, generated views and native IndexedDB checks in Browser Mode.
- `bun run test:storage`: storage integration/model tests plus their native Chromium counterparts.
- `bun run test:api`: Hono routes, cache/validation/deadline and persistent-snapshot checks.
- `bun run test:property`: bounded fast-check properties for storage, serial packets, timing and scores.
- `bun run test:latency`: input metadata, bounded latency statistics, native views and full-app diagnostics.
- `bun run test:hud`: HUD behavior at 320px in normal/reduced-motion Browser Mode projects.
- `bun run test:e2e`: full app workflows with a managed Vite server and fresh context per case.
- `bun run test:browser`: all view/native-storage/HUD/E2E browser checks.
- `bun run test:watch` / `bun run test:ui`: interactive logic/view testing and Vitest UI.
- `bun run test:coverage`: V8 coverage with HTML and LCOV output under `coverage/`.
- `bun run test:ci`: non-watch full suite with focused tests forbidden and JUnit at
  `test-results/vitest.xml`.
- `bun run test:types`: check TypeScript test sources, test tools and runner configuration.
- `bun run verify`: full tests, test type-check and production build/type-check.

Install reproducibly with `bun install --frozen-lockfile`. Chromium selection is shared by Browser
Mode and E2E: set `CHROMIUM` to an executable path, reuse `/usr/bin/chromium` on Linux, or install
Playwright's browser with `bun run test:install-browser`. Keep the configured `HTTP_PROXY` and
`HTTPS_PROXY` for dependency/browser downloads. No browser download is performed implicitly by
tests. `WMAI_TEST_PORT` overrides the dedicated E2E port; an occupied port fails instead of silently
attaching to another server. The production service on port 3101 is never used by these tests.

Coverage includes maintained gameplay/audio/web/API sources, not the byte-identical vendored engine.
E2E exercises a separate app server and is not included in the V8 coverage command: its pass/fail
results are real, but its app execution is not silently claimed as instrumented line coverage.
Test failure artifacts and reports stay in ignored `test-results/` and `coverage/`, never the public
screenshot or production directories. The UI stays on loopback: open the token-bearing URL printed
by Vitest (use SSH port forwarding from another host). Vitest 5 bootstraps an HTTP-only cookie and
removes the token from the visible URL; a bare unauthenticated UI request correctly returns 403.
Do not disable UI/API authentication or expose that service publicly.

### Storage and property-based regression checks

`fake-indexeddb` is a dev-only IndexedDB implementation, not a replacement for browser storage.
Each simulated case and generated sample owns a fresh factory, real requests/transactions, and
connection cleanup. Tests execute the unchanged public `library`/`meta` API rather than mocking
its results. Native Chromium additionally checks concurrent best-score submissions, rollback after
request success, and committed Blob bytes. Simulated tests do not prove disk durability, real browser
quota behavior or power-loss recovery.

Writes now resolve only when the transaction commits, reject on abort, and close connections on
both asynchronous and synchronous failures. Comparing and replacing a best score uses one readwrite
transaction, so concurrent lower scores cannot overwrite a higher one. Database version 2, store
names, public APIs and the existing schema remain unchanged.

Fast-check properties use independent flag/data models or batch math to check packet fragmentation,
reset/noise handling, statistical merging/conservation, grade monotonicity, and duplicate settlement.
Inputs and sequence lengths are bounded; these checks neither change gameplay rules nor validate the
deferred physical controller sensor mapping. The two libraries are test dependencies only.

Properties normally use 200 generated samples each. `FC_RUNS` accepts 1–10000 and `FC_SEED` accepts a
signed 32-bit seed; failures print the seed, shrink path and minimal counterexample. For example:

```sh
FC_RUNS=1000 FC_SEED=20261112 bun run test:property
```

To replay a reported shrink path, use its actual seed/path and select one file and property (not the
whole suite). `FC_PATH` requires `FC_SEED`; normal runs keep shrinking enabled. The following command
shape uses placeholders that must be replaced with the failure report:

```sh
FC_SEED=<seed> FC_PATH='<path>' bun run vitest run --project unit <file.property.test.ts> -t '<property name>'
```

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

## Software input-latency diagnostics

**延迟诊断** on ready/result screens is opt-in and defaults off after a reload. Its switch applies to
subsequent runs, is held only in memory, and cannot change during play/pause/count-in. Opening it does
not start playback, change A/B, offset, guide/hit preferences, or request a controller connection.
Collection resets at each start/restart and when a new chart loads; pause/count-in does not drain inputs
into this report. The static report is never redrawn on every gameplay frame.

The observer separates handler entry → beginning of enqueue, enqueue → the frame's original clock
sample, frame sample → synchronous consumption, and the consumption call's duration. Sound stages are
consumption → first directly triggered sound call, that call's duration, and event → call return. It
also records the first synchronous judgment callback separately: this callback may follow the sound
call, and hold-tail/timeout callbacks must not be attributed to a previous head input. Other voices
triggered by the same consumption still play normally but are not extra latency samples. Guide and
metronome scheduling are not mixed into these input-driven metrics.

The 512 most recent valid **queue entries**, not physical gestures, form a bounded overwrite
window. Keyboard/pointer/serial and button/area counts describe that window: one physical input may
produce multiple entries. N is per metric; P50/P95 use empirical nearest-rank quantiles, MAX is the
window maximum, and no samples display `—`, not zero. The full-run counters are labelled separately.
Missing/reversed clock observations are not clamped to zero. Raw DOM timestamps are kept separately
from the unchanged grading timestamp fallback; unavailable/incompatible event origins are excluded
from event-based intervals without discarding independently valid queue timings.

A successful sound sample means the existing `SoundBank.play` returned a node while the context was
running—not that a speaker was heard. Muted hits, missing buffers and non-running contexts are shown
separately, not counted as zero-latency output. `baseLatency` and `outputLatency` retain separate browser
reports, with unknown values distinct from reported zero, and are never added to the input timings as
an end-to-ear measurement. See the [MDN baseLatency](https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/baseLatency)
and [outputLatency](https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/outputLatency) definitions.

These are software-path observations with browser-limited clock precision and some profiling overhead.
They exclude unobserved sensor scanning, USB/system input transit and physical headphone/speaker output;
serial timestamps begin at JavaScript receipt. Automated/synthetic fixtures prove the bookkeeping and
regressions, not hardware feel. Judgment windows, grading clocks, input geometry, the audio backend and
vendored engine are unchanged; this phase does not optimize or replace the input/audio pipeline.

### Touch regions and immediate visual feedback

The playfield has a display-only SVG layer for all **33 logical touch regions**: A1–A8, B1–B8,
C, D1–D8 and E1–E8. It draws the existing gameplay polygons and centre disc, including their gaps;
it does not replace the renderer or change hit tests. `触摸分区` and `触摸反馈` in scene settings default
on, independently of judgment success rings and every audio setting. Old scene preferences receive
these defaults without a storage-schema change.

While playing and visible, accepted input updates each region synchronously after the original
input state/queues have changed. Empty touches also highlight. Keyboard A/B coverage, pointer
cross-region motion, multiple simultaneous contacts and serial reference counts follow the existing
logical held state. A short opacity-only release fade makes same-task down/up taps perceptible under
normal rendering; this is not a guarantee that a blocked/background browser paints every short tap.
C1/C2 share the logical C display. Highlight means **input state, not a successful judgment**.

The optional input observer cannot consume grading queues or call JudgeSession. The original
button/area ordering, event-time correction and frame advancement stay unchanged. Pause, countdown,
hidden pages, routes/imports/chart adoption, calibration and end-of-run clear active visual residue;
start/resume/return-to-visible silently restore currently held state without synthesizing input or a new pulse.
Display settings do not automatically enable sounds. Physical controller mapping and lost-event
recovery are not re-audited by this feature.

Reference: fixed MajdataPlay commit
[`33250cf7`, `DummyTouchPanelRenderer.cs`](https://github.com/TeamMajdata/MajdataPlay/blob/33250cf75ba2d3256d48583797b31b45fcf9e987/Assets/Scripts/Global/DummyTouchPanelRenderer.cs).
Its `DisplaySensor` path reads raw sensor state independently of judgment and `PlayDebug` audio.
Its source defaults disable this display; it uses 34 physical regions including separate C slots,
with direct active/idle colour changes. Wmai deliberately defaults the requested view on, displays
33 existing logical regions, adds labels and uses its own cyan/short-fade design. No Unity C#,
shader, prefab, mesh or audio assets were copied, and no Unity runtime/latency comparison was run.

Focused checks: `input-area-feedback.test.ts`, `scene.test.ts`, `touch-panel.browser.js` and
`touch-feedback.browser.js`. Real Chromium covers the display/input boundary; controlled replays
check raw judgment equivalence, not acoustic latency or real-controller geometry.

### Independent immediate button feedback (opt-in prototype)

**即时按键音** in the timing panel is a separate, default-off, session-only input click. A fresh mapped
keyboard down, outer-ring pointer down or enabled serial A-as-button press requests one original soft
12 ms cue immediately after the existing input state/queues have been updated. Empty presses also
click: this is **not a hit prediction or judgment**. Inner Touch, slide movement, releases and held-key
repeats do not request this cue. Derived A/B area entries do not duplicate it; independent sources may
overlap, with no time-threshold suppression or guessed cross-device physical-gesture merging.

The original button/area queues, RAF dispatch, judgment timestamp fallback, scoring, hold integration
and slide rules remain unchanged. The new callback never flushes a queue or calls `JudgeSession`.
Its failures are isolated from input. The click borrows the same AudioContext/master output, reuses a
precomputed original PCM buffer and creates a new native one-shot node per press. It never resumes a
suspended context or queues feedback for later. Pause/count-in, hidden pages, route/import/chart
transitions, context suspension and end-of-run cancel only this bank's active nodes; samples already
handed to the output device cannot be guaranteed retractable.

Guide, original hit SFX and A/B/device offsets are not changed automatically. With both cue and hit
SFX enabled a short double sound is possible; explicitly switch off hit SFX when auditioning only the
new feedback. Master mute still applies. Cue timings and failures have a separate bounded report;
`inputLatency` continues to describe the original judgment SFX. Empty/invalid event timings are not
shown as zero latency. The opening settings snapshot includes cue state, and changing it cannot reuse
a stale calibration baseline. Additional audio work has overhead: matching recorded input/frame
replays does not promise zero runtime perturbation or physical ear latency.

Behavior reference: fixed MajdataPlay commit
[`33250cf7`, `AudioManager.cs:270–275,368–382](https://github.com/TeamMajdata/MajdataPlay/blob/33250cf75ba2d3256d48583797b31b45fcf9e987/Assets/Scripts/IO/AudioManager.cs#L368-L382).
Its `PlayDebug`-conditioned independent input chain plays Answer for buttons and Touch for sensors,
separate from note-judgment audio. We did not verify release scene/prefab defaults, so do not present
this debug path as a confirmed default feature. Wmai intentionally limits the first version to eight
logical buttons, keeps its existing per-source edge semantics, and adds explicit lifecycle guards.
No GPL Unity implementation, audio assets or sound samples were copied; the short click is newly
synthesized, not MajdataPlay's `answer.wav`.

Focused checks are `input-button-feedback.test.ts`, `button-feedback.test.ts`,
`button-cue-audio.browser.js` and `button-feedback.browser.js`. The last two use native Chromium audio,
including start-before-keydown-return, later independent hit SFX, failure/lifecycle cleanup, preserved
hold/slide replays and narrow/landscape UI. They do not prove real-controller or acoustic latency.

### Immediate-dispatch admission experiment

`packages/gameplay/test/immediate-equivalence.test.ts` replays the same input/held and frame timeline
through real `InputManager`/`JudgeSession` instances. The control drains all buttons, then all areas,
then advances once per frame. The candidate drains after each input event but never calls extra
`advance`, changes held integration, or alters judgment windows.

The naive candidate is **not admitted**: a mixed-lane replay changes current/best combo despite equal
counts, achievement and DX. A separately supplied non-affine clock example also crosses the existing
CRITICAL boundary and changes DX; this is a controlled clock fixture, not measured browser drift.
The admission gate compares unrounded raw snapshots; rounded literals are presentation only. Short
hold/touch-hold releases and nonzero frame-sampled body integration, an unsettled slide prefix/early
completion and a long-frame spawn boundary are also checked. This controlled model uses the default-speed approach and the millisecond-based
frame-dt expression; it does not directly run `Game.frame` or prove native audio latency. Green `unsafe` characterizations confirm rejection, not a successful low-latency mode.

There is no production immediate-input flag or changed gameplay path. Accepting different event order
or a different judgment-clock reference requires a separate explicit decision. Run the focused replay:

```sh
bun run vitest run --project unit packages/gameplay/test/immediate-equivalence.test.ts
```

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
- The engine's `/assets/maimai/chart/{sensor.webp,answer.wav}` defaults are served from
  `apps/web/public/assets/maimai/chart/` (upstream MIT assets). `apps/web/test/public-assets.test.ts`
  reads those paths back out of the engine source, so renaming either side fails the test instead of
  404ing in production. The `sensor` judgment line cannot be selected yet, so the picture is fetched
  but not drawn; `answer.wav` is only used by `AudioManager`, which the web app does not instantiate
  (hit sounds come from `packages/audio`).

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
