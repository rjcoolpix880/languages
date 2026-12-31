import * as maplibregl from './vendor/maplibre-gl.mjs';
const { turf, topojson } = window;

// ---------- Languages: C16001 columns, in table order ----------
const LANGS = [
  { key: 'english', name: 'English only', short: 'English', color: '#d9d9d9' },
  { key: 'spanish', name: 'Spanish', color: '#257de0' },
  { key: 'french', name: 'French, Haitian or Cajun', color: '#6a4ce2', inside: ['French (incl. Cajun)', 'Haitian'] },
  { key: 'german', name: 'German or other West Germanic', color: '#4fa8d8', inside: ['German', 'Yiddish, Pennsylvania Dutch or similar'] },
  { key: 'slavic', name: 'Russian, Polish or other Slavic', color: '#1f5fa8', inside: ['Russian', 'Polish', 'Serbo-Croatian', 'Ukrainian or other Slavic'] },
  { key: 'indo', name: 'Other Indo-European', color: '#ec4647', inside: ['Italian', 'Portuguese', 'Greek', 'Armenian', 'Persian', 'Gujarati', 'Hindi', 'Urdu', 'Punjabi', 'Bengali', 'Nepali, Marathi or other Indic', 'Smaller Indo-European languages'] },
  { key: 'korean', name: 'Korean', color: '#f2a600' },
  { key: 'chinese', name: 'Chinese (incl. Mandarin, Cantonese)', short: 'Chinese', color: '#f47230' },
  { key: 'vietnamese', name: 'Vietnamese', color: '#00b894' },
  { key: 'tagalog', name: 'Tagalog (incl. Filipino)', short: 'Tagalog', color: '#ee7fac' },
  { key: 'asian', name: 'Other Asian and Pacific Island', color: '#a3338f', inside: ['Telugu', 'Tamil', 'Malayalam, Kannada or other Dravidian', 'Japanese', 'Hmong', 'Khmer', 'Thai, Lao or similar', 'Smaller Asian languages', 'Ilocano, Samoan, Hawaiian or similar'] },
  { key: 'arabic', name: 'Arabic', color: '#008a17' },
  { key: 'other', name: 'Other languages', color: '#8f8f8f', inside: ['Hebrew', 'Amharic, Somali or similar', 'Yoruba, Twi, Igbo or similar', 'Swahili or similar', 'Navajo', 'Other Native North American', 'Unspecified'] },
];
// Fixed slice order, chosen so neighbouring colours stay distinct for colour-blind readers
const RING = ['english', 'spanish', 'chinese', 'vietnamese', 'french', 'korean', 'arabic', 'tagalog', 'slavic', 'indo', 'german', 'asian', 'other'].map(k => LANGS.findIndex(l => l.key === k));
const LIMIT = 0.05;       // LEED: "more than 5%"
const MIN_OVERLAP = 0.1;  // see the method note
const SOURCE = 'U.S. Census Bureau, American Community Survey 5-year estimates, 2020–2024, table C16001';
const UNIT = { zip: ['ZIP code', 'ZIP codes'], tract: ['census tract', 'census tracts'] };

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const fmt = n => Math.round(n).toLocaleString('en-US');
const pct = v => (v * 100).toFixed(1) + '%';
// Never let rounding hide which side of 5% a value is on
const pctExact = v => (v !== LIMIT && pct(v) === '5.0%' ? (v * 100).toFixed(3) + '%' : pct(v));
const list = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a.at(-1);
const areaName = id => state.unit === 'zip' ? id : `${+id.slice(5, 9)}${id.slice(9) === '00' ? '' : '.' + id.slice(9)}`;

const state = { mode: 'radius', unit: 'zip', site: null, label: '', radius: 2, drawn: null, overrides: new Map(), selected: [], result: null };
const store = { zip: new Map(), tract: new Map() };
const cellSets = {}, cellLoads = new Map();
let pumas = null;

$('method').innerHTML = `
  <p>Languages come from ${SOURCE}: language spoken at home, people aged 5 and over. It is the newest set published for ZIP codes and tracts.</p>
  <p>An area counts, whole, when at least 10% of it is inside your catchment, or when it covers at least 10% of the catchment. Click any area on the map to add or remove it.</p>
  <p>ZIP codes are Census ZIP Code Tabulation Areas, which closely follow postal ZIP codes. Tracts are smaller, so they fit a radius more tightly, with wider margins of error.</p>
  <p>The Census combines some languages at this scale. Estimates of what is inside a group apply the mix from the surrounding Census district of roughly 100,000 or more people (table B16001).</p>
  <p>± is the 90% margin of error, combined with the Census Bureau’s formulas.</p>
  <p>LEED does not set a catchment size in the credit text we reviewed. Record why you chose yours, and check the wording in your rating system. This is not a USGBC tool.</p>
  <p>Site searches are sent to <a href="https://photon.komoot.io" target="_blank" rel="noopener">Photon</a> (OpenStreetMap) and the Census geocoder.</p>`;

