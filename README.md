# carte-identite

Two Node.js scripts that render 4K (3840×2160) PNG maps, with all text in French:

- **`carte.mjs`** — a town "identity card": the country silhouette with the town pinned, plus its name, administrative area, coordinates, altitude, demonym (gentilé) and population.
- **`itineraire.mjs`** — a trip map: a list of cities with a number of days each, drawn as a numbered route with a summary panel (stages, days, distance, dates).

Town data comes live from [Wikidata](https://www.wikidata.org); country outlines come from [Natural Earth](https://www.naturalearthdata.com) 1:10m.

## Setup

Requirements: Node.js 18+ (tested with 22), network access to `wikidata.org`.

```bash
npm install
```

The repository also needs two folders, which are already populated:

- `fonts/` — `Inter-Regular.ttf`, `Inter-SemiBold.ttf`, `PlayfairDisplay-Bold.ttf` (from Google Fonts, OFL licence). Rendering uses only these fonts, never system fonts.
- `cache/ne_10m_admin_0_countries.geojson` — Natural Earth countries (~13 MB). Downloaded automatically on first run if missing.

## Identity card — `carte.mjs`

```bash
node carte.mjs "Chamonix-Mont-Blanc"
node carte.mjs "Valence" --pays Espagne             # disambiguate by country
node carte.mjs --qid Q90                            # exact Wikidata ID
node carte.mjs "Ajaccio" --theme epure --couleur ocean --texte bas
```

| Option | Values | Default | Effect |
|---|---|---|---|
| `--pays` | country name (French) or ISO3 code | — | Keep only towns in that country |
| `--qid` | Wikidata ID, e.g. `Q90` | — | Skip the search, use this item |
| `--texte` | `droite`, `gauche`, `haut`, `bas` (or `right`, `left`, `top`, `bottom`) | `droite` | Where the text goes relative to the map |
| `--theme` | `clair`, `sombre`, `epure`, `epure-sombre` | `clair` | Style (see [Themes](#themes-and-colours)) |
| `--couleur` | `sable`, `ocean`, `foret`, `lavande`, `terracotta`, `ardoise`, `rose`, `moutarde` | `sable` | Colour palette |
| `--gentile` | text | Wikidata | Override the demonym |
| `--altitude` | text, e.g. `"1 035 m"` | Wikidata | Override the altitude |
| `--population` | `8611`, `"8611 (2021)"` or free text | Wikidata | Override the population; a number is formatted as `8 611 hab.`, a year in brackets is kept |
| `--width` | pixels | `3840` | Image width (height is always 16:9) |
| `--out` | file path | `carte-<town>.png` | Output file |
| `--svg` | `1` | — | Also write the editable SVG next to the PNG |

What the card shows:

- **Title**: town name, then the two administrative levels above it and the country (e.g. `Haute-Savoie · Auvergne-Rhône-Alpes · France`).
- **Coordonnées**: degrees/minutes/seconds, with `N`/`S` and `E`/`O`.
- **Altitude**: a single value, or `min. … · max. …` when Wikidata only has a range.
- **Gentilé** and **Population** (latest figure, with its year).

Fields Wikidata doesn't have show `—`; fill them with `--gentile`, `--altitude` or `--population`.

The map shows only the part of the country the town is in: a town in mainland France gets France + Corsica, without overseas territories; a town in Réunion gets Réunion.

## Itinerary — `itineraire.mjs`

```bash
node itineraire.mjs "Paris:3" "Lyon:2" "Annecy:2" "Chamonix-Mont-Blanc:4" "Turin:2" "Nice:3" \
     --titre "Été 2027" --debut 2027-07-01
node itineraire.mjs --fichier voyage-exemple.txt --boucle 1 --texte bas
```

Each stop is `Ville:jours`. To disambiguate, write `Ville, Pays:jours` (e.g. `Valence, Espagne:2`) or use a Wikidata ID (`Q8818:2`). Days default to 1 when omitted.

With `--fichier`, the file holds one stop per line; anything after `#` is a comment. See `voyage-exemple.txt`.

| Option | Values | Default | Effect |
|---|---|---|---|
| `--fichier` | file path | — | Read stops from a file |
| `--titre` | text | `Itinéraire` | Panel title |
| `--debut` | `AAAA-MM-JJ` | — | Start date; each stop then shows real dates (`4 – 5 juillet`) instead of day numbers (`jours 4 – 5`) |
| `--boucle` | `1` | — | Add a final leg back to the first city |
| `--texte` | `droite`, `gauche`, `haut`, `bas` | `droite` | Panel position. `haut`/`bas` lay the stops out in a grid next to the title |
| `--theme`, `--couleur`, `--width`, `--out`, `--svg` | | | Same as `carte.mjs` |

What the map shows:

- **Route**: dotted curved legs with arrows in the direction of travel.
- **Markers**: numbered, sized by the number of days. A city visited twice gets one marker with both numbers (`1,5`).
- **Labels**: city name and days, placed to avoid each other, the markers and the route.
- **Countries**: visited countries are shaded, neighbours drawn lighter (except in `epure` themes, see below).
- **Panel**: title, `N étapes · X jours · Y km` (straight-line distance), the overall dates if `--debut` is set, then the numbered list of stops. The country is shown per stop when the trip crosses borders.

Resolved places are cached in `cache/lieux.json`, keyed by the text you typed, so re-runs don't hit Wikidata. Delete that file (or an entry in it) to force a new lookup.

## Themes and colours

Style (`--theme`) and palette (`--couleur`) combine freely.

| Theme | Description |
|---|---|
| `clair` | Light background, map in a rounded box, shadow under the country, outlines, dashed crosshair through the pin (identity card) |
| `sombre` | Same, dark |
| `epure` | White background. No box, no shadow, no outline. Text lines are kept. In the itinerary, only visited countries are drawn and they are shown in full |
| `epure-sombre` | Same, dark |

| Palette | Country | Pin / route |
|---|---|---|
| `sable` | beige (original) | red |
| `ocean` | light blue | orange |
| `foret` | sage green | red |
| `lavande` | lilac | orange |
| `terracotta` | terracotta | blue |
| `ardoise` | blue-grey | bright red |
| `rose` | old rose | teal |
| `moutarde` | soft yellow | navy |

`out/palettes-planche.png` and `out/palettes-planche-sombre.png` show every combination.

## How towns are matched

1. Wikidata full-text search (French) returns up to 20 items.
2. Items without coordinates or a country are dropped. With `--pays`, only that country is kept.
3. Ranking: an item whose French name equals what you typed comes first (so `Porto` doesn't become `Porto-Novo`). Then the best-known item wins (number of Wikipedia language editions), with a bonus for items classified as inhabited places.
4. Other matches are printed in the terminal; use `--pays`, `, Pays` or a Wikidata ID to pick another.

## Limitations

- Wikidata is sometimes slow or returns temporary errors; requests are retried up to 4 times, but a run can take a minute or two.
- Wikidata data can be incomplete (missing demonym or altitude, ranges instead of a single value).
- The map projection is a simple equirectangular one, scaled for latitude. It is fine at country scale but distorts very large countries, and trips that cross the 180° meridian are not handled.
- Text widths are estimated, not measured, so a very long name can sit slightly too close to a neighbouring element.

## Credits

- Data: Wikidata (CC0).
- Country outlines: Natural Earth (public domain).
- Fonts: Inter and Playfair Display (SIL Open Font License).
- Rendering: [resvg-js](https://github.com/yisibl/resvg-js).

Credits are deliberately not drawn on the images.
