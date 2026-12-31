import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultProject, type CutSettingsPatch, type Part, type Project, type StockSheet } from './types';
import { cutList, nest, type NestingResult, type Sheet } from './nesting';
import { cutSettingsFor, cutSize, defaultCutSettings, mergeCutSettings, setCutSettings, setPartBand, setStock, clearCutSettings, validateCutSettings, validateProjectCut } from './cutSettings';
import { cutRows } from './cutRows';
import { cutTotals, misfits, splitPart } from './cutReport';
import { applyProfile, createProfile, defaultLibrary, deleteProfile, duplicateProfile, findProfile, parseLibrary, profileModified, renameProfile } from './cutProfiles';
import { dxf, gcode, gcodeWarnings, piecesCsv, placedPiece } from './export';
import { budget } from './budget';
import { parseMcad, serializeMcad, McadError } from './mcad';

const EPS = 1e-4;
const settings = (p: CutSettingsPatch = {}) => mergeCutSettings(defaultCutSettings(), p);
const part = (id: string, size: [number, number, number], extra: Partial<Part> = {}): Part => ({ id, name: id, size, position: [0, 0, 0], material: 'mel18', ...extra });
const withParts = (parts: Part[], cut: CutSettingsPatch = {}, sheets?: StockSheet[]): Project => {
  const p = defaultProject();
  p.parts = parts;
  if (Object.keys(cut).length) setCutSettings(p, cut);
  if (sheets) setStock(p, 'mel18', sheets);
  return p;
};

function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/**
 * Comprobador independiente del motor: ejecuta los cortes EN ORDEN sobre la plancha real, como lo haría la sierra. Cada corte debe atravesar
 * de lado a lado un único trozo; al final cada pieza debe ser exactamente uno de los trozos. Devuelve las etapas usadas y los trozos sobrantes.
 */
function saw(sheet: Sheet) {
  const { kerf: k, material: { sheetW: W, sheetH: H } } = sheet;
  interface Panel { x0: number; y0: number; x1: number; y1: number; stage: number; dir?: string }
  let panels: Panel[] = [{ x0: 0, y0: 0, x1: W, y1: H, stage: 0 }];
  let stages = 0;
  sheet.cuts.forEach((c, i) => {
    assert.equal(c.n, i + 1);
    const v = c.orientation === 'v';
    const to = c.trim ? c.to : c.to - k; // los cortes interiores se anotan con el kerf del vecino incluido
    const hit = panels.filter((p) => {
      const [a0, a1, b0, b1] = v ? [p.y0, p.y1, p.x0, p.x1] : [p.x0, p.x1, p.y0, p.y1];
      return Math.abs(a0 - c.from) < EPS && Math.abs(a1 - to) < EPS && c.pos - k / 2 > b0 - k - EPS && c.pos - k / 2 < b1 + EPS && c.pos + k / 2 > b0 - EPS;
    });
    assert.equal(hit.length, 1, `el corte ${c.n} (${c.orientation} en ${c.pos}, ${c.from}–${c.to}) debe atravesar entero un único trozo, no ${hit.length}`);
    const p = hit[0];
    const stage = c.trim ? 0 : p.dir === c.orientation ? p.stage : p.stage + 1;
    stages = Math.max(stages, stage);
    const dir = c.trim ? undefined : c.orientation;
    const lo = c.pos - k / 2, hi = c.pos + k / 2;
    const parts: Panel[] = v ? [{ ...p, x1: lo, stage, dir }, { ...p, x0: hi, stage, dir }] : [{ ...p, y1: lo, stage, dir }, { ...p, y0: hi, stage, dir }];
    panels = panels.filter((x) => x !== p).concat(parts.filter((x) => x.x1 - x.x0 > EPS && x.y1 - x.y0 > EPS));
  });
  for (const pl of sheet.placements) {
    const mine = panels.filter((p) => Math.abs(p.x0 - pl.x) < EPS && Math.abs(p.y0 - pl.y) < EPS && Math.abs(p.x1 - pl.x - pl.w) < EPS && Math.abs(p.y1 - pl.y - pl.h) < EPS);
    assert.equal(mine.length, 1, `${pl.name} debe quedar suelta y a medida tras los cortes`);
    panels = panels.filter((p) => p !== mine[0]);
  }
  return { stages, rest: panels };
}