// ---------- Map ----------
const map = new maplibregl.Map({
  container: 'map', style: 'https://tiles.openfreemap.org/styles/positron',
  center: [-96, 38.5], zoom: 3.6, minZoom: 2.5, dragRotate: false, pitchWithRotate: false,
  attributionControl: { compact: true }, canvasContextAttributes: { preserveDrawingBuffer: true },
});
map.touchZoomRotate.disableRotation();
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
const empty = () => turf.featureCollection([]);
const ready = new Promise(res => map.on('load', () => {
  const label = map.getStyle().layers.find(l => l.type === 'symbol')?.id;
  for (const s of ['areas', 'catchment', 'pies']) map.addSource(s, { type: 'geojson', data: empty(), ...(s === 'areas' && { promoteId: 'id' }) });
  const on = (a, b) => ['case', ['boolean', ['feature-state', 'on'], false], a, b];
  map.addLayer({ id: 'area-fill', type: 'fill', source: 'areas', minzoom: 7, paint: { 'fill-color': on('#006bff', '#000'), 'fill-opacity': on(0.1, 0) } }, label);
  map.addLayer({ id: 'area-line', type: 'line', source: 'areas', minzoom: 7, paint: { 'line-color': on('#006bff', '#8f8f8f'), 'line-opacity': on(0.75, 0.35), 'line-width': on(1.5, 0.75) } }, label);
  map.addLayer({ id: 'catch-line', type: 'line', source: 'catchment', paint: { 'line-color': '#171717', 'line-width': 1.75, 'line-dasharray': [3, 2] } });
  map.addLayer({ id: 'pies', type: 'symbol', source: 'pies', layout: {
    'icon-image': ['get', 'icon'], 'icon-size': ['interpolate', ['linear'], ['zoom'], 8, 0.6, 11, 1, 14, 1.4], 'icon-padding': 1, 'symbol-sort-key': ['-', ['get', 'n']],
    'text-field': ['get', 'label'], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-anchor': 'top',
    'text-offset': ['interpolate', ['linear'], ['zoom'], 8, ['literal', [0, 1]], 11, ['literal', [0, 1.6]], 14, ['literal', [0, 2.2]]], 'text-optional': true,
  }, paint: { 'text-color': '#171717', 'text-halo-color': '#fff', 'text-halo-width': 1.5 } });
  res();
}));
function drawPie(p) {
  const size = 72, c = new OffscreenCanvas(size, size), g = c.getContext('2d'), r = size / 2 - 3;
  g.beginPath(); g.arc(size / 2, size / 2, r + 3, 0, 7); g.fillStyle = '#fff'; g.fill();
  const sum = p.e.reduce((a, b) => a + b, 0);
  let a = -Math.PI / 2;
  for (const i of RING) {
    const w = p.e[i] / sum * Math.PI * 2;
    if (!w) continue;
    g.beginPath(); g.moveTo(size / 2, size / 2); g.arc(size / 2, size / 2, r, a, a + w); g.closePath();
    g.fillStyle = LANGS[i].color; g.fill();
    a += w;
  }
  return g.getImageData(0, 0, size, size);
}

// ---------- Data tiles ----------
const getJSON = async u => { const r = await fetch(u); if (!r.ok) throw new Error(`${u}: ${r.status}`); return r.json(); };
const once = (o, k, f) => o[k] ??= f().catch(e => { delete o[k]; throw e; });
const files = {};
const zipIndex = () => once(files, 'zip', () => getJSON('data/zip-index.json'));

