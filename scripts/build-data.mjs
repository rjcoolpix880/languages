// Turns Census bulk files into small per-degree map tiles that the site loads on demand.
// Usage: node scripts/build-data.mjs <raw-folder> <zip|tract|detail|age>   (see README for the files needed)
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import * as shapefile from 'shapefile';
import { topology } from 'topojson-server';
import * as turf from '@turf/turf';

const [raw, job] = process.argv.slice(2);
const YEAR = 2024;
const OUT = path.resolve('site/data');
const SHP = {
  zip: ['cb_2020_us_zcta520_500k', '860Z200US', p => p.ZCTA5CE20],
  tract: [`cb_${YEAR}_us_tract_500k`, '1400000US', p => p.GEOID],
};
const PUMA_SHP = 'cb_2020_us_puma20_500k';

const num = s => { const v = Number(s); return s === '' || !Number.isFinite(v) || v < 0 ? null : v; };
const est = n => 1 + (n - 1) * 2;   // column of estimate _00n; its margin of error is the next column

async function readTable(table, prefix) {
  const rows = new Map();
  const rl = readline.createInterface({ input: fs.createReadStream(path.join(raw, `${table}.dat`)) });
  for await (const line of rl) if (line.startsWith(prefix)) {
    const c = line.split('|');
    rows.set(c[0].slice(prefix.length), c);
  }
  return rows;
}

// Which detailed B16001 languages sit inside each C16001 group
export const MEMBERS = {
  french: [6, 9], german: [18, 21], slavic: [27, 30, 33, 36],
  indo: [12, 15, 24, 39, 42, 45, 48, 51, 54, 57, 60, 63],
  asian: [66, 69, 72, 78, 84, 90, 93, 96, 102],
  other: [108, 111, 114, 117, 120, 123, 126],
};
const GROUP_VAR = { french: 6, german: 9, slavic: 12, indo: 15, asian: 30, other: 36 };

async function detail() {
  const nationB = (await readTable('b16001', '0100000US')).values().next().value;
  const nationC = (await readTable('c16001', '0100000US')).values().next().value;
  for (const [g, vars] of Object.entries(MEMBERS)) {
    const sum = vars.reduce((t, v) => t + Number(nationB[est(v)]), 0);
    const want = Number(nationC[est(GROUP_VAR[g])]);
    if (sum !== want) throw new Error(`${g}: detailed languages sum to ${sum}, group is ${want}`);
    console.log(`${g}: ${sum} matches C16001`);
  }
  const pumas = {};
  for (const [id, c] of await readTable('b16001', '795P200US'))
    pumas[id] = Object.fromEntries(Object.entries(MEMBERS).map(([g, vars]) => [g, vars.map(v => num(c[est(v)]) ?? 0)]));
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'pumas.json'), JSON.stringify(pumas));
  console.log(Object.keys(pumas).length, 'PUMAs');
}

const cellsOf = ([w, s, e, n]) => {
  const out = [];
  for (let x = Math.floor(w); x <= Math.floor(e); x++) for (let y = Math.floor(s); y <= Math.floor(n); y++) out.push(`${x}_${y}`);
  return out;
};

