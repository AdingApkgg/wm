# wmai

A maimai-style rhythm game that runs in a browser tab: the chart scrolls around a ring of eight
buttons, you hit notes with the keyboard or by dragging a finger around the sensors.

Built on the renderer from [maimai-prober-frontend](https://github.com/Lxns-Network/maimai-prober-frontend)
(vendored verbatim in `packages/chart-engine`) with the judgment rules and geometry from
[simai_flutter](https://github.com/Project-Fukakai/simai_flutter)'s `GAMEPLAY.md`.

## Layout

```
apps/web               Vite + PixiJS front end: song select, play, result, import, online catalogue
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
bun test packages    # judgment tests
```

Charts are `.adx` packages (`maidata.txt`, `track.mp3`, `bg.*`). Drop one onto the selection screen or
press <kbd>O</kbd>; bundled demo charts live in `apps/web/public/songs`. <kbd>Tab</kbd> opens the
online catalogue.

Controls: <kbd>Q W E</kbd> / <kbd>A D</kbd> / <kbd>Z X C</kbd> for the eight buttons, drag for slides,
<kbd>Esc</kbd> to pause, <kbd>K</kbd> to calibrate the offset.

## Notes

- The engine encodes note times as `audioSec = (note.timingMs - 240000 / bpm) / 1000 + firstMs / 1000`;
  `chartTiming()` performs that conversion once, in `packages/gameplay/src/play.ts`.
- Slides are judged by tracing their sensor sequence, not by position: the sequence is sampled off the
  slide's own geometry and cached per layout radius.
- Holds are graded on the ratio of body time actually held.
- Track audio is decoded when the host allows reading it, otherwise it falls back to a streaming media
  element so a host without CORS headers still plays.