/** Propiedades que debe cumplir cualquier distribución. */
function check(project: Project, r: NestingResult) {
  const seen = new Set<string>();
  const used = new Map<string, number>();
  for (const s of r.sheets) {
    const { x: ux, y: uy, w: uw, h: uh } = s.usable;
    const cfg = cutSettingsFor(project, s.material.id);
    for (const [i, a] of s.placements.entries()) {
      assert.ok(!seen.has(a.partId), 'una pieza se ubica una sola vez'); seen.add(a.partId);
      assert.ok(a.x >= ux - EPS && a.y >= uy - EPS && a.x + a.w <= ux + uw + EPS && a.y + a.h <= uy + uh + EPS, `${a.name} fuera del área útil`);
      const c = cutSize(project.parts.find((p) => p.id === a.partId)!, cfg);
      const [l, w] = a.rotated ? [a.h, a.w] : [a.w, a.h];
      assert.ok(Math.abs(l - c.cutLength) < EPS && Math.abs(w - c.cutWidth) < EPS, `${a.name} ocupa su medida de corte`);
      for (const b of s.placements.slice(i + 1)) {
        const gx = Math.max(a.x - b.x - b.w, b.x - a.x - a.w), gy = Math.max(a.y - b.y - b.h, b.y - a.y - a.h);
        assert.ok(Math.max(gx, gy) >= s.kerf - EPS, `${a.name} y ${b.name} a menos de un corte de sierra (${Math.max(gx, gy)})`);
      }
    }
    const { stages, rest } = saw(s);
    if (cfg.maxStages) assert.ok(stages <= cfg.maxStages, `${stages} etapas > ${cfg.maxStages}`);
    // los sobrantes declarados son trozos reales que quedan en la mesa
    for (const o of s.offcuts) assert.ok(rest.some((p) => Math.abs(p.x0 - o.x) < EPS && Math.abs(p.y0 - o.y) < EPS && Math.abs(p.x1 - p.x0 - o.w) < EPS && Math.abs(p.y1 - p.y0 - o.h) < EPS), 'sobrante inexistente');
    const L = s.loss;
    assert.ok(Math.abs(L.board - L.pieces - L.trim - L.saw - L.useful - L.waste) < 1e-6, 'las pérdidas suman la plancha');
    if (s.stock) used.set(s.stock.id, (used.get(s.stock.id) ?? 0) + 1);
  }
  const parts = project.parts.filter((p) => !project.materials.find((m) => m.id === p.material)?.purchased);
  assert.equal(seen.size + r.unplaced.length, parts.length, 'no se pierde ninguna pieza');
  for (const m of Object.values(project.cut?.materials ?? {})) for (const x of m.sheets ?? []) {
    const max = x.qty ?? (x.offcut ? 1 : Infinity);
    assert.ok((used.get(x.id) ?? 0) <= max, `se usaron más planchas ${x.id} que las disponibles`);
  }
}