async function loadCells([w, s, e, n], unit, max = Infinity) {
  const have = await once(cellSets, unit, async () => new Set(await getJSON(`data/${unit}-cells.json`)));
  const keys = [];
  for (let x = Math.floor(w); x <= Math.floor(e); x++) for (let y = Math.floor(s); y <= Math.floor(n); y++) if (have.has(`${x}_${y}`)) keys.push(`${unit}/${x}_${y}`);
  if (keys.length > max) return false;
  let added = false;
  await Promise.all(keys.map(k => {
    if (!cellLoads.has(k)) cellLoads.set(k, getJSON(`data/${k}.json`).then(t => {
      for (const f of topojson.feature(t, t.objects.a).features) if (!store[unit].has(f.properties.id)) {
        f.bbox = turf.bbox(f); store[unit].set(f.properties.id, f);
      }
      added = true;
    }).catch(err => { cellLoads.delete(k); throw err; }));
    return cellLoads.get(k);
  }));
  return added;
}
const paintAreas = () => { map.getSource('areas').setData(turf.featureCollection([...store[state.unit].values()])); };

function note(text) { $('map-note').hidden = !text; $('map-note').textContent = text || ''; }
const failed = () => note('Some Census data did not load. Check your connection, then move the map to try again.');

async function loadView() {
  await ready;
  if (map.getZoom() < 7.5) return;
  const b = map.getBounds(), unit = state.unit;
  try {
    if (await loadCells([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], unit, 16) && unit === state.unit) { paintAreas(); markSelected(); }
  } catch { failed(); }
}
map.on('moveend', loadView);

// ---------- Catchment ----------
const catchment = () => state.mode === 'radius' ? state.site && turf.circle(state.site, state.radius, { units: 'miles', steps: 96 })
  : state.mode === 'draw' ? state.drawn : null;

function covered(shape) {
  const [w, s, e, n] = turf.bbox(shape), shapeArea = turf.area(shape), ids = [];
  for (const f of store[state.unit].values()) {
    const b = f.bbox;
    if (b[0] > e || b[2] < w || b[1] > n || b[3] < s) continue;
    // Quick path for a circle: every vertex inside means the whole area is inside
    if (state.mode === 'radius' && turf.coordAll(f).every(p => turf.distance(state.site, p, { units: 'miles' }) < state.radius * 0.999)) { ids.push(f.properties.id); continue; }
    const x = turf.intersect(turf.featureCollection([f, shape]));
    if (!x) continue;
    const a = turf.area(x);
    if (a / turf.area(f) >= MIN_OVERLAP || a / shapeArea >= MIN_OVERLAP) ids.push(f.properties.id);
  }
  return ids;
}

let run = 0;
async function update() {
  const me = ++run, shape = catchment(), unit = state.unit;
  await ready;
  if (me !== run) return;
  map.getSource('catchment').setData(shape ?? empty());
  $('results').classList.add('busy');
  try {
    pumas ??= await getJSON('data/pumas.json');
    if (shape) await loadCells(turf.bbox(shape), unit);
  } catch { if (me === run) { failed(); $('results').classList.remove('busy'); } return; }
  if (me !== run) return;
  note('');
  const ids = new Set(shape ? covered(shape) : []);
  for (const [id, want] of state.overrides) want ? ids.add(id) : ids.delete(id);
  state.selected = [...ids].map(id => store[unit].get(id)).filter(Boolean).sort((a, b) => a.properties.id < b.properties.id ? -1 : 1);
  state.result = state.selected.length ? summarise(state.selected.map(f => f.properties)) : null;
  paintAreas(); markSelected(); renderResults();
  $('results').classList.remove('busy');
}

function markSelected() {
  map.removeFeatureState({ source: 'areas' });
  for (const f of state.selected) map.setFeatureState({ source: 'areas', id: f.properties.id }, { on: true });
  for (const { properties: p } of state.selected) {
    const icon = `pie:${state.unit}:${p.id}`;
    if (p.n > 0 && !map.hasImage(icon)) map.addImage(icon, drawPie(p), { pixelRatio: 2 });
  }
  map.getSource('pies').setData(turf.featureCollection(state.selected.filter(f => f.properties.n > 0).map(({ properties: p }) =>
    turf.point(p.c, { icon: `pie:${state.unit}:${p.id}`, n: p.n, label: state.unit === 'zip' ? p.id : '' }))));
}

