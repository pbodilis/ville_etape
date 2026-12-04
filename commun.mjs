// Outils partagés : Wikidata, Natural Earth, géométrie, mise en forme, rendu PNG.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

export const DIR = path.dirname(fileURLToPath(import.meta.url));
const UA = 'carte-identite-script/1.0 (generic client)';
const NE_URL = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_countries.geojson';
const NE_FILE = path.join(DIR, 'cache', 'ne_10m_admin_0_countries.geojson');

// ---------- arguments ----------
export function parseArgs(defaults = {}) {
  const opt = { width: 3840, theme: 'clair', ...defaults }, pos = [];
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) opt[argv[i].slice(2)] = argv[++i];
    else pos.push(argv[i]);
  }
  return { opt, pos };
}

// ---------- Wikidata ----------
// Wikidata renvoie parfois des 429/5xx temporaires : on réessaie quelques fois.
export async function getJSON(url, tries = 4) {
  for (let i = 1; ; i++) {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } }).catch((e) => ({ ok: false, status: e.message }));
    if (r.ok) return r.json();
    const retryable = typeof r.status !== 'number' || r.status === 429 || r.status >= 500;
    if (!retryable || i >= tries) throw new Error(`HTTP ${r.status} sur ${url.split('?')[0]}`);
    await new Promise((res) => setTimeout(res, 1500 * i));
  }
}
export const sparql = (q) => getJSON('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(q))
  .then((j) => j.results.bindings);

export const norm = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

// Trouve un lieu habité → { qid, name, country, iso3, lat, lon }
export async function resolvePlace({ name, pays, qid }) {
  let ids = qid ? [qid] : null;
  if (!ids) {
    const u = `https://www.wikidata.org/w/api.php?action=wbsearchentities&format=json&language=fr&uselang=fr&type=item&limit=20&search=${encodeURIComponent(name)}`;
    ids = (await getJSON(u)).search.map((s) => s.id);
  }
  if (!ids.length) throw new Error(`Aucun résultat Wikidata pour « ${name} »`);
  const rows = await sparql(`
    SELECT ?item ?itemLabel ?countryLabel ?iso3 ?coord ?ville ?sl WHERE {
      VALUES ?item { ${ids.map((i) => 'wd:' + i).join(' ')} }
      ?item wdt:P625 ?coord ; wdt:P17 ?country .
      ?country wdt:P298 ?iso3 .
      BIND(EXISTS { ?item wdt:P31/wdt:P279* wd:Q486972 } AS ?ville)
      OPTIONAL { ?item wikibase:sitelinks ?sl }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "fr,en". }
    }`);
  let cands = ids.map((id) => rows.find((r) => r.item.value.endsWith('/' + id))).filter(Boolean);
  // Classement : notoriété (nombre d'articles Wikipédia), les lieux habités étant favorisés.
  // (la classification « lieu habité » est incomplète sur Wikidata : on ne s'en sert pas comme filtre strict)
  const score = (r) => (Number(r.sl?.value) || 0) * (r.ville?.value === 'true' ? 1 : 0.3);
  // un nom identique à la recherche passe devant (sinon « Porto » → « Porto-Novo »)
  const exact = (r) => (name && norm(r.itemLabel.value) === norm(name) ? 1 : 0);
  cands = cands.map((r, i) => ({ r, i })).sort((a, b) => exact(b.r) - exact(a.r) || score(b.r) - score(a.r) || a.i - b.i).map((x) => x.r);
  if (pays) cands = cands.filter((r) => norm(r.countryLabel.value) === norm(pays) || r.iso3.value === pays.toUpperCase());
  if (!cands.length) throw new Error(`Aucune ville trouvée pour « ${name || qid} »${pays ? ' en ' + pays : ''}`);
  const others = cands.slice(1, 4).map((r) => `${r.itemLabel.value} (${r.countryLabel.value}, ${r.item.value.split('/').pop()})`);
  if (others.length) console.error(`  « ${name} » : autres correspondances ${others.join(' ; ')}`);
  const c = cands[0];
  const [lon, lat] = c.coord.value.match(/-?[\d.]+(?:e-?\d+)?/gi).map(Number);
  return { qid: c.item.value.split('/').pop(), name: c.itemLabel.value, country: c.countryLabel.value, iso3: c.iso3.value, lat, lon };
}

// Fiche détaillée d'une ville (carte d'identité) → coordonnées, altitude(s), gentilés, population, subdivisions
export async function fetchTown(qid) {
  const rows = await sparql(`
    SELECT ?itemLabel ?coord ?elev ?pop ?popDate ?countryLabel ?iso3 ?demonym WHERE {
      BIND(wd:${qid} AS ?item)
      ?item wdt:P625 ?coord ; wdt:P17 ?country .
      ?country wdt:P298 ?iso3 .
      OPTIONAL { ?item wdt:P2044 ?elev }
      OPTIONAL { ?item p:P1082 ?ps . ?ps ps:P1082 ?pop . OPTIONAL { ?ps pq:P585 ?popDate } }
      OPTIONAL { ?item wdt:P1549 ?demonym FILTER(LANG(?demonym) = "fr") }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "fr,en". }
    }`);
  if (!rows.length) throw new Error(`${qid} : pas de coordonnées/pays sur Wikidata`);
  const r0 = rows[0];
  const [lon, lat] = r0.coord.value.match(/-?[\d.]+/g).map(Number);
  const uniq = (a) => [...new Set(a.filter((x) => x != null))];
  const elevs = uniq(rows.map((r) => r.elev && Number(r.elev.value)));
  const demonyms = uniq(rows.map((r) => r.demonym?.value));
  const pops = rows.filter((r) => r.pop).map((r) => ({ v: Number(r.pop.value), d: r.popDate?.value || '' }));
  pops.sort((a, b) => b.d.localeCompare(a.d));

  // Chaîne administrative (P131) jusqu'au pays.
  const adm = await sparql(`
    SELECT ?a ?aLabel ?parent WHERE {
      wd:${qid} wdt:P131* ?a . ?a wdt:P131 ?parent .
      SERVICE wikibase:label { bd:serviceParam wikibase:language "fr,en". }
    }`);
  const parentOf = new Map(), labelOf = new Map();
  for (const r of adm) {
    const a = r.a.value.split('/').pop();
    if (!parentOf.has(a)) parentOf.set(a, r.parent.value.split('/').pop());
    labelOf.set(a, r.aLabel.value);
  }
  const chain = [];
  for (let cur = parentOf.get(qid), n = 0; cur && labelOf.has(cur) && n < 8; cur = parentOf.get(cur), n++) chain.push(labelOf.get(cur));

  return {
    qid, name: r0.itemLabel.value, lat, lon,
    country: r0.countryLabel.value, iso3: r0.iso3.value,
    elevation: elevs, demonyms,
    population: pops[0] || null,
    // les deux niveaux les plus hauts sous le pays (ex. département, région),
    // sans les entités du type « France métropolitaine »
    admin: chain.filter((l) => !norm(l).includes(norm(r0.countryLabel.value))).slice(-2),
  };
}

// ---------- Natural Earth ----------
let NE = null;
export async function loadWorld() {
  if (NE) return NE;
  if (!fs.existsSync(NE_FILE)) {
    console.error('Téléchargement du fond de carte Natural Earth…');
    fs.mkdirSync(path.dirname(NE_FILE), { recursive: true });
    const r = await fetch(NE_URL, { headers: { 'User-Agent': UA } });
    if (!r.ok) throw new Error('Téléchargement Natural Earth impossible');
    fs.writeFileSync(NE_FILE, Buffer.from(await r.arrayBuffer()));
  }
  NE = JSON.parse(fs.readFileSync(NE_FILE, 'utf8')).features.map((f) => {
    const g = f.geometry;
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    const p = f.properties;
    return { codes: [p.ADM0_A3, p.ISO_A3, p.ISO_A3_EH, p.SOV_A3, p.GU_A3], polys, bb: bbox(polys.flatMap((q) => q[0])) };
  });
  return NE;
}
export const matchIso = (f, iso3) => f.codes.slice(0, 3).includes(iso3);
export async function countryPolys(iso3) {
  const world = await loadWorld();
  const f = world.find((f) => matchIso(f, iso3)) || world.find((f) => f.codes.includes(iso3));
  if (!f) throw new Error(`Pays ${iso3} introuvable dans Natural Earth`);
  return f.polys;
}

// ---------- géométrie ----------
export const bbox = (pts) => pts.reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [Infinity, Infinity, -Infinity, -Infinity]);
export const bboxHit = (a, b) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
const R = 6371;
export function haversine(a, b) {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
// Découpe d'un anneau (en pixels) par un rectangle [x0,y0,x1,y1] (Sutherland–Hodgman).
export function clipRing(pts, [x0, y0, x1, y1]) {
  const edges = [
    [(p) => p[0] >= x0, (a, b) => [x0, a[1] + (b[1] - a[1]) * (x0 - a[0]) / (b[0] - a[0])]],
    [(p) => p[0] <= x1, (a, b) => [x1, a[1] + (b[1] - a[1]) * (x1 - a[0]) / (b[0] - a[0])]],
    [(p) => p[1] >= y0, (a, b) => [a[0] + (b[0] - a[0]) * (y0 - a[1]) / (b[1] - a[1]), y0]],
    [(p) => p[1] <= y1, (a, b) => [a[0] + (b[0] - a[0]) * (y1 - a[1]) / (b[1] - a[1]), y1]],
  ];
  let out = pts;
  for (const [inside, cut] of edges) {
    const src = out; out = [];
    for (let i = 0; i < src.length; i++) {
      const cur = src[i], prev = src[(i + src.length - 1) % src.length];
      if (inside(cur)) { if (!inside(prev)) out.push(cut(prev, cur)); out.push(cur); }
      else if (inside(prev)) out.push(cut(prev, cur));
    }
    if (!out.length) break;
  }
  return out;
}

// Chemin SVG d'une liste de polygones projetés, en sautant les points à moins de minPx.
// clip (optionnel) : rectangle en pixels auquel on découpe les formes.
export function polysToPath(polys, P, minPx, clip = null) {
  return polys.map((poly) => poly.map((r) => {
    let out = [], last = null;
    const ring = clip ? clipRing(r.map(P), clip) : r.map(P);
    for (const q of ring) {
      if (last && Math.abs(q[0] - last[0]) < minPx && Math.abs(q[1] - last[1]) < minPx) continue;
      out.push(q); last = q;
    }
    return out.length > 2 ? 'M' + out.map((q) => q[0].toFixed(1) + ',' + q[1].toFixed(1)).join('L') + 'Z' : '';
  }).join('')).join('');
}

// ---------- mise en forme ----------
export const nf = (n) => Math.round(n).toLocaleString('fr-FR').replace(/ /g, ' ');
export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
// largeur approximative d'un texte (en px pour une taille k)
export const approxW = (t, k) => [...t].reduce((s, c) => s + (/[iljtf.,'’ \-]/.test(c) ? 0.32 : /[mwMW]/.test(c) ? 0.85 : /[A-Z]/.test(c) ? 0.68 : /[0-9]/.test(c) ? 0.62 : 0.55), 0) * k;
export const fit = (t, size, maxW, k = 1) => Math.min(size, maxW / Math.max(approxW(t, k), 1e-9));

export const THEMES = {
  clair: { bg: '#f4efe6', bg2: '#ebe4d6', land: '#d9cdb6', landStroke: '#8c7a5c', other: '#e3dac8', otherStroke: '#c3b69c', ink: '#1f2328', muted: '#6b665c', accent: '#c8372d', rule: '#cfc4ae', grid: '#e4dccc' },
  sombre: { bg: '#14171c', bg2: '#1b1f26', land: '#2a3240', landStroke: '#5b6b80', other: '#222831', otherStroke: '#363f4c', ink: '#eef1f5', muted: '#9aa6b5', accent: '#ff6b4a', rule: '#323a46', grid: '#232a33' },
};
// thèmes épurés (flat) : pas de cadre, pas d'ombre, pas de contour, pas de pays voisins
THEMES.epure = { ...THEMES.clair, bg: '#ffffff', bg2: '#ffffff', land: '#e6e1d8', flat: true };
THEMES['epure-sombre'] = { ...THEMES.sombre, bg2: THEMES.sombre.bg, flat: true };

// ---------- palettes de couleurs (--couleur) ----------
// sable = couleurs d'origine. Les autres sont dérivées d'une teinte (h) et d'une saturation (s),
// avec une couleur d'accent (épingle, trajet, pastilles) choisie pour contraster avec le pays.
export const PALETTES = {
  sable: null,
  ocean: { h: 205, s: 45, accent: '#e4572e' },
  foret: { h: 145, s: 30, accent: '#c8372d' },
  lavande: { h: 262, s: 35, accent: '#d9653b' },
  terracotta: { h: 16, s: 50, accent: '#1d5c7a', accentDark: '#4fa3c7' },
  ardoise: { h: 215, s: 15, accent: '#e63946' },
  rose: { h: 345, s: 40, accent: '#2b5f75', accentDark: '#5fb3c9' },
  moutarde: { h: 45, s: 55, accent: '#3a5a8c', accentDark: '#7fa7e0' },
};
function hex(h, s, l) {
  s /= 100; l /= 100;
  const f = (n) => { const k = (n + h / 30) % 12; return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return '#' + [f(0), f(8), f(4)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
}
// Thème final = style (clair, sombre, epure, epure-sombre) × palette (sable, ocean, …)
export function makeTheme(style = 'clair', couleur = 'sable') {
  const base = THEMES[norm(style)];
  if (!base) throw new Error(`--theme doit valoir ${Object.keys(THEMES).join(', ')}`);
  const p = PALETTES[norm(couleur)];
  if (p === undefined) throw new Error(`--couleur doit valoir ${Object.keys(PALETTES).join(', ')}`);
  if (!p) return base;
  const { h, s } = p, dark = base.bg === THEMES.sombre.bg;
  const t = dark
    ? { ...base, bg: hex(h, s * 0.4, 9), bg2: hex(h, s * 0.4, 12), land: hex(h, s * 0.6, 25), landStroke: hex(h, s * 0.6, 46),
        other: hex(h, s * 0.35, 16), otherStroke: hex(h, s * 0.35, 24), rule: hex(h, s * 0.3, 22), grid: hex(h, s * 0.3, 16),
        muted: hex(h, 12, 66), accent: p.accentDark || p.accent }
    : { ...base, bg: hex(h, s * 0.6, 96), bg2: hex(h, s * 0.5, 92), land: hex(h, s, 80), landStroke: hex(h, s * 0.8, 42),
        other: hex(h, s * 0.4, 89), otherStroke: hex(h, s * 0.35, 75), rule: hex(h, s * 0.4, 78), grid: hex(h, s * 0.4, 88),
        muted: hex(h, 10, 40), accent: p.accent };
  if (base.flat) { if (dark) t.bg2 = t.bg; else { t.bg = t.bg2 = '#ffffff'; t.land = hex(h, s, 84); } }
  return t;
}

export const SHADOW_FILTER = (S) => `<filter id="sh" x="-10%" y="-10%" width="120%" height="120%">
      <feGaussianBlur in="SourceAlpha" stdDeviation="${18 * S}"/>
      <feOffset dx="0" dy="${14 * S}" result="b"/>
      <feComponentTransfer><feFuncA type="linear" slope="0.22"/></feComponentTransfer>
      <feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>`;

// ---------- rendu ----------
export function writePng(svg, out, { svgToo = false } = {}) {
  const fontDir = path.join(DIR, 'fonts');
  const png = new Resvg(svg, {
    font: { fontFiles: fs.readdirSync(fontDir).map((f) => path.join(fontDir, f)), loadSystemFonts: false, defaultFontFamily: 'Inter' },
    fitTo: { mode: 'original' },
  }).render().asPng();
  fs.writeFileSync(out, png);
  if (svgToo) fs.writeFileSync(out.replace(/\.png$/, '.svg'), svg);
  return path.resolve(out);
}