test('propiedades del empaquetado con ajustes al azar: sin solapes, un kerf entre piezas, dentro del área útil, guillotina ejecutable, etapas y cantidades', () => {
  for (let seed = 0; seed < 220; seed++) {
    const r = rng(seed);
    const pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)];
    const p = defaultProject();
    p.kerf = pick([0, 2.8, 3, 3.2, 4, 6]);
    const side = () => pick([0, 0, 5, 10, 12.5]);
    setCutSettings(p, {
      trim: { left: side(), right: side(), top: side(), bottom: side() }, trimKerf: { left: r() < 0.5, right: r() < 0.5, top: r() < 0.5, bottom: r() < 0.5 },
      oversize: pick([0, 0, 1, -0.5]), discountEdge: r() < 0.7, edgeThickness: pick([0.45, 1, 2]), respectGrain: r() < 0.7, allowRotate: r() < 0.7,
      firstCut: pick(['auto', 'largo', 'ancho'] as const), maxStages: pick([0, 2, 3, 4]), objective: pick(['planchas', 'sobrante', 'cortes'] as const),
    });
    if (r() < 0.3) setCutSettings(p, { kerf: 4.4, trim: { left: 20 } }, 'mel18');
    if (r() < 0.7) setStock(p, 'mel18', [
      { id: 'a', w: 2440, h: 1830, qty: pick([undefined, 1, 3]) }, { id: 'b', w: 1220, h: 2440, qty: pick([undefined, 2]), grainShort: r() < 0.3 },
      { id: 'r1', w: 900, h: 620, offcut: true }, { id: 'r2', w: 300, h: 1500, offcut: true, qty: 2 },
    ]);
    if (r() < 0.3) setStock(p, 'mdf3', [{ id: 'm1', w: 700, h: 700, offcut: true }]);
    const n = 1 + Math.floor(r() * 40);
    for (let i = 0; i < n; i++) {
      const m = pick(p.materials);
      const q = part(`q${i}`, [20 + Math.round(r() * 13000) / 10, m.thickness, 20 + Math.round(r() * 7000) / 10], { material: m.id, edges: { largo: pick([0, 1, 2] as const), ancho: pick([0, 1, 2] as const) } });
      if (r() < 0.2) q.edgeBand = pick([1, 2, 0.45]);
      if (r() < 0.2) q.grain = pick(['largo', 'ancho', 'libre'] as const);
      p.parts.push(q);
    }
    p.materials[0].grain = r() < 0.6;
    try { check(p, nest(p)); } catch (e) { (e as Error).message = `semilla ${seed}: ${(e as Error).message}`; throw e; }
  }
});

test('refilado: resta área útil, suma la sierra solo si el lado lo pide, y sus cortes van primero', () => {
  const p = withParts([part('a', [500, 18, 300])], { trim: { left: 10, right: 5, top: 8, bottom: 0 }, trimKerf: { left: true, right: false, top: true, bottom: true } });
  const s = nest(p).sheets[0];
  assert.deepEqual(s.usable, { x: 13, y: 11, w: 2400 - 13 - 5, h: 1200 - 11 });
  assert.deepEqual([s.placements[0].x, s.placements[0].y], [13, 11]);
  assert.deepEqual(s.cuts.map((c) => !!c.trim), [true, true, true, false, false]);
  // una pieza que calza justo en el largo sin refilado deja de caber
  const q = withParts([part('a', [2400, 18, 300])]);
  assert.equal(nest(q).unplaced.length, 0);
  setCutSettings(q, { trim: { left: 10 } });
  assert.equal(nest(q).unplaced.length, 1);
});

test('el grosor de sierra se descuenta en cada corte: tres piezas de 800 no salen de 2400 con sierra de 3 mm', () => {
  const three = () => ['a', 'b', 'c'].map((id) => part(id, [1200, 18, 800], { grain: 'ancho' }));
  const p = withParts(three());
  p.kerf = 0;
  assert.equal(nest(p).sheets.length, 1);
  p.kerf = 3;
  assert.equal(nest(p).sheets.length, 2);
});