// ---------- Maths ----------
// Census Bureau rules for combining areas: root sum of squares, counting only the largest
// margin among zero estimates.
function combineMoe(pairs) {
  let sq = 0, zero = 0;
  for (const [e, m] of pairs) { if (m == null) continue; if (e === 0) zero = Math.max(zero, m); else sq += m * m; }
  return Math.sqrt(sq + zero * zero);
}
function summarise(areas) {
  const total = areas.reduce((t, a) => t + a.n, 0);
  if (!total) return { total, rows: [] };
  const totalMoe = combineMoe(areas.map(a => [a.n, a.m]));
  const rows = LANGS.map((lang, i) => {
    const n = areas.reduce((t, a) => t + a.e[i], 0), moe = combineMoe(areas.map(a => [a.e[i], a.o[i]])), p = n / total;
    const under = moe ** 2 - p ** 2 * totalMoe ** 2;
    const share = { i, lang, n, moe, p, pMoe: Math.sqrt(under >= 0 ? under : moe ** 2 + p ** 2 * totalMoe ** 2) / total };
    share.over = p > LIMIT;
    share.close = i > 0 && n > 0 && Math.abs(p - LIMIT) <= share.pMoe;
    if (lang.inside && n) {
      const est = lang.inside.map(() => 0);
      let known = 0;
      for (const a of areas) {
        const mix = pumas[a.p]?.[lang.key], sum = mix?.reduce((x, y) => x + y, 0);
        if (!sum) continue;
        known += a.e[i];
        mix.forEach((v, k) => { est[k] += a.e[i] * v / sum; });
      }
      share.inside = known ? est.map((v, k) => ({ name: lang.inside[k], p: v / known * p })).filter(x => x.p >= 0.0005).sort((a, b) => b.p - a.p) : [];
    }
    return share;
  }).sort((a, b) => b.p - a.p);
  return { total, rows };
}

// ---------- Results ----------
function donut(res) {
  const R = 100, r = 66, sum = res.rows.reduce((t, x) => t + x.n, 0);
  const xy = (rad, a) => `${(104 + rad * Math.sin(a)).toFixed(2)},${(104 - rad * Math.cos(a)).toFixed(2)}`;
  let a = 0, out = '';
  for (const i of RING) {
    const row = res.rows.find(x => x.i === i), w = Math.min(row.n / sum, 0.99999) * Math.PI * 2;
    if (!w) continue;
    const big = w > Math.PI ? 1 : 0;
    out += `<path data-i="${i}" fill="${row.lang.color}" stroke="#fff" stroke-width="${w > 0.06 ? 2 : 0.5}" d="M${xy(R, a)}A${R},${R} 0 ${big} 1 ${xy(R, a + w)}L${xy(r, a + w)}A${r},${r} 0 ${big} 0 ${xy(r, a)}Z"/>`;
    a += w;
  }
  return `<svg class="donut" viewBox="0 0 208 208" role="img" aria-label="Share of people by language spoken at home. The table that follows has the same figures.">${out}
    <text class="big" x="104" y="107" text-anchor="middle">${fmt(res.total)}</text><text class="small" x="104" y="125" text-anchor="middle">people aged 5+</text></svg>`;
}

function verdict(res) {
  const over = res.rows.filter(x => x.over && x.i), single = over.filter(x => !x.lang.inside), groups = over.filter(x => x.lang.inside);
  const likely = groups.flatMap(g => g.inside.filter(x => x.p > LIMIT).map(x => x.name));
  const names = ['English', ...single.map(x => x.lang.short ?? x.lang.name)];
  let html = `<h2>${single.length ? `Provide signage in ${esc(list(names))}${likely.length ? `, and check ${esc(list(likely))}` : ''}`
    : likely.length ? `Provide signage in English, and check ${esc(list(likely))}` : groups.length ? 'No single language confirmed above 5% besides English' : 'No language besides English is above 5%'}</h2>`;
  for (const g of groups) {
    const hit = g.inside.filter(x => x.p > LIMIT);
    html += `<p><strong>${esc(g.lang.name)}: ${pctExact(g.p)}.</strong> The Census reports these languages as one group. ${hit.length
      ? `${esc(list(hit.map(x => x.name)))} likely ${hit.length > 1 ? 'pass' : 'passes'} 5% alone. Confirm locally.`
      : g.inside.length ? `No one language in it is estimated above 5%. The largest is ${esc(g.inside[0].name)}, about ${pct(g.inside[0].p)}.` : 'Check locally which languages it includes.'}</p>`;
  }
  const close = res.rows.filter(x => x.close);
  if (close.length) html += `<p><strong>Close to the line:</strong> ${close.map(x => `${esc(x.lang.short ?? x.lang.name)} at ${pctExact(x.p)} ± ${(x.pMoe * 100).toFixed(1)}`).join('; ')}. The margin of error crosses 5%, so consider including ${close.length > 1 ? 'them' : 'it'}.</p>`;
  return html;
}

