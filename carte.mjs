#!/usr/bin/env node
// Carte d'identité d'une ville → PNG 4K (3840×2160).
// Données : Wikidata (coordonnées, altitude, gentilé, population, subdivisions)
// Fond de carte : Natural Earth 1:10m (domaine public).
//
// Usage :
//   node carte.mjs "Chamonix-Mont-Blanc"
//   node carte.mjs "Valence" --pays Espagne
//   node carte.mjs --qid Q90            (identifiant Wikidata explicite)
//   options : --out fichier.png  --width 3840  --theme clair|sombre|epure|epure-sombre
//             --couleur sable|ocean|foret|lavande|terracotta|ardoise|rose|moutarde   (défaut : sable)
//             --texte droite|gauche|haut|bas   (position du texte, défaut : droite)
//             --gentile "Chamoniards"  --altitude "1 035 m"   (si Wikidata est incomplet)
//             --population 8705  ou  --population "8705 (2021)"  ou texte libre
//             --svg 1  (écrit aussi le SVG, éditable)

import {
  parseArgs, norm, resolvePlace, fetchTown, countryPolys, bbox,
  nf, esc, cap, approxW, fit, makeTheme, writePng,
} from './commun.mjs';

// ---------- arguments ----------
const { opt, pos } = parseArgs();
opt.name = pos.join(' ');
if (!opt.name && !opt.qid) {
  console.error('Usage : node carte.mjs "Nom de ville" [--pays Pays] [--qid Qxxx] [--out f.png] [--width 3840] [--theme clair|sombre|epure|epure-sombre] [--couleur sable|ocean|…] [--texte droite|gauche|haut|bas] [--gentile ...] [--altitude ...] [--population ...]');
  process.exit(1);
}
const W = Number(opt.width), H = Math.round(W * 9 / 16), S = W / 3840;

// ---------- géométrie propre à la carte d'identité ----------
const ringArea = (r) => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]); return Math.abs(s / 2); };
function inRing([x, y], r) {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    if ((r[i][1] > y) !== (r[j][1] > y) && x < ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) c = !c;
  }
  return c;
}
const bboxDist = (a, b) => Math.hypot(Math.max(0, a[0] - b[2], b[0] - a[2]), Math.max(0, a[1] - b[3], b[1] - a[3]));

// Ne garder que le « bloc » du pays où se trouve la ville (ex. France métropolitaine + Corse, sans la Guyane).
function selectParts(polys, town) {
  // recentre les longitudes autour de la ville (antiméridien)
  const fix = (p) => [p[0] - 360 * Math.round((p[0] - town.lon) / 360), p[1]];
  const parts = polys.map((poly) => {
    const rings = poly.map((r) => r.map(fix));
    return { rings, area: ringArea(rings[0]), bb: bbox(rings[0]) };
  });
  const tp = [town.lon, town.lat];
  const near = parts.filter((p) => bboxDist(p.bb, [tp[0], tp[1], tp[0], tp[1]]) < 12);
  const main = near.sort((a, b) => b.area - a.area)[0] || parts.sort((a, b) => b.area - a.area)[0];
  const diag = Math.hypot(main.bb[2] - main.bb[0], main.bb[3] - main.bb[1]);
  return parts.filter((p) => p === main || inRing(tp, p.rings[0]) || bboxDist(p.bb, main.bb) < Math.max(0.35 * diag, 1.5));
}

// ---------- mise en forme ----------
function dms(v, pos, neg) {
  const h = v >= 0 ? pos : neg; v = Math.abs(v);
  let d = Math.floor(v), m = Math.floor((v - d) * 60), s = Math.round(((v - d) * 60 - m) * 60);
  if (s === 60) { s = 0; m++; } if (m === 60) { m = 0; d++; }
  return `${d}° ${String(m).padStart(2, '0')}′ ${String(s).padStart(2, '0')}″ ${h}`;
}