test('medida terminada y de corte: descuenta los cantos, admite espesor por pieza y por canto, y se puede desactivar', () => {
  const base = part('a', [700, 18, 400], { edges: { largo: 2, ancho: 1 } });
  const on = settings({ discountEdge: true, edgeThickness: 0.45 });
  let c = cutSize(base, on);
  assert.deepEqual([c.finishedLength, c.finishedWidth, c.cutLength, c.cutWidth], [700, 400, 699.55, 399.1]);
  c = cutSize({ ...base, edgeBand: 2 }, on);
  assert.deepEqual([c.cutLength, c.cutWidth], [698, 396]);
  c = cutSize({ ...base, edgeBand: { l1: 2, l2: 0.45, a2: 1 } }, on);
  assert.deepEqual([c.cutLength, c.cutWidth], [699, 397.55]);
  assert.deepEqual(c.delta, { u0: 0, u1: 1, v0: 2, v1: 0.45 });
  c = cutSize({ ...base, edgeBand: 2 }, settings());
  assert.deepEqual([c.cutLength, c.cutWidth], [700, 400], 'sin descuento, corte = terminada');
  c = cutSize(base, settings({ oversize: 1, discountEdge: true }));
  assert.deepEqual([c.cutLength, c.cutWidth], [700.55, 400.1]);
  assert.deepEqual(base, part('a', [700, 18, 400], { edges: { largo: 2, ancho: 1 } }), 'es pura');
  // por canto actualiza `edges`; si después se cambia la cantidad de cantos, el espesor por canto deja de mandar
  const q = part('b', [700, 18, 400]);
  setPartBand(q, { l2: 1, a1: 2, a2: 2 });
  assert.deepEqual(q.edges, { largo: 1, ancho: 2 });
  q.edges = { largo: 2, ancho: 0 };
  assert.deepEqual([cutSize(q, on).cutLength, cutSize(q, on).cutWidth], [700, 398]);
  assert.throws(() => setPartBand(q, -1), /espesor/);
});

test('muescas, huecos y rebajes quedan en su sitio de la pieza terminada', () => {
  const p = withParts([part('a', [600, 18, 400], { edges: { largo: 2, ancho: 2 }, edgeBand: 2, shape: { notch: { w: 100, h: 50, corner: 0 }, holes: [{ x: 200, y: 150, w: 80, h: 40 }] }, rebates: [{ edge: 0, width: 10, depth: 8 }] })], { discountEdge: true });
  const s = nest(p).sheets[0], pl = s.placements[0];
  assert.deepEqual([pl.w, pl.h], [596, 396]);
  const q = placedPiece(p.parts[0], pl, s.material.sheetH);
  const xs = q.outer.map((a) => a[0]), top = s.material.sheetH;
  assert.equal(Math.max(...xs) - Math.min(...xs), 596);
  assert.ok(q.outer.some(([x, y]) => x === 98 && y === top), 'la muesca de 100 mide 98 en la pieza de corte');
  assert.deepEqual(q.holes[0][0], [198, top - 148]);
  assert.equal(q.rebates[0].width, 8);
  // todo lo que se exporta usa la medida de corte
  assert.match(dxf(p, nest(p)), /a 596x396/);
  assert.match(piecesCsv(p, nest(p)), /"596";"396";"2";"2"/);
  assert.match(gcode(p, nest(p)), /X599\.000/); // 596 + radio de la fresa
  assert.equal(gcodeWarnings(nest(withParts([part('a', [100, 18, 100]), part('b', [100, 18, 100])])), 6).length, 1);
});

test('veta y giro por pieza', () => {
  const rot = (extra: Partial<Part>, cut: CutSettingsPatch = {}, size: [number, number, number] = [1000, 18, 300]) => nest(withParts([part('a', size, extra)], cut)).sheets[0]?.placements[0].rotated;
  assert.equal(rot({}), false);
  assert.equal(rot({ grain: 'ancho' }), true);
  assert.equal(nest(withParts([part('a', [2000, 18, 300], { grain: 'ancho' })])).unplaced.length, 1);
  assert.equal(rot({ grain: 'libre' }, {}, [1100, 18, 300]) !== undefined, true);
  // plancha parada (la veta corre por su lado largo, que está en Y): la pieza con veta a lo largo se gira
  const p = withParts([part('a', [1000, 18, 300])], {}, [{ id: 'x', w: 1830, h: 2440 }]);
  assert.equal(nest(p).sheets[0].placements[0].rotated, true);
  setStock(p, 'mel18', [{ id: 'x', w: 1830, h: 2440, grainShort: true }]);
  assert.equal(nest(p).sheets[0].placements[0].rotated, false);
  // sin respetar veta, el ajuste de giro manda
  const wide: [number, number, number] = [1250, 18, 1150];
  assert.equal(nest(withParts([part('a', wide), part('b', wide)], { respectGrain: false, allowRotate: false })).sheets.flatMap((s) => s.placements).some((x) => x.rotated), false);
});