function table(res) {
  const row = x => `<tr data-i="${x.i}" class="${x.over ? 'over' : ''}"><td><div class="lang"><span class="sw" style="background:${x.lang.color}"></span><div>${esc(x.lang.name)}${
    x.inside?.length && x.p >= 0.01 ? `<div class="inside">Est. ${x.inside.slice(0, 3).map(y => `${esc(y.name)} ${pct(y.p)}`).join(', ')}</div>` : ''}</div></div></td><td>${pctExact(x.p)}<span class="moe">± ${(x.pMoe * 100).toFixed(1)}</span></td><td class="n">${fmt(x.n)}</td></tr>`;
  const over = res.rows.filter(x => x.over), under = res.rows.filter(x => !x.over);
  return `<table><thead><tr><th scope="col">Spoken at home</th><th scope="col">Share</th><th scope="col">People</th></tr></thead><tbody>${over.map(row).join('')}${
    under.length ? `<tr class="rule"><th colspan="3">5% or less</th></tr>${under.map(row).join('')}` : ''}</tbody></table>`;
}

const catchmentText = () => ({ radius: `${state.radius} mile radius around ${state.label || 'the site'}`, draw: 'Shape drawn on the map', pick: 'Areas picked by hand' })[state.mode]
  + (state.mode !== 'pick' && state.overrides.size ? ', then adjusted by hand' : '');
const countText = () => `${state.selected.length} ${UNIT[state.unit][state.selected.length === 1 ? 0 : 1]}`;

function renderResults() {
  const el = $('results'), res = state.result;
  $('mode-hint').textContent = { radius: state.site ? 'Drag the pin to move the site. Click an area to add or remove it.' : 'Search for a site, or click the map to place one.',
    draw: state.drawn ? 'Click an area to add or remove it.' : 'Press and drag on the map to outline your catchment.', pick: 'Zoom in and click areas on the map to add or remove them.' }[state.mode];
  $('radius-row').hidden = state.mode !== 'radius';
  $('redraw').hidden = !(state.mode === 'draw' && state.drawn);
  if (!res) {
    el.innerHTML = state.mode === 'radius' && !state.site
      ? '<p>Set a catchment to see its languages. <button class="link" id="demo" type="button">Try uptown Charlotte</button></p>' : '<p>No areas selected yet.</p>';
    $('demo')?.addEventListener('click', () => setSite([-80.8431, 35.2271], 'Uptown Charlotte, NC'));
    return;
  }
  if (!res.total) { el.innerHTML = '<p>The Census counts no residents in this selection. Add a nearby area or widen the catchment.</p>'; return; }
  const open = el.querySelector('details')?.open;
  el.innerHTML = `<div class="verdict">${verdict(res)}</div>${donut(res)}${table(res)}
    <div class="actions"><button class="btn primary" id="print" type="button">Print report</button><button class="btn" id="csv" type="button">Download CSV</button></div>
    <details ${open ? 'open' : ''}><summary>${countText()} included</summary><ul class="areas">${state.selected.map(({ properties: p }) =>
      `<li><span title="${p.id}">${areaName(p.id)}</span><span>${fmt(p.n)} people</span><button class="link" type="button" data-drop="${p.id}" aria-label="Remove ${areaName(p.id)}">Remove</button></li>`).join('')}</ul></details>`;
  $('print').onclick = printReport; $('csv').onclick = downloadCSV;
}

// Hovering a slice or row highlights the same language in both
$('results').addEventListener('mouseover', e => {
  const i = e.target.closest('[data-i]')?.dataset.i, svg = $('results').querySelector('.donut');
  if (!svg) return;
  svg.querySelectorAll('path').forEach(p => { p.style.opacity = i == null || p.dataset.i === i ? 1 : 0.25; });
  const row = i != null && state.result.rows.find(x => x.i === +i);
  svg.querySelector('.big').textContent = row ? pctExact(row.p) : fmt(state.result.total);
  svg.querySelector('.small').textContent = row ? (row.lang.short ?? row.lang.name).replace(/ or .*/, ' group') : 'people aged 5+';
});
$('results').addEventListener('mouseleave', e => e.target.dispatchEvent(new MouseEvent('mouseover')));
$('results').addEventListener('click', e => { const id = e.target.dataset?.drop; if (id) toggle(id); });

function toggle(id) {
  const on = state.selected.some(f => f.properties.id === id);
  state.overrides.set(id, !on);
  update();
}

