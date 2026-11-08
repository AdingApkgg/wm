# maimai-chart-engine (vendored)

Files copied verbatim from **[Lxns-Network/maimai-prober-frontend](https://github.com/Lxns-Network/maimai-prober-frontend)**
(`packages/maimai-chart-engine`, the engine behind <https://maimai.lxns.net/chart>), MIT licensed —
see [LICENSE](./LICENSE), © 2026 Lxns-Network.

| file | upstream path |
|---|---|
| `types.ts` | `src/types/index.ts` |
| `SimaiParser.ts` | `src/core/parser/SimaiParser.ts` |
| `audioClock.ts` | `src/core/audio/audioClock.ts` |
| `slideBars.ts` | `src/utils/slideBars.ts` (auto-generated bar tables) |
| `slideAreaSteps.ts` | `src/utils/slideAreaSteps.ts` |

Upstream commit: `a6a1f76ee9db1891fce4ba9ebb058224ab671330` (2026-08-24).
The package is a private workspace package and is not published to npm, hence the vendoring.

Only edit: import paths `../../types` / `../types` → `./types`.
Keep these files byte-identical to upstream otherwise — adaptation to rdx lives in
[`src/chart.ts`](../../chart.ts), not here. To update, re-copy and re-apply the import fix.

## Timing convention (important)

`parseSimaiChart()` returns note times in `timingMs`, which include a **one-measure lead-in**
(`240000 / chart.bpm` ms) that the previewer draws before the chart body, and it does *not* apply
`&first`. Audio time is therefore:

    audioSec = (note.timingMs - 240000 / chart.bpm) / 1000 + (chart.firstMs ?? 0) / 1000

`src/chart.ts` does this conversion once, so the rest of rdx works in plain audio seconds.

## Slide geometry

`SLIDE_BARS[shape]` holds arrow positions on a **unit disc** (button ring radius = 1, centre 0,
canvas y-down), authored for `startPos = 1`; `detectSlideShape()` maps a simai segment onto a shape
key plus a mirror flag. The transform into canvas coordinates, the arc-length walk for the star head
and the chunky-disappearance lookup live in [`src/slide.ts`](../../slide.ts) — ported from upstream
`renderers/SlideRenderer.ts` (which is Canvas2D-bound; rdx draws with PixiJS).