test('primer corte y objetivos', () => {
  const parts = Array.from({ length: 9 }, (_, i) => part(`p${i}`, [500 + i * 30, 18, 250 + i * 10]));
  for (const [firstCut, orientation] of [['largo', 'h'], ['ancho', 'v']] as const) {
    for (const s of nest(withParts(parts, { firstCut })).sheets) assert.equal(s.cuts[0].orientation, orientation);
  }
  const by = (objective: 'planchas' | 'sobrante' | 'cortes') => nest(withParts(parts, { objective }));
  const cuts = (r: NestingResult) => cutTotals(r).total.cuts;
  const big = (r: NestingResult) => Math.max(...r.sheets.flatMap((s) => s.offcuts.map((o) => o.w * o.h)));
  assert.ok(cuts(by('cortes')) <= cuts(by('planchas')));
  assert.ok(big(by('sobrante')) >= big(by('planchas')));
  assert.equal(new Set((['planchas', 'sobrante', 'cortes'] as const).map((o) => by(o).sheets.length)).size, 1, 'ningún objetivo gasta más planchas');
});

test('planchas de varias medidas, cantidades y retazos primero', () => {
  const p = withParts([part('a', [2000, 18, 500]), part('b', [600, 18, 300])], {}, [
    { id: 'g', w: 2440, h: 1830, price: 50 }, { id: 'c', w: 2440, h: 1220, price: 30 }, { id: 'r', w: 700, h: 400, offcut: true },
  ]);
  let r = nest(p);
  assert.deepEqual(r.sheets.map((s) => [s.stock!.id, s.placements.map((x) => x.partId)]), [['r', ['b']], ['c', ['a']]]);
  assert.equal(budget(p, r).total, 30, 'el retazo no se cobra');
  // retazos sin planchas definidas: se completan con la medida de la ficha
  setStock(p, 'mel18', [{ id: 'r', w: 700, h: 400, offcut: true }]);
  r = nest(p);
  assert.deepEqual(r.sheets.map((s) => s.stock?.id), ['r', undefined]);
  // cantidad agotada
  setStock(p, 'mel18', [{ id: 'c', w: 2440, h: 600, qty: 1 }]);
  r = nest(p);
  assert.equal(r.unplaced.length, 1);
  assert.equal(misfits(p, r)[0].reason, 'cantidad');
  assert.match(r.warnings[0], /no quedan planchas/);
  setStock(p, 'mel18', null);
  assert.equal(p.cut, undefined, 'sin ajustes no queda rastro en el proyecto');
});