async function areas(kind) {
  const [file, prefix, idOf] = SHP[kind];
  const rows = await readTable('c16001', prefix);

  const pumaGrid = new Map();
  const ps = await shapefile.open(path.join(raw, PUMA_SHP + '.shp'), path.join(raw, PUMA_SHP + '.dbf'));
  for (let r; !(r = await ps.read()).done;) {
    const f = { ...r.value, bbox: turf.bbox(r.value) };
    for (const k of cellsOf(f.bbox)) (pumaGrid.get(k) ?? pumaGrid.set(k, []).get(k)).push(f);
  }
  const pumaAt = pt => pumaGrid.get(`${Math.floor(pt[0])}_${Math.floor(pt[1])}`)
    ?.find(f => pt[0] >= f.bbox[0] && pt[0] <= f.bbox[2] && pt[1] >= f.bbox[1] && pt[1] <= f.bbox[3] && turf.booleanPointInPolygon(pt, f));

  const cells = new Map(), index = {};
  let shapes = 0, noData = 0, noPuma = 0, used = 0;
  const src = await shapefile.open(path.join(raw, file + '.shp'), path.join(raw, file + '.dbf'));
  for (let r; !(r = await src.read()).done;) {
    shapes++;
    const g = r.value.geometry, id = idOf(r.value.properties), c = rows.get(id);
    if (!g) continue;
    if (!c) { noData++; continue; }
    used++;
    let big = g;
    if (g.type === 'MultiPolygon') big = { type: 'Polygon', coordinates: g.coordinates.reduce((a, b) => turf.area(turf.polygon(b)) > turf.area(turf.polygon(a)) ? b : a) };
    let pt = turf.centroid(big).geometry.coordinates;
    if (!turf.booleanPointInPolygon(pt, big)) pt = turf.pointOnFeature(big).geometry.coordinates;
    pt = pt.map(v => +v.toFixed(5));
    const puma = pumaAt(pt)?.properties.GEOID20;
    if (!puma) noPuma++;
    const vars = [2, ...Array.from({ length: 12 }, (_, i) => 3 + i * 3)];
    const f = { type: 'Feature', geometry: g, properties: {
      id, n: num(c[est(1)]) ?? 0, m: num(c[est(1) + 1]),
      e: vars.map(v => num(c[est(v)]) ?? 0), o: vars.map(v => num(c[est(v) + 1])), c: pt, p: puma } };
    if (kind === 'zip') index[id] = pt;
    for (const k of cellsOf(turf.bbox(g))) (cells.get(k) ?? cells.set(k, []).get(k)).push(f);
  }
  const dir = path.join(OUT, kind);
  fs.mkdirSync(dir, { recursive: true });
  let bytes = 0, max = 0;
  for (const [k, features] of cells) {
    const s = JSON.stringify(topology({ a: { type: 'FeatureCollection', features } }, 1e4));
    fs.writeFileSync(path.join(dir, k + '.json'), s);
    bytes += s.length; max = Math.max(max, s.length);
  }
  fs.writeFileSync(path.join(OUT, `${kind}-cells.json`), JSON.stringify([...cells.keys()]));
  if (kind === 'zip') fs.writeFileSync(path.join(OUT, 'zip-index.json'), JSON.stringify(index));
  console.log(kind, { shapes, tableRows: rows.size, used, noData, noPuma, cells: cells.size, MB: +(bytes / 1e6).toFixed(1), maxMB: +(max / 1e6).toFixed(2) });
}

// B01001 lists 23 age bands for men (_003 to _025), then the same bands for women (24 later).
// Seven groups: under 5, 5-17, 18-29, 30-44, 45-64, 65-79, 80+
const AGE_BANDS = [[3, 3], [4, 6], [7, 11], [12, 14], [15, 19], [20, 23], [24, 25]];

function ageOf(c) {
  const e = [], o = [];
  for (const [from, to] of AGE_BANDS) {
    let sum = 0, sq = 0, zero = 0;
    for (let v = from; v <= to; v++) for (const col of [est(v), est(v + 24)]) {
      const n = num(c[col]) ?? 0, m = num(c[col + 1]) ?? 0;
      sum += n;
      if (n) sq += m * m; else zero = Math.max(zero, m);
    }
    e.push(sum); o.push(Math.round(Math.sqrt(sq + zero * zero)));
  }
  const n = num(c[est(1)]) ?? 0;
  if (e.reduce((a, b) => a + b, 0) !== n) throw new Error(`${c[0]}: age groups do not add up to the total`);
  return { n, m: num(c[est(1) + 1]), e, o };
}

// Uses the same tiles as the maps, so run it after zip and tract
async function age() {
  fs.writeFileSync(path.join(OUT, 'us-age.json'), JSON.stringify(ageOf((await readTable('b01001', '0100000US')).values().next().value)));
  for (const kind of ['zip', 'tract']) {
    const rows = await readTable('b01001', SHP[kind][1]), dir = path.join(OUT, 'age', kind), seen = new Set();
    fs.mkdirSync(dir, { recursive: true });
    for (const file of fs.readdirSync(path.join(OUT, kind))) {
      const ids = [...fs.readFileSync(path.join(OUT, kind, file), 'utf8').matchAll(/"id":"(\d+)"/g)].map(m => m[1]);
      fs.writeFileSync(path.join(dir, file), JSON.stringify(Object.fromEntries(ids.map(id => {
        if (!rows.has(id)) throw new Error(`No age data for ${kind} ${id}`);
        seen.add(id);
        return [id, ageOf(rows.get(id))];
      }))));
    }
    console.log('age', kind, seen.size, 'areas');
  }
}

await (job === 'detail' ? detail() : job === 'age' ? age() : areas(job));
