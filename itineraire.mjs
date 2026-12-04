#!/usr/bin/env node
// Carte d'itinéraire → PNG 4K (3840×2160).
// Chaque étape : « Ville:jours ». Les villes sont trouvées sur Wikidata ; fond de carte Natural Earth.
//
// Usage :
//   node itineraire.mjs "Paris:3" "Lyon:2" "Annecy:2" "Chamonix-Mont-Blanc:4"
//   node itineraire.mjs --fichier voyage.txt          (une étape par ligne, # = commentaire)
//   Désambiguïser :  "Valence, Espagne:3"   ou   "Q8818:3"  (identifiant Wikidata)
//
//   options : --titre "Été 2027"        titre du panneau (défaut : Itinéraire)
//             --debut 2027-07-01        date de départ → dates de chaque étape
//             --boucle 1                retour à la première ville
//             --texte droite|gauche|haut|bas   position du panneau (défaut : droite)
//             --couleur sable|ocean|foret|lavande|terracotta|ardoise|rose|moutarde   (défaut : sable)
//             --theme clair|sombre|epure|epure-sombre  --width 3840  --out fichier.png  --svg 1

import fs from 'node:fs';
import path from 'node:path';
import {
  DIR, parseArgs, norm, resolvePlace, loadWorld, matchIso, bbox, bboxHit, haversine, polysToPath,
  nf, esc, approxW, fit, makeTheme, SHADOW_FILTER, writePng,
} from './commun.mjs';