test('zócalo de 5830×120: se avisa y se propone dividirlo, y dividir conserva cantos y posición', () => {
  const p = withParts([part('z', [5830, 120, 18], { name: 'zócalo', position: [100, 0, 50], group: 'Cocina', edges: { largo: 1, ancho: 2 } })]);
  const before = JSON.stringify(p);
  const [m] = misfits(p, nest(p));
  assert.equal(m.reason, 'medida');
  assert.deepEqual(m.options.map((o) => o.segments), [[1944, 1943, 1943], [2400, 2400, 1030]]);
  assert.equal(JSON.stringify(p), before, 'proponer no cambia nada');
  const out = splitPart(p, 'z', 'largo', m.options[0].segments);
  assert.deepEqual(out.map((x) => x.position[0]), [100, 2044, 3987]);
  assert.deepEqual(out.map((x) => x.edges), [{ largo: 1, ancho: 1 }, { largo: 1, ancho: 0 }, { largo: 1, ancho: 1 }]);
  assert.equal(new Set(p.parts.map((x) => x.id)).size, 3);
  assert.equal(nest(p).unplaced.length, 0);
  assert.throws(() => splitPart(p, 'z', 'largo', [10, 20]), /sumar/);
  // un tramo más corto que el ancho gira su sistema de cantos
  const q = withParts([part('t', [1000, 18, 400], { edges: { largo: 2, ancho: 0 }, rebates: [{ edge: 0, width: 5, depth: 5 }] })]);
  const [s1, s2] = splitPart(q, 't', 'largo', [300, 700]);
  assert.deepEqual([s1.edges, s1.rebates![0].edge, s1.grain], [{ largo: 0, ancho: 2 }, 3, 'ancho']);
  assert.deepEqual([s2.edges, s2.rebates![0].edge, s2.grain], [{ largo: 2, ancho: 0 }, 0, undefined]);
  // solo cabe girada
  const g = withParts([part('g', [1100, 18, 1000], { grain: 'ancho' })], {}, [{ id: 'x', w: 1150, h: 1050 }]);
  assert.equal(misfits(g, nest(g))[0].reason, 'veta');
});

test('tramos propuestos caben siempre en la plancha con los ajustes dados', () => {
  for (let seed = 0; seed < 60; seed++) {
    const r = rng(seed);
    const p = withParts([part('z', [2500 + Math.round(r() * 60000) / 10, 60 + Math.round(r() * 1000), 18], { edges: { largo: 1, ancho: 1 } })],
      { trim: { left: 10, right: r() * 20 }, discountEdge: r() < 0.5, oversize: r() < 0.5 ? 2 : 0 });
    for (const [i, o] of misfits(p, nest(p))[0].options.entries()) {
      const q = structuredClone(p);
      splitPart(q, 'z', o.along, o.segments);
      assert.equal(nest(q).unplaced.length, 0, `semilla ${seed}, opción ${i}: ${o.segments}`);
    }
  }
});

test('sobrescritura por material, limpieza y validación', () => {
  const p = withParts([]);
  setCutSettings(p, { kerf: 3.2, trim: { left: 10 } });
  assert.equal(p.kerf, 3.2, 'el grosor general sigue en project.kerf');
  setCutSettings(p, { trim: { top: 5 } });
  setCutSettings(p, { kerf: 4, trim: { left: 0 } }, 'mdf3');
  assert.deepEqual(cutSettingsFor(p, 'mdf3').trim, { left: 0, right: 0, top: 5, bottom: 0 });
  assert.equal(cutSettingsFor(p, 'mdf3').kerf, 4);
  assert.deepEqual([cutSettingsFor(p, 'mel18').kerf, cutSettingsFor(p, 'mel18').trim.left], [3.2, 10]);
  clearCutSettings(p, 'mdf3');
  clearCutSettings(p);
  assert.equal(p.cut, undefined);
  for (const bad of [{ kerf: -1 }, { trim: { left: -2 } }, { trim: { lado: 1 } }, { maxStages: 1 }, { firstCut: 'x' }, { nada: 1 }, { discountEdge: 1 }]) assert.ok(validateCutSettings(bad), JSON.stringify(bad));
  assert.throws(() => setCutSettings(p, { kerf: 1 }, 'noexiste'), /No existe el material/);
  assert.ok(validateProjectCut({ materials: { a: { sheets: [{ id: 'x', w: 0, h: 1 }] } } }));
});