// ---------- Export ----------
async function printReport() {
  const shape = catchment(), box = turf.bbox(turf.featureCollection([...state.selected, ...(shape ? [shape] : [])]));
  map.fitBounds(box, { padding: 40, duration: 0 });
  await new Promise(r => { map.once('idle', r); setTimeout(r, 4000); });
  const res = state.result;
  $('report').innerHTML = `<div><h2>Signage languages for LEED v5</h2><p class="meta">Accessibility and Inclusion credit. ${new Date().toLocaleDateString('en-US', { dateStyle: 'long' })}</p></div>
    <p><b>Catchment:</b> ${esc(catchmentText())}. ${countText()}, ${fmt(res.total)} people aged 5 and over.</p>
    <img alt="Map of the catchment" src="${map.getCanvas().toDataURL('image/jpeg', 0.92)}">
    <div class="verdict">${verdict(res)}</div><div class="cols">${donut(res)}${table(res)}</div>
    <p><b>Areas:</b> ${state.selected.map(f => areaName(f.properties.id)).join(', ')}</p><div class="meta">${$('method').innerHTML}</div>`;
  await $('report').querySelector('img').decode();
  window.print();
}

function csvText() {
  // A leading quote mark stops spreadsheets running searched text as a formula
  const q = v => `"${String(v).replace(/^(?=[=+\-@\t])/, "'").replace(/"/g, '""')}"`;
  const res = state.result, out = [['Catchment', catchmentText()], ['Areas', countText()], ['People aged 5+', res.total], ['Source', SOURCE], [],
    ['Language spoken at home', 'People', 'Margin of error (90%)', 'Share %', 'Share margin (points)', 'More than 5%'],
    ...res.rows.map(x => [x.lang.name, x.n, Math.round(x.moe), (x.p * 100).toFixed(3), (x.pMoe * 100).toFixed(3), x.over ? 'Yes' : 'No']), [],
    [state.unit === 'zip' ? 'ZIP code' : 'Census tract GEOID', 'People aged 5+', ...LANGS.map(l => l.name)],
    ...state.selected.map(({ properties: p }) => [p.id, p.n, ...p.e])];
  return '\ufeff' + out.map(r => r.map(q).join(',')).join('\r\n');
}
function downloadCSV() {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csvText()], { type: 'text/csv' })); a.download = 'signage-languages.csv'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- Site and controls ----------
const pin = new maplibregl.Marker({ element: Object.assign(document.createElement('div'), { className: 'pin' }), draggable: true });
pin.on('drag', () => { const p = pin.getLngLat(); map.getSource('catchment')?.setData(turf.circle([p.lng, p.lat], state.radius, { units: 'miles', steps: 96 })); });
pin.on('dragend', () => { const p = pin.getLngLat(); setSite([p.lng, p.lat], `${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}`, false); });

function fit() {
  const shape = catchment();
  // Frame the whole areas that are counted, not only the circle
  if (shape) map.fitBounds(turf.bbox(turf.featureCollection([shape, ...state.selected])), { padding: 50, duration: 900, maxZoom: 15 });
  else if (state.site) map.flyTo({ center: state.site, zoom: 12, duration: 900 });
}
function setSite(pt, label, move = true) {
  state.site = pt; state.label = label;
  if (state.mode === 'radius') state.overrides.clear();
  $('q').value = label;
  pin.setLngLat(pt).addTo(map);
  update().then(() => { if (move) fit(); });
}
function setMode(mode) {
  state.mode = mode; state.overrides.clear();
  if (mode === 'draw') state.drawn = null;
  arm(mode === 'draw');
  update().then(() => { if (mode === 'radius' && state.mode === mode) fit(); });
}
document.querySelectorAll('[name=mode]').forEach(r => r.addEventListener('change', () => setMode(r.value)));
document.querySelectorAll('[name=unit]').forEach(r => r.addEventListener('change', () => { state.unit = r.value; state.overrides.clear(); update(); loadView(); }));
$('redraw').onclick = () => setMode('draw');

let timer;
function setRadius(v, from) {
  if (!Number.isFinite(v) || v <= 0) return;
  state.radius = Math.min(25, Math.max(0.25, v));
  if (from !== 'n') $('radius-n').value = state.radius;
  if (from !== 'r') $('radius').value = state.radius;
  if (!state.site) return;
  state.overrides.clear();
  map.getSource('catchment')?.setData(catchment());
  clearTimeout(timer); timer = setTimeout(update, 80);
}
$('radius').addEventListener('input', e => setRadius(+e.target.value, 'r'));
$('radius').addEventListener('change', () => { clearTimeout(timer); update().then(fit); });
$('radius-n').addEventListener('input', e => setRadius(parseFloat(e.target.value), 'n'));
$('radius-n').addEventListener('change', e => { e.target.value = state.radius; clearTimeout(timer); update().then(fit); });