// Position du bloc de texte par rapport à la carte : droite (défaut), gauche, haut, bas.
const POSITIONS = { droite: 'droite', right: 'droite', gauche: 'gauche', left: 'gauche', haut: 'haut', top: 'haut', bas: 'bas', bottom: 'bas' };

function render(town, parts) {
  // style (clair, sombre, epure, epure-sombre) × palette (--couleur) — voir commun.mjs
  const T = makeTheme(opt.theme, opt.couleur);
  const place = POSITIONS[norm(opt.texte || 'droite')];
  if (!place) throw new Error(`--texte doit valoir droite, gauche, haut ou bas (reçu « ${opt.texte} »)`);
  const side = place === 'droite' || place === 'gauche';

  // --- contenu du texte ---
  const subtitle = [...town.admin, town.country].map(cap).filter((v, i, a) => a.indexOf(v) === i).join(' · ');
  const altLines = !opt.altitude && town.elevation.length > 1
    ? [`min. ${nf(Math.min(...town.elevation))} m`, `max. ${nf(Math.max(...town.elevation))} m`] : null;
  const alt = opt.altitude ? opt.altitude
    : town.elevation.length === 0 ? '—'
    : town.elevation.length === 1 ? `${nf(town.elevation[0])} m`
    : `min. ${nf(Math.min(...town.elevation))} m · max. ${nf(Math.max(...town.elevation))} m`;
  const dem = opt.gentile ? opt.gentile : town.demonyms.length ? town.demonyms.slice(0, 4).map(cap).join(', ') : '—';
  // --population : « 8705 » → « 8 705 hab. », « 8705 (2021) » → « 8 705 hab. (2021) », sinon texte tel quel
  const popArg = opt.population != null ? String(opt.population).match(/^\s*(\d[\d\s.\u00a0\u202f]*?)\s*(\(\d{4}\))?\s*$/) : null;
  const popText = opt.population == null ? null
    : popArg ? `${nf(Number(popArg[1].replace(/\D/g, '')))} hab.${popArg[2] ? ' ' + popArg[2] : ''}` : String(opt.population);
  const popYear = town.population?.d ? ` (${town.population.d.slice(0, 4)})` : '';
  const lat = dms(town.lat, 'N', 'S'), lon = dms(town.lon, 'E', 'O');
  const rows = [
    ['Coordonnées', [`${lat}  ·  ${lon}`], [lat, lon]],
    ['Altitude', [alt], altLines],
    ['Gentilé', [dem]],
    ['Population', [popText ?? (town.population ? `${nf(town.population.v)} hab.${popYear}` : '—')]],
  ];

  // Bloc de texte en coordonnées relatives (origine en haut à gauche) → { svg, h }
  function textBlock(CW, layout) {
    const titleSize = fit(town.name, (layout === 'col' ? 230 : 200) * S, CW, 1.08);
    let y = titleSize * 0.78, s = '';
    s += `<text x="0" y="${y}" font-family="Playfair Display" font-weight="700" font-size="${titleSize.toFixed(1)}" fill="${T.ink}">${esc(town.name)}</text>`;
    y += 110 * S;
    s += `<text x="0" y="${y}" font-family="Inter" font-size="${fit(subtitle, 52 * S, CW).toFixed(1)}" fill="${T.muted}">${esc(subtitle)}</text>`;
    y += 110 * S;
    s += `<line x1="0" x2="${160 * S}" y1="${y}" y2="${y}" stroke="${T.accent}" stroke-width="${8 * S}"/>`;
    y += 140 * S;
    if (layout === 'col') {
      // une rubrique par ligne
      for (const [label, [value]] of rows) {
        s += `<text x="0" y="${y}" class="lbl">${esc(label.toUpperCase())}</text>`;
        s += `<text x="0" y="${y + 96 * S}" class="val" font-size="${fit(value, 76 * S, CW).toFixed(1)}">${esc(value)}</text>`;
        s += `<line x1="0" x2="${CW}" y1="${y + 144 * S}" y2="${y + 144 * S}" class="rule"/>`;
        y += 246 * S;
      }
      return { svg: s, h: y - 100 * S };
    }
    return null;
  }

  // Bandeau (texte en haut/bas) : titre à gauche, rubriques en grille 2×2 à droite → { svg, h }
  function stripBlock(CW) {
    const LW = CW * 0.42, GX = LW + 120 * S, colW = (CW - GX) / 2, gap = 80 * S;
    const lines = rows.map(([, one, two]) => two || one);
    const vs = Math.min(76 * S, ...lines.flat().map((v) => fit(v, 76 * S, colW - gap)));
    // grille : 2 lignes de 2 rubriques ; hauteur de ligne = rubrique la plus haute
    let gs = '', y = 34 * S;
    for (let row = 0; row < 2; row++) {
      const n = Math.max(...[0, 1].map((c) => lines[row * 2 + c].length));
      for (let c = 0; c < 2; c++) {
        const i = row * 2 + c, x = GX + c * colW;
        gs += `<text x="${x}" y="${y}" class="lbl">${esc(rows[i][0].toUpperCase())}</text>`;
        lines[i].forEach((v, j) => { gs += `<text x="${x}" y="${y + (96 + j * 84) * S}" class="val" font-size="${vs.toFixed(1)}">${esc(v)}</text>`; });
      }
      y += (96 + (n - 1) * 84 + (row ? 24 : 120)) * S;
    }
    const gridH = y;
    // titre + sous-titre, centrés verticalement face à la grille
    const titleSize = fit(town.name, 190 * S, LW, 1.08);
    const tH = titleSize * 0.78 + 100 * S + 14 * S;
    const ty0 = Math.max(0, (gridH - tH) / 2);
    let s = `<text x="0" y="${ty0 + titleSize * 0.78}" font-family="Playfair Display" font-weight="700" font-size="${titleSize.toFixed(1)}" fill="${T.ink}">${esc(town.name)}</text>`;
    s += `<text x="0" y="${ty0 + titleSize * 0.78 + 100 * S}" font-family="Inter" font-size="${fit(subtitle, 52 * S, LW).toFixed(1)}" fill="${T.muted}">${esc(subtitle)}</text>`;
    s += `<line x1="${GX - 60 * S}" x2="${GX - 60 * S}" y1="0" y2="${Math.max(gridH, tH)}" stroke="${T.accent}" stroke-width="${6 * S}"/>`;
    return { svg: s + gs, h: Math.max(gridH, tH) };
  }

  // --- mise en page : cadre de la carte (R*) et bloc de texte (C*) ---
  const PAD = 60 * S; // marge intérieure du cadre de la carte
  let RX, RY, RW, RH, CX, CY, CW, block;
  if (side) {
    RW = 1920 * S; RY = 90 * S; RH = H - 180 * S; CW = 1540 * S;
    RX = place === 'droite' ? 80 * S : W - 80 * S - RW;
    CX = place === 'droite' ? RX + RW + 140 * S : 160 * S;
    block = textBlock(CW, 'col');
    CY = (H - block.h) / 2;
  } else {
    RX = 80 * S; RW = W - 160 * S; CX = 160 * S; CW = W - 320 * S;
    block = stripBlock(CW);
    RH = H - 180 * S - block.h - 160 * S;
    if (place === 'haut') { CY = 130 * S; RY = H - 90 * S - RH; }
    else { RY = 90 * S; CY = H - 130 * S - block.h; }
  }

  // --- carte ---
  const MX = RX + PAD, MY = RY + PAD, MW = RW - 2 * PAD, MH = RH - 2 * PAD;
  const all = parts.flatMap((p) => p.rings[0]);
  const bb = bbox(all.concat([[town.lon, town.lat]]));
  const k = Math.cos(((bb[1] + bb[3]) / 2) * Math.PI / 180);
  const gw = (bb[2] - bb[0]) * k, gh = bb[3] - bb[1];
  const sc = Math.min(MW / gw, MH / gh) * 0.92;
  const ox = MX + (MW - gw * sc) / 2, oy = MY + (MH - gh * sc) / 2;
  const P = ([lon, lat]) => [ox + (lon - bb[0]) * k * sc, oy + (bb[3] - lat) * sc];
  const minPx = 1.2 * S; // simplification légère : saute les points trop proches
  const pathD = parts.map((p) => p.rings.map((r) => {
    let out = [], last = null;
    for (const pt of r) {
      const q = P(pt);
      if (last && Math.abs(q[0] - last[0]) < minPx && Math.abs(q[1] - last[1]) < minPx) continue;
      out.push(q); last = q;
    }
    return out.length > 2 ? 'M' + out.map((q) => q[0].toFixed(1) + ',' + q[1].toFixed(1)).join('L') + 'Z' : '';
  }).join('')).join('');
  const [tx, ty] = P([town.lon, town.lat]);

  return `<svg xmlns="http://www.w3.org/2000/svg" xml:space="preserve" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <style>
      .lbl { font-family: Inter; font-weight: 600; font-size: ${34 * S}px; letter-spacing: ${6 * S}px; fill: ${T.muted}; }
      .val { font-family: Inter; font-weight: 400; fill: ${T.ink}; }
      .rule { stroke: ${T.rule}; stroke-width: ${2 * S}; }
    </style>
    <filter id="sh" x="-10%" y="-10%" width="120%" height="120%">
      <feGaussianBlur in="SourceAlpha" stdDeviation="${18 * S}"/>
      <feOffset dx="0" dy="${14 * S}" result="b"/>
      <feComponentTransfer><feFuncA type="linear" slope="0.22"/></feComponentTransfer>
      <feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
  </defs>
  <rect width="${W}" height="${H}" fill="${T.bg}"/>
  ${T.flat ? '' : `<rect x="${RX}" y="${RY}" width="${RW}" height="${RH}" rx="${36 * S}" fill="${T.bg2}"/>
  <g stroke="${T.grid}" stroke-width="${2 * S}" stroke-dasharray="${10 * S} ${12 * S}">
    <line x1="${RX}" x2="${RX + RW}" y1="${ty}" y2="${ty}"/>
    <line x1="${tx}" x2="${tx}" y1="${RY}" y2="${RY + RH}"/>
  </g>`}
  <path d="${pathD}" fill="${T.land}"${T.flat ? '' : ` stroke="${T.landStroke}" stroke-width="${3 * S}" stroke-linejoin="round" filter="url(#sh)"`} fill-rule="evenodd"/>
  <circle cx="${tx}" cy="${ty}" r="${70 * S}" fill="${T.accent}" fill-opacity="0.12"/>
  <circle cx="${tx}" cy="${ty}" r="${42 * S}" fill="none" stroke="${T.accent}" stroke-opacity="0.45" stroke-width="${4 * S}"/>
  <circle cx="${tx}" cy="${ty}" r="${18 * S}" fill="${T.accent}" stroke="${T.bg}" stroke-width="${6 * S}"/>
  <g transform="translate(${CX.toFixed(1)} ${CY.toFixed(1)})">${block.svg}</g>
</svg>`;
}

// ---------- main ----------
try {
  const { qid } = await resolvePlace({ name: opt.name, pays: opt.pays, qid: opt.qid });
  const town = await fetchTown(qid);
  console.error(`→ ${town.name} (${qid}), ${town.country}`);
  const parts = selectParts(await countryPolys(town.iso3), town);
  const svg = render(town, parts);
  const out = opt.out || `carte-${norm(town.name).replace(/[^a-z0-9]+/g, '-')}.png`;
  console.error(`Image écrite : ${writePng(svg, out, { svgToo: !!opt.svg })} (${W}×${H})`);
} catch (e) {
  console.error('Erreur :', e.message);
  process.exit(1);
}
