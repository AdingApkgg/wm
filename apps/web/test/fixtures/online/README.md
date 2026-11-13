# Online chart fixtures

Recorded once from the live ADX catalogue so `apps/web/test/online-chart-anomaly.browser.js` runs
without network access. `entries.json` keeps the upstream URLs and the recorded SHA-256 of every
chart text; the URLs inside it are stable placeholders (`https://fixture.online.invalid/...`) that
the test fulfils from these files.

Do not hand-edit the chart text: the regression is about the real legacy syntax (`{}` slide
modifiers, `[8:1]` delays) and a cleaned-up copy would stop covering it.

| id | upstream chart text | bytes | sha256 |
| --- | --- | --- | --- |
| 100022-in-chaos | https://astrodx-charts-alice.saop.cc/21/100022/maidata.txt | 3564 | 5b037678bb8e767e7cf0a912cb03dfcddb69c3c552ec1e8d597464f4d2cf3817 |
| 10-love-joy | https://astrodx-charts-alice.saop.cc/0/10/maidata.txt | 4957 | a61963978b2dcc31ad220aa2db977f5d6a5c7e5ac7dd8e3c023236b7c700e665 |
| 100121 | https://astrodx-charts-alice.saop.cc/21/100121/maidata.txt | 4918 | 2922fc2dbe7aa47737f2eeeb1ddcdee5e2e13392b415fb99b6b0edd0b71acbd9 |

`100022-in-chaos/bg.webp` is that entry's cover, downscaled to half size (200×200, WebP q72) so the
cover-veil contract can assert a real image without shipping a 300 KB PNG. Audio is not recorded —
the tests route `track.mp3` to the existing `public/songs/demo/track.mp3` fixture.