// Freehand outline
let drawing = null, armed = false;
function arm(on) { armed = on; $('map').classList.toggle('drawing', on); map.dragPan[on ? 'disable' : 'enable'](); map.boxZoom[on ? 'disable' : 'enable'](); map.touchZoomRotate[on ? 'disable' : 'enable'](); map.touchZoomRotate.disableRotation(); }
const canvas = map.getCanvasContainer();
const at = e => { const b = canvas.getBoundingClientRect(); return map.unproject([e.clientX - b.left, e.clientY - b.top]).toArray(); };
canvas.addEventListener('pointerdown', e => { if (!armed || !e.isPrimary || e.button) return; drawing = [at(e)]; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointermove', e => { if (!drawing) return; drawing.push(at(e)); map.getSource('catchment').setData(turf.lineString(drawing)); });
canvas.addEventListener('pointercancel', () => { if (drawing) { drawing = null; map.getSource('catchment').setData(empty()); } });
let drewAt = 0;
canvas.addEventListener('pointerup', () => {
  if (!drawing) return;
  const pts = drawing; drawing = null;
  let shape = null;
  if (pts.length > 3) {
    // unkink splits a self-crossing outline; keep the largest piece
    const line = turf.simplify(turf.polygon([[...pts, pts[0]]]), { tolerance: 360 / 512 / 2 ** map.getZoom() });
    shape = turf.unkinkPolygon(line).features.reduce((a, b) => turf.area(b) > turf.area(a) ? b : a);
  }
  if (!shape || turf.area(shape) < 1e4) { map.getSource('catchment').setData(empty()); note('That shape is too small. Press and drag to outline an area.'); return; }
  const b = turf.bbox(shape);
  if (b[2] - b[0] > 2.5 || b[3] - b[1] > 2.5) { map.getSource('catchment').setData(empty()); note('That shape is too large. Zoom in and outline a smaller area.'); return; }
  drewAt = Date.now(); state.drawn = shape; state.overrides.clear(); arm(false); update();
});

// Click to toggle, hover for detail
const under = e => map.getLayer('area-fill') && map.queryRenderedFeatures(e.point, { layers: ['area-fill'] })[0]?.properties.id;
map.on('click', e => {
  if (armed || Date.now() - drewAt < 400) return;
  if (state.mode === 'radius' && !state.site) { setSite(e.lngLat.toArray(), `${e.lngLat.lat.toFixed(4)}, ${e.lngLat.lng.toFixed(4)}`); return; }
  const id = under(e);
  if (id) toggle(id);
  else if (state.mode === 'pick' && map.getZoom() < 7.5) note('Zoom in to see areas you can pick.');
});
map.on('mousemove', e => {
  const f = !armed && store[state.unit].get(under(e)), tip = $('tip');
  tip.hidden = !f;
  if (!armed) map.getCanvas().style.cursor = f ? 'pointer' : '';
  if (!f) return;
  const p = f.properties, top = p.n ? RING.map(i => ({ i, v: p.e[i] / p.n })).filter(x => x.v > 0).sort((a, b) => b.v - a.v).slice(0, 4) : [];
  tip.innerHTML = `<b>${state.unit === 'zip' ? 'ZIP' : 'Tract'} ${areaName(p.id)}</b><div><span>People aged 5+</span><span>${fmt(p.n)}</span></div>${
    top.map(x => `<div><span><span class="sw" style="background:${LANGS[x.i].color};display:inline-block;margin:0 6px 0 0"></span>${esc(LANGS[x.i].short ?? LANGS[x.i].name)}</span><span>${pct(x.v)}</span></div>`).join('')}`;
  const w = $('map-wrap').clientWidth, h = $('map-wrap').clientHeight;
  tip.style.left = (e.point.x + 250 > w ? e.point.x - 244 : e.point.x + 14) + 'px';
  tip.style.top = Math.min(e.point.y + 14, h - tip.offsetHeight - 8) + 'px';
});
map.on('mouseout', () => { $('tip').hidden = true; });

// ---------- Search ----------
let hits = [], active = -1, seq = 0, wait;
function jsonp(url) {
  return new Promise((ok, no) => {
    const cb = `cb${Date.now()}${Math.floor(Math.random() * 1e6)}`, s = document.createElement('script');
    const end = f => v => { clearTimeout(t); s.remove(); window[cb] = () => {}; f(v); };
    const t = setTimeout(end(no), 8000);
    window[cb] = end(ok); s.onerror = end(no); s.src = `${url}&format=jsonp&callback=${cb}`; document.head.append(s);
  });
}
// The Census geocoder knows US street addresses best but does not allow fetch from other sites, hence jsonp
const census = async q => (await jsonp(`https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?benchmark=Public_AR_Current&address=${encodeURIComponent(q)}`))
  .result.addressMatches.slice(0, 3).map(m => ({ name: m.matchedAddress, sub: 'Street address', pt: [m.coordinates.x, m.coordinates.y] }));
const photon = async q => (await getJSON(`https://photon.komoot.io/api/?limit=8&lang=en&bbox=-179,17,-65,72&q=${encodeURIComponent(q)}`)).features
  .filter(f => ['US', 'PR'].includes(f.properties.countrycode)).slice(0, 5).map(({ properties: p, geometry: g }) => {
    const street = [p.housenumber, p.street].filter(Boolean).join(' '), name = p.name || street;
    return { name, sub: [p.name && street, p.city, p.state].filter(x => x && x !== name).join(', '), pt: g.coordinates };
  });

async function search(q) {
  const me = ++seq;
  let found = [], errors = 0, tries = 0, msg = '';
  if (/^\d{5}$/.test(q)) {
    try { const c = (await zipIndex())[q]; if (c) found = [{ name: q, sub: 'ZIP code', pt: c, zip: q }]; else msg = `${q} has no Census ZIP area. It may be for PO boxes only. Try an address instead.`; }
    catch { msg = 'Search did not load. Try again.'; }
  } else {
    const jobs = [photon(q), ...(/^\d+\s+\S+/.test(q) ? [census(q)] : [])];
    tries = jobs.length;
    const [p, c] = await Promise.all(jobs.map(j => j.catch(() => { errors++; return []; })));
    found = [...(c ?? []), ...p];
    if (!found.length) msg = errors === tries ? 'Address search is not responding. Try again, or click the map to place your site.' : 'No match in the US. Try adding a city and state.';
  }
  if (me !== seq) return;
  hits = found; active = found.length ? 0 : -1;
  $('search-msg').hidden = !msg; $('search-msg').textContent = msg;
  drawHits();
}
function drawHits() {
  $('hits').hidden = !hits.length; $('q').setAttribute('aria-expanded', String(!!hits.length));
  $('hits').innerHTML = hits.map((h, i) => `<li id="hit-${i}" role="option" data-n="${i}" aria-selected="${i === active}">${esc(h.name)}<small>${esc(h.sub)}</small></li>`).join('');
  active >= 0 ? $('q').setAttribute('aria-activedescendant', `hit-${active}`) : $('q').removeAttribute('aria-activedescendant');
}
function closeHits() { seq++; clearTimeout(wait); hits = []; active = -1; drawHits(); }
async function choose(h) {
  closeHits();
  const label = h.zip ? `ZIP ${h.zip}` : [h.name, h.sub !== 'Street address' && h.sub].filter(Boolean).join(', ');
  if (h.zip && state.mode === 'pick') {
    try { await loadCells([...h.pt, ...h.pt], state.unit); } catch { failed(); return; }
    if (state.unit === 'zip') state.overrides.set(h.zip, true);
  }
  setSite(h.pt, label);
}
$('q').addEventListener('input', e => {
  clearTimeout(wait); seq++; $('search-msg').hidden = true;
  const q = e.target.value.trim();
  if (q.length < 3 || /^\d{1,4}$/.test(q)) { closeHits(); return; }
  wait = setTimeout(() => search(q), 300);
});
$('q').addEventListener('keydown', async e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (!hits.length) return; e.preventDefault(); active = (active + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length; drawHits(); $(`hit-${active}`).scrollIntoView({ block: 'nearest' }); }
  else if (e.key === 'Escape') closeHits();
  else if (e.key === 'Enter') {
    e.preventDefault(); clearTimeout(wait);
    if (!hits.length && e.target.value.trim().length > 2) await search(e.target.value.trim());
    if (hits.length) choose(hits[active]);
  }
});
$('q').addEventListener('focus', e => e.target.select());
$('q').addEventListener('blur', () => setTimeout(closeHits, 150));
$('hits').addEventListener('mousedown', e => { e.preventDefault(); const li = e.target.closest('li'); if (li) choose(hits[+li.dataset.n]); });

renderResults();
window.leedTool = { state, map, csvText };