const { opt, pos } = parseArgs({ texte: 'droite' });
let entries = pos;
if (opt.fichier) {
  entries = fs.readFileSync(opt.fichier, 'utf8').split(/\r?\n/).map((l) => l.replace(/#.*/, '').trim()).filter(Boolean).concat(pos);
}
if (entries.length < 2) {
  console.error('Usage : node itineraire.mjs "Ville:jours" "Ville:jours" … [--fichier f.txt] [--titre …] [--debut AAAA-MM-JJ] [--boucle 1] [--texte droite|gauche|haut|bas] [--theme clair|sombre|epure|epure-sombre] [--couleur sable|ocean|…] [--out f.png]');
  process.exit(1);
}
const W = Number(opt.width), H = Math.round(W * 9 / 16), S = W / 3840;
let T;
try { T = makeTheme(opt.theme, opt.couleur); } catch (e) { console.error(e.message); process.exit(1); }
const side = { droite: 'droite', right: 'droite', gauche: 'gauche', left: 'gauche', haut: 'haut', top: 'haut', bas: 'bas', bottom: 'bas' }[norm(opt.texte)];
if (!side) { console.error('--texte doit valoir droite, gauche, haut ou bas'); process.exit(1); }

// ---------- étapes ----------
function parseEntry(s) {
  const m = s.match(/^(.*?)\s*:\s*(\d+)\s*$/);
  const place = (m ? m[1] : s).trim(), days = m ? Number(m[2]) : 1;
  if (!days) throw new Error(`« ${s} » : nombre de jours invalide`);
  if (/^Q\d+$/i.test(place)) return { key: place.toUpperCase(), qid: place.toUpperCase(), days };
  const c = place.lastIndexOf(',');
  return c > 0
    ? { key: place, name: place.slice(0, c).trim(), pays: place.slice(c + 1).trim(), days }
    : { key: place, name: place, days };
}

// petit cache local des lieux déjà trouvés (relances rapides quand on ajuste la mise en page)
const CACHE = path.join(DIR, 'cache', 'lieux.json');
const cache = fs.existsSync(CACHE) ? JSON.parse(fs.readFileSync(CACHE, 'utf8')) : {};

async function loadStops() {
  const stops = [];
  for (const e of entries.map(parseEntry)) {
    let p = cache[e.key];
    if (!p) {
      p = await resolvePlace(e);
      cache[e.key] = p;
    }
    console.error(`  ${stops.length + 1}. ${p.name} (${p.country}, ${p.qid}) — ${e.days} j`);
    stops.push({ ...p, days: e.days });
  }
  fs.writeFileSync(CACHE, JSON.stringify(cache, null, 1));
  return stops;
}

// ---------- dates ----------
const MONTH = (d) => d.toLocaleString('fr-FR', { month: 'long', timeZone: 'UTC' });
const DAY = (d) => (d.getUTCDate() === 1 ? '1er' : String(d.getUTCDate()));
const addDays = (d, n) => new Date(d.getTime() + n * 86400000);
function dateRange(a, b, withYear = false) {
  const y = withYear ? ' ' + b.getUTCFullYear() : '';
  if (a.getTime() === b.getTime()) return `${DAY(a)} ${MONTH(a)}${y}`;
  if (a.getUTCMonth() === b.getUTCMonth() && a.getUTCFullYear() === b.getUTCFullYear()) return `${DAY(a)} – ${DAY(b)} ${MONTH(a)}${y}`;
  const ya = withYear && a.getUTCFullYear() !== b.getUTCFullYear() ? ' ' + a.getUTCFullYear() : '';
  return `${DAY(a)} ${MONTH(a)}${ya} – ${DAY(b)} ${MONTH(b)}${y}`;
}
const jours = (n) => `${n} jour${n > 1 ? 's' : ''}`;

// ---------- rendu ----------
function render(stops, world) {
  // Panneau et cadre de la carte
  // ---------- panneau (calculé d'abord : sa taille fixe celle de la carte) ----------
  const n = stops.length;
  const total = stops.reduce((s, x) => s + x.days, 0);
  let km = 0;
  for (let i = 0; i < n - 1 + (opt.boucle ? 1 : 0); i++) km += haversine(stops[i], stops[(i + 1) % n]);
  const multiCountry = new Set(stops.map((s) => s.iso3)).size > 1;
  const start = opt.debut ? new Date(opt.debut + 'T00:00:00Z') : null;
  if (start && isNaN(start)) throw new Error('--debut doit être au format AAAA-MM-JJ');
  const title = opt.titre || 'Itinéraire';
  const summary = `${n} étapes · ${jours(total)} · ${nf(Math.round(km / 10) * 10)} km`;
  const period = start ? `du ${dateRange(start, addDays(start, total - 1), true).replace(' – ', ' au ')}` : null;
  let day = 0;
  const items = stops.map((s) => {
    const when = start ? dateRange(addDays(start, day), addDays(start, day + s.days - 1))
      : s.days === 1 ? `jour ${day + 1}` : `jours ${day + 1} – ${day + s.days}`;
    day += s.days;
    return { name: s.name, sub: [jours(s.days), when, multiCountry ? s.country : null].filter(Boolean).join(' · ') };
  });

  // titre + résumé (+ période) → { svg, h }
  function header(width, withRule) {
    const ts = fit(title, 150 * S, width, 1.08);
    let y = ts * 0.78;
    let s = `<text x="0" y="${y}" font-family="Playfair Display" font-weight="700" font-size="${ts.toFixed(1)}" fill="${T.ink}">${esc(title)}</text>`;
    y += 90 * S;
    s += `<text x="0" y="${y}" font-family="Inter" font-size="${fit(summary, 46 * S, width).toFixed(1)}" fill="${T.muted}">${esc(summary)}</text>`;
    if (period) {
      y += 64 * S;
      s += `<text x="0" y="${y}" font-family="Inter" font-size="${fit(period, 46 * S, width).toFixed(1)}" fill="${T.muted}">${esc(period)}</text>`;
    }
    if (withRule) {
      y += 70 * S;
      s += `<line x1="0" x2="${160 * S}" y1="${y}" y2="${y}" stroke="${T.accent}" stroke-width="${8 * S}"/>`;
    }
    return { svg: s, h: y + 14 * S };
  }
  // une étape : pastille numérotée, nom, détails ; (x, y) = coin haut-gauche d'une ligne de hauteur rowH
  function item(i, x, y, w, rowH) {
    const f = rowH / (150 * S), br = 36 * S * f, cy = y + rowH / 2, tx = x + br * 2 + 30 * S * f;
    return `<circle cx="${x + br}" cy="${cy}" r="${br}" fill="${T.accent}"/>`
      + `<text x="${x + br}" y="${cy + br * 0.36}" text-anchor="middle" font-family="Inter" font-weight="600" font-size="${br.toFixed(1)}" fill="#ffffff">${i + 1}</text>`
      + `<text x="${tx}" y="${cy - 6 * S * f}" font-family="Inter" font-weight="600" font-size="${fit(items[i].name, 52 * S * f, x + w - tx).toFixed(1)}" fill="${T.ink}">${esc(items[i].name)}</text>`
      + `<text x="${tx}" y="${cy + 44 * S * f}" font-family="Inter" font-size="${fit(items[i].sub, 36 * S * f, x + w - tx).toFixed(1)}" fill="${T.muted}">${esc(items[i].sub)}</text>`;
  }

  // ---------- mise en page : cadre de la carte (R*) et panneau (C*) ----------
  let RX, RY, RW, RH, CX, CY, panel;
  if (side === 'droite' || side === 'gauche') {
    // panneau en colonne, centré verticalement
    const CW = 900 * S;
    RW = 2560 * S; RH = H - 180 * S; RY = 90 * S;
    RX = side === 'droite' ? 80 * S : W - 80 * S - RW;
    CX = side === 'droite' ? RX + RW + 140 * S : 160 * S;
    const hd = header(CW, true), y = hd.h + 56 * S;
    const rowH = Math.min(150 * S, (H - 260 * S - y) / n);
    panel = hd.svg;
    for (let i = 0; i < n; i++) {
      panel += item(i, 0, y + i * rowH, CW, rowH);
      const tx = (rowH / (150 * S)) * (72 + 30) * S;
      if (i < n - 1) panel += `<line x1="${tx}" x2="${CW}" y1="${y + (i + 1) * rowH}" y2="${y + (i + 1) * rowH}" stroke="${T.rule}" stroke-width="${2 * S}"/>`;
    }
    CY = Math.max(90 * S, (H - (y + n * rowH)) / 2);
  } else {
    // bandeau : titre à gauche, étapes en grille à droite (lecture ligne par ligne)
    const CW = W - 320 * S, LW = CW * 0.28, GX = LW + 120 * S, GW = CW - GX;
    const rows = Math.ceil(n / (n > 12 ? 5 : 4)), cols = Math.ceil(n / rows);
    const colW = GW / cols, rowH = 130 * S, gridH = rows * rowH;
    const hd = header(LW, false), stripH = Math.max(gridH, hd.h);
    panel = `<g transform="translate(0 ${((stripH - hd.h) / 2).toFixed(1)})">${hd.svg}</g>`;
    panel += `<line x1="${GX - 60 * S}" x2="${GX - 60 * S}" y1="0" y2="${stripH}" stroke="${T.accent}" stroke-width="${6 * S}"/>`;
    const gy = (stripH - gridH) / 2;
    for (let i = 0; i < n; i++) panel += item(i, GX + (i % cols) * colW, gy + Math.floor(i / cols) * rowH, colW - 50 * S, rowH);
    CX = 160 * S; RX = 80 * S; RW = W - 160 * S;
    RH = H - 180 * S - stripH - 130 * S;
    if (side === 'haut') { CY = 110 * S; RY = H - 90 * S - RH; }
    else { RY = 90 * S; CY = H - 110 * S - stripH; }
  }
  const PAD = 60 * S, MX = RX + PAD, MY = RY + PAD, MW = RW - 2 * PAD, MH = RH - 2 * PAD;

  // Vue : boîte des villes + marge, au ratio du cadre
  const lon0 = (Math.min(...stops.map((s) => s.lon)) + Math.max(...stops.map((s) => s.lon))) / 2;
  const lat0 = (Math.min(...stops.map((s) => s.lat)) + Math.max(...stops.map((s) => s.lat))) / 2;
  const k = Math.cos(lat0 * Math.PI / 180);
  const X = (lon) => (lon - lon0) * k;
  const xs = stops.map((s) => X(s.lon)), ys = stops.map((s) => s.lat);
  let [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const span = Math.max(x1 - x0, y1 - y0, 1.2);
  const m = span * 0.2;
  x0 -= m; x1 += m; y0 -= m; y1 += m;
  // Thème épuré : seuls les pays visités sont dessinés (leur partie proche des étapes, sans l'outre-mer),
  // et la vue les englobe entièrement pour qu'aucun ne soit coupé au bord.
  const visited = new Set(stops.map((s) => s.iso3));
  let flatPolys = [];
  if (T.flat) {
    const sb = bbox(stops.map((s) => [s.lon, s.lat]));
    const near = (b) => Math.hypot(Math.max(0, b[0] - sb[2], sb[0] - b[2]), Math.max(0, b[1] - sb[3], sb[1] - b[3])) < 3;
    for (const f of world) {
      if (![...visited].some((iso) => matchIso(f, iso))) continue;
      flatPolys.push(...f.polys.filter((p) => near(bbox(p[0]))));
    }
    const pb = bbox(flatPolys.map((p) => p[0]).flat());
    if (isFinite(pb[0])) {
      const e = 0.03 * Math.max(X(pb[2]) - X(pb[0]), pb[3] - pb[1]);
      x0 = Math.min(x0, X(pb[0]) - e); x1 = Math.max(x1, X(pb[2]) + e);
      y0 = Math.min(y0, pb[1] - e); y1 = Math.max(y1, pb[3] + e);
    }
  }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  let vw = x1 - x0, vh = y1 - y0;
  if (vw / vh > MW / MH) vh = vw * MH / MW; else vw = vh * MW / MH;
  x0 = cx - vw / 2; x1 = cx + vw / 2; y0 = cy - vh / 2; y1 = cy + vh / 2;
  const sc = MW / vw;
  const P = ([lon, lat]) => [MX + (X(lon) - x0) * sc, MY + (y1 - lat) * sc];
  const view = [lon0 + x0 / k, y0, lon0 + x1 / k, y1];
  // marge réduite : les îles lointaines hors champ gonfleraient la zone de l'ombre portée
  const vm = Math.max(view[2] - view[0], view[3] - view[1]) * 0.05;
  const viewPad = [view[0] - vm, view[1] - vm, view[2] + vm, view[3] + vm];

  // Pays : visités en couleur, voisins en fond
  const minPx = 1.2 * S;
  // formes découpées un peu au-delà du cadre (sinon resvg ignore l'ombre des formes trop grandes)
  const clipPx = [RX - 40 * S, RY - 40 * S, RX + RW + 40 * S, RY + RH + 40 * S];
  let others = '', mine = '';
  if (T.flat) mine = polysToPath(flatPolys, P, minPx, clipPx);
  else for (const f of world) {
    if (!bboxHit(f.bb, viewPad)) continue;
    const isMine = [...visited].some((iso) => matchIso(f, iso));
    const d = polysToPath(f.polys.filter((p) => bboxHit(bbox(p[0]), viewPad)), P, minPx, clipPx);
    if (isMine) mine += d; else others += d;
  }

  // Étapes regroupées par ville (une ville peut revenir)
  const pts = stops.map((s) => P([s.lon, s.lat]));
  const groups = [];
  stops.forEach((s, i) => {
    let g = groups.find((g) => g.qid === s.qid);
    if (!g) groups.push(g = { qid: s.qid, name: s.name, x: pts[i][0], y: pts[i][1], idx: [], days: 0 });
    g.idx.push(i + 1); g.days += s.days;
  });
  for (const g of groups) g.r = Math.min(66, 26 + 9 * Math.sqrt(g.days)) * S;

  // Trajets : arcs légers avec une flèche au milieu
  const legs = [];
  for (let i = 0; i < stops.length - 1 + (opt.boucle ? 1 : 0); i++) {
    const a = pts[i], b = pts[(i + 1) % stops.length];
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    if (len < 1) continue;
    const c = [(a[0] + b[0]) / 2 - dy * 0.14, (a[1] + b[1]) / 2 + dx * 0.14];
    legs.push({ a, b, c, len });
  }
  const bez = (l, t) => [
    (1 - t) ** 2 * l.a[0] + 2 * (1 - t) * t * l.c[0] + t * t * l.b[0],
    (1 - t) ** 2 * l.a[1] + 2 * (1 - t) * t * l.c[1] + t * t * l.b[1],
  ];
  const routeSamples = legs.flatMap((l) => Array.from({ length: 24 }, (_, i) => bez(l, i / 23)));
  let route = '', arrows = '';
  for (const l of legs) {
    route += `M${l.a[0].toFixed(1)},${l.a[1].toFixed(1)}Q${l.c[0].toFixed(1)},${l.c[1].toFixed(1)} ${l.b[0].toFixed(1)},${l.b[1].toFixed(1)}`;
    if (l.len > 160 * S) {
      const p = bez(l, 0.5), q = bez(l, 0.52);
      const ang = Math.atan2(q[1] - p[1], q[0] - p[0]) * 180 / Math.PI;
      const a = 20 * S;
      arrows += `<path transform="translate(${p[0].toFixed(1)} ${p[1].toFixed(1)}) rotate(${ang.toFixed(1)})" d="M${a},0L${-a * 0.8},${-a * 0.75}L${-a * 0.35},0L${-a * 0.8},${a * 0.75}Z" fill="${T.accent}"/>`;
    }
  }

  // Étiquettes des villes : position choisie pour éviter chevauchements, marqueurs et trajets
  const NS = 50 * S, SS = 36 * S;
  const placed = [];
  const boxes = groups.map((g) => [g.x - g.r, g.y - g.r, g.x + g.r, g.y + g.r]);
  const ovl = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  let labels = '';
  for (const g of groups) {
    const sub = jours(g.days);
    const w = Math.max(approxW(g.name, NS), approxW(sub, SS)) * 1.08 + 10 * S, h = 100 * S, gap = g.r + 16 * S, d = gap * 0.75;
    const cands = [
      [g.x + gap, g.y - h / 2], [g.x - gap - w, g.y - h / 2],
      [g.x - w / 2, g.y - gap - h], [g.x - w / 2, g.y + gap],
      [g.x + d, g.y - d - h], [g.x + d, g.y + d], [g.x - d - w, g.y - d - h], [g.x - d - w, g.y + d],
    ];
    let best = null;
    cands.forEach(([bx, by], ci) => {
      const b = [bx, by, bx + w, by + h];
      let score = ci * 50 * S * S;
      for (const p of placed) score += ovl(b, p) * 20;
      for (const m of boxes) score += ovl(b, m) * 20;
      for (const [sx, sy] of routeSamples) if (sx > b[0] && sx < b[2] && sy > b[1] && sy < b[3]) score += 400 * S * S;
      const inside = ovl(b, [MX - PAD / 2, MY - PAD / 2, MX + MW + PAD / 2, MY + MH + PAD / 2]);
      score += (w * h - inside) * 40;
      if (!best || score < best.score) best = { score, b };
    });
    placed.push(best.b);
    const [bx, by] = best.b;
    const halo = `stroke="${T.bg2}" stroke-width="${10 * S}" paint-order="stroke" stroke-linejoin="round"`;
    labels += `<text x="${bx.toFixed(1)}" y="${(by + NS * 0.9).toFixed(1)}" font-family="Inter" font-weight="600" font-size="${NS}" fill="${T.ink}" ${halo}>${esc(g.name)}</text>`;
    labels += `<text x="${bx.toFixed(1)}" y="${(by + NS * 0.9 + 48 * S).toFixed(1)}" font-family="Inter" font-size="${SS}" fill="${T.muted}" ${halo}>${esc(sub)}</text>`;
  }

  let markers = '';
  for (const g of groups) {
    const num = g.idx.join(',');
    const fsz = Math.min(g.r * 1.05, (g.r * 1.6) / Math.max(1, approxW(num, 1)));
    markers += `<circle cx="${g.x.toFixed(1)}" cy="${g.y.toFixed(1)}" r="${(g.r + 8 * S).toFixed(1)}" fill="${T.accent}" fill-opacity="0.15"/>`;
    markers += `<circle cx="${g.x.toFixed(1)}" cy="${g.y.toFixed(1)}" r="${g.r.toFixed(1)}" fill="${T.accent}" stroke="${T.bg}" stroke-width="${6 * S}"/>`;
    markers += `<text x="${g.x.toFixed(1)}" y="${(g.y + fsz * 0.36).toFixed(1)}" text-anchor="middle" font-family="Inter" font-weight="600" font-size="${fsz.toFixed(1)}" fill="#ffffff">${esc(num)}</text>`;
  }


  return `<svg xmlns="http://www.w3.org/2000/svg" xml:space="preserve" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    ${SHADOW_FILTER(S)}
    <clipPath id="map"><rect x="${RX}" y="${RY}" width="${RW}" height="${RH}" rx="${36 * S}"/></clipPath>
  </defs>
  <rect width="${W}" height="${H}" fill="${T.bg}"/>
  <g clip-path="url(#map)">
    ${T.flat ? `<path d="${mine}" fill="${T.land}" fill-rule="evenodd"/>` : `<rect x="${RX}" y="${RY}" width="${RW}" height="${RH}" fill="${T.bg2}"/>
    <path d="${others}" fill="${T.other}" stroke="${T.otherStroke}" stroke-width="${2 * S}" stroke-linejoin="round" fill-rule="evenodd"/>
    <path d="${mine}" fill="${T.land}" stroke="${T.landStroke}" stroke-width="${3 * S}" stroke-linejoin="round" fill-rule="evenodd" filter="url(#sh)"/>`}
    <path d="${route}" fill="none" stroke="${T.bg2}" stroke-width="${16 * S}" stroke-linecap="round" stroke-opacity="0.8"/>
    <path d="${route}" fill="none" stroke="${T.accent}" stroke-width="${7 * S}" stroke-linecap="round" stroke-dasharray="${2 * S} ${16 * S}"/>
    ${arrows}
    ${markers}
    ${labels}
  </g>
  <g transform="translate(${CX.toFixed(1)} ${CY.toFixed(1)})">${panel}</g>
</svg>`;
}

// ---------- main ----------
try {
  console.error('Étapes :');
  const stops = await loadStops();
  const svg = render(stops, await loadWorld());
  const out = opt.out || `itineraire-${norm(stops[0].name).replace(/[^a-z0-9]+/g, '-')}-${norm(stops.at(-1).name).replace(/[^a-z0-9]+/g, '-')}.png`;
  console.error(`Image écrite : ${writePng(svg, out, { svgToo: !!opt.svg })} (${W}×${H})`);
} catch (e) {
  console.error('Erreur :', e.message);
  process.exit(1);
}