test('cutRows: terminada y corte, cantos, veta, filtros y agrupación', () => {
  const p = withParts([
    part('a', [700, 18, 400], { group: 'G1', edges: { largo: 2, ancho: 1 }, edgeBand: 1 }), part('b', [700, 18, 400], { group: 'G2', edges: { largo: 2, ancho: 1 }, edgeBand: 1 }),
    part('c', [500, 3, 400], { group: 'G1', material: 'mdf3' }), part('t', [500, 30, 30], { form: 'cylinder' }),
  ], { discountEdge: true });
  const rows = cutRows(p);
  assert.deepEqual(rows.map((r) => r.id), ['a', 'b', 'c']);
  assert.deepEqual(rows[0], { id: 'a', qty: 1, group: 'G1', name: 'a', material: 'mel18', materialName: 'Melamina 18 mm', thickness: 18, finishedLength: 700, finishedWidth: 400, cutLength: 699, cutWidth: 398, grain: 'largo', edges: { l1: 1, l2: 1, a1: 1, a2: 0 }, notes: '' });
  assert.equal(rows[2].grain, 'libre');
  assert.deepEqual(cutRows(p, { group: 'G1', material: 'mel18' }).map((r) => r.id), ['a']);
  const m = cutRows(p, { merge: true });
  assert.deepEqual(m.map((r) => [r.qty, r.name, r.group]), [[2, 'a, b', 'G1, G2'], [1, 'c', 'G1']]);
  assert.deepEqual([cutList(p)[1].cutLength, cutList(p)[1].cutWidth], [699, 398]);
});

test('perfiles: crear, duplicar, renombrar, borrar, aplicar a proyecto o material; biblioteca dañada no rompe', () => {
  const lib = defaultLibrary();
  createProfile(lib, ' Taller  X ', settings({ kerf: 4, trim: { left: 12 } }));
  assert.throws(() => createProfile(lib, 'taller x', settings()), /Ya existe/);
  assert.equal(duplicateProfile(lib, 'Taller X').name, 'Taller X copia');
  assert.equal(duplicateProfile(lib, 'Taller X').name, 'Taller X copia 2');
  renameProfile(lib, 'Taller X copia', 'Taller Y');
  deleteProfile(lib, 'Taller X copia 2');
  assert.throws(() => findProfile(lib, 'Taller X copia 2'), /No existe/);
  const p = withParts([]);
  applyProfile(p, findProfile(lib, 'taller x'));
  assert.deepEqual([p.kerf, p.cut!.profile, cutSettingsFor(p).trim.left], [4, 'Taller X', 12]);
  assert.equal(profileModified(p, lib), false);
  setCutSettings(p, { oversize: 1 });
  assert.equal(profileModified(p, lib), true);
  assert.equal(findProfile(lib, 'Taller X').settings.oversize, 0, 'editar el proyecto no toca el perfil');
  applyProfile(p, findProfile(lib, 'Referencia (confirmar con el taller)'), 'mdf3');
  assert.equal(cutSettingsFor(p, 'mdf3').trim.right, 10);
  assert.deepEqual(parseLibrary(JSON.parse(JSON.stringify(lib))), lib);
  assert.deepEqual(parseLibrary({ profiles: [{ name: 'malo', settings: { kerf: 'x' } }, null], presets: [{ name: 'x', w: -1, h: 2 }] }), { version: 1, profiles: [], presets: [] });
});

test('.mcad: ida y vuelta con ajustes de corte, archivos viejos intactos y ajustes inválidos rechazados', () => {
  const p = withParts([part('a', [700, 18, 400], { edgeBand: { l1: 1 }, grain: 'libre' })], { trim: { left: 10 } }, [{ id: 'x', w: 2440, h: 1830, qty: 2 }]);
  assert.deepEqual(parseMcad(serializeMcad(p)), p);
  const old = defaultProject();
  assert.equal('cut' in parseMcad(JSON.stringify(old)), false);
  assert.throws(() => parseMcad(serializeMcad({ ...old, cut: { settings: { oversize: 'x' } } } as never)), McadError);
});
