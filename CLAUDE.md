# CLAUDE.md

Guidance for working on this repository. See `README.md` for user-facing usage.

## What this is

Two CLI scripts that render 4K (3840×2160, 16:9) PNG maps with French text:

- `carte.mjs` — town identity card (country silhouette + pin + facts).
- `itineraire.mjs` — trip map (route between cities, days per city, summary panel).
- `commun.mjs` — shared code: CLI parsing, Wikidata lookup, Natural Earth loading, geometry, text helpers, themes/palettes, PNG rendering.

Plain Node ESM (`"type": "module"`), one dependency: `@resvg/resvg-js`. No build step, no tests.

## Conventions

- **Everything user-visible is French**: image text, CLI option names (`--texte`, `--couleur`, `--debut`…), option values (`droite`, `epure`…), error messages, code comments. Keep it that way. Option values are matched through `norm()` (lowercase, accents stripped), and English aliases exist for positions (`right`, `top`…).
- French typography: thousands separator is a non-breaking space (`nf()`), decimal comma, `1er` for the first day of a month, `O` (Ouest) for west longitudes, `hab.` for inhabitants.
- Images are built as one SVG string, then rasterised by resvg. All sizes are multiplied by `S = W / 3840`, so `--width` scales everything.
- No credit line on the images: the user adds credits themselves.

## Architecture notes

- **Wikidata lookup** (`resolvePlace` in `commun.mjs`): `wbsearchentities` → SPARQL over the candidate IDs → rank. Ranking is exact French label match first, then sitelink count × (1 if instance of Q486972 "human settlement" else 0.3). Do **not** turn the Q486972 check back into a hard filter: many real cities (Santiago de Compostela, Bilbao, Seville) aren't classified that way and the filter picked tiny namesakes in other countries.
- All Wikidata and Natural Earth access lives in `commun.mjs`: `resolvePlace` (both scripts), `fetchTown` (identity card details: altitude, demonyms, population, P131 chain), `loadWorld` / `countryPolys` / `matchIso`. `carte.mjs` keeps only what is specific to it: `selectParts` (which pieces of the country to draw), `dms`, and its layout/rendering.
- `getJSON` retries up to 4 times on 429/5xx/network errors; Wikidata 502s happen often.
- **Natural Earth**: match countries on `ADM0_A3` / `ISO_A3` / `ISO_A3_EH` first (France has `ISO_A3 = -99`), then `SOV_A3` / `GU_A3`. Wikidata gives ISO3 via P298.
- **Country part selection**: `carte.mjs` keeps the polygon containing the town plus nearby parts (so France = mainland + Corsica, no overseas). The itinerary in flat themes keeps polygons within 3° of the stops' bounding box.
- **Projection**: equirectangular with `cos(latitude)` x-scaling around the view centre. No antimeridian handling in the itinerary.
- **Themes**: `makeTheme(style, couleur)` in `commun.mjs`. Styles are `THEMES` entries; `flat: true` marks the `epure` styles (no map box, no shadow, no country outline, no neighbouring countries in the itinerary). Palettes other than `sable` are derived from a hue/saturation with fixed lightness levels, plus a hand-picked accent (and `accentDark` for dark styles when needed).
- **Text layout**: text widths are estimated by `approxW()` (per-character em widths), not measured. `fit()` shrinks a font size so text fits a width. Itinerary map labels are placed greedily among 8 candidate positions, scored against other labels, markers, route samples and the map edge.
- Layouts: identity card text is a column (`droite`/`gauche`) or a strip with a 2×2 grid (`haut`/`bas`, coordinates and altitude ranges on two lines). Itinerary panel is a column, or a strip with a stop grid of up to 4 columns (5 above 12 stops).

## resvg pitfalls (learned the hard way)

- A shape with a `filter` (the drop shadow) whose bounding box extends far outside the image is **silently not drawn**. That's why country polygons are clipped to the map area in pixel space (`clipRing`, Sutherland–Hodgman) before building paths.
- `filterUnits="userSpaceOnUse"` on that filter made resvg **crash** the Node process ("fatal runtime error: failed to initiate panic"). Don't use it.
- Runs of spaces collapse unless the root `<svg>` has `xml:space="preserve"`.
- Fonts come only from `fonts/` (`loadSystemFonts: false`); there are no system fonts in this environment. Font-family names in SVG must match: `Inter` (400, 600) and `Playfair Display` (700).

## Environment notes

- No `pip`/Python packages and no ImageMagick here: everything is done in Node. To compare several renders, compose them into one SVG with `<image href="…png">` and rasterise with resvg.
- `cache/` holds the Natural Earth GeoJSON and `lieux.json` (itinerary place cache, keyed by the raw stop text). After changing matching logic, delete `lieux.json` so old wrong matches don't stick.
- `out/` holds sample renders.

## Checking changes

There are no automated tests. After a change:

```bash
node --check carte.mjs && node --check commun.mjs && node --check itineraire.mjs
node carte.mjs "Chamonix-Mont-Blanc" --gentile "Chamoniards" --out /tmp/test.png
node itineraire.mjs --fichier voyage-exemple.txt --out /tmp/test-it.png
```

Then open the PNG and look at it. Layout problems (overlaps, cut-off text, empty maps) only show up visually. Useful cases: a long town name (Chamonix-Mont-Blanc, Saint-Jacques-de-Compostelle), an island town (Ajaccio), a multi-island country (Japan: Kyoto, Osaka, Hiroshima, Tokyo), a multi-country trip, every `--texte` position, and `epure` themes. Wikidata calls can take over a minute; use a generous timeout.
