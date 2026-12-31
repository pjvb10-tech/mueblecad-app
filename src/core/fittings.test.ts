import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAutoHardware, hardwareCounts } from './budget';
import { patchFittings, slideFor, slideLibrary } from './fittings';
import { addCabinet, buildCabinet, cabinetOrigin, rebuildCabinet, type CabinetOptions } from './furniture';
import { fitToRoom } from './layout';
import { McadError, parseMcad, serializeMcad } from './mcad';
import { cutList } from './nesting';
import { boundsOf } from './solids';
import { defaultProject, type Part, type Project } from './types';
import { validateCabinetOptions } from './validate';

const C: CabinetOptions = { name: 'M', width: 600, height: 700, depth: 560, material: 'mel18', backMaterial: 'mdf3', doorMaterial: 'frente' };
const con = (o: Partial<CabinetOptions>, p: Project = defaultProject()) => { addCabinet(p, { ...C, ...o }); return p; };
const pieza = (p: { parts: Part[] }, n: string) => { const x = p.parts.find((q) => q.name === `M ${n}`); assert.ok(x, n); return x; };

test('la corredera elegida manda en el ancho, el largo y el alto de la caja del cajón', () => {
  const p = con({ drawers: 3, slide: 'lateral' });
  const izq = pieza(p, 'cajón 1 lado izq'), der = pieza(p, 'cajón 1 lado der');
  assert.equal(izq.position[0], 18 + 13); assert.equal(der.position[0] + der.size[0], 600 - 18 - 13);
  assert.equal(izq.size[2], 500, '547 útiles: el largo de 500'); assert.equal(izq.position[2] + 500, 560, 'pegada al frente');
  // propia: 9 mm por lado, solo de 420 y 470, y más aire atrás
  const q = con({ drawers: 3, slideOptions: { side: 9, lengths: [420, 470], rear: 100, bottom: 14, top: 25 } });
  const a = pieza(q, 'cajón 1 lado izq');
  assert.deepEqual([a.position[0], a.size[2]], [27, 420]);
  assert.equal(a.position[1], 18 + 14, 'sobre la base, no sobre el borde del frente');
  const cajas = [1, 2, 3].map((i) => pieza(q, `cajón ${i} lado izq`).size[1]);
  assert.equal(new Set(cajas).size, 1); const c3 = pieza(q, 'cajón 3 lado izq');
  assert.ok(700 - 18 - (c3.position[1] + c3.size[1]) >= 25);
  assert.throws(() => con({ drawers: 1, depth: 240, slide: 'lateral' }), /ninguno de sus largos cabe/);
  assert.throws(() => con({ drawers: 12, slide: 'lateral' }), /No caben 12 cajones/);
});

test('elección del proyecto, del mueble y sin elegir', () => {
  const p = defaultProject(); p.fittings = { slide: 'oculta' };
  assert.equal(slideFor(p)!.side, 5);
  assert.equal(slideFor(p, { slide: 'lateral' })!.side, 13);
  assert.equal(slideFor(p, { slide: '' }), null);
  assert.deepEqual([slideFor(p, { slideOptions: { side: 7 } })!.side, slideFor(p, { slideOptions: { side: 7 } })!.bottom], [7, 15]);
  assert.equal(slideFor(defaultProject()), null);
});

test('la bisagra define cuánto tapa la puerta y sus luces; en el rincón las puertas no se cruzan', () => {
  const p = con({ hinge: 'recta', hingeOptions: { overlay: 14, between: 4, margin: 3 }, doors: 2 });
  const a = pieza(p, 'puerta 1'), b = pieza(p, 'puerta 2');
  assert.equal(a.position[0], 4); assert.equal(b.position[0] - a.position[0] - a.size[0], 4); assert.equal(b.position[0] + b.size[0], 596);
  assert.deepEqual([a.position[1], a.size[1]], [3, 694]);
  assert.throws(() => con({ hingeOptions: { overlay: 25 } }), /recubre 25 mm y el lateral mide 18/);
  const e = con({ kind: 'corner', width: 1000, wingB: 1000, hinge: 'recta' }), x = pieza(e, 'puerta A1'), z = pieza(e, 'puerta B1');
  assert.ok(x.position[0] >= z.position[0] + z.size[0] && z.position[2] >= x.position[2] + x.size[2]);
});

test('zócalo y patas: medidas, cortes y cambio en un mueble que ya existe', () => {
  const p = con({ height: 800, base: { kind: 'zocalo', height: 100, setback: 60, material: 'frente' } }), cuerpo = pieza(p, 'lateral izq');
  assert.deepEqual([cuerpo.position[1], cuerpo.size[1]], [100, 700]);
  const f = pieza(p, 'zócalo frontal');
  assert.deepEqual([f.size, f.position], [[600, 100, 18], [0, 0, 560 - 60 - 18]]);
  assert.equal(pieza(p, 'zócalo retorno izq').size[2] + 18 + 18, 500);
  assert.equal(cutList(p).filter((r) => r.width === 100).reduce((s, r) => s + r.qty, 0), 4, 'entran en los cortes');
  assert.ok(!con({ base: { kind: 'zocalo', height: 100, returns: 'izq', back: false } }).parts.some((x) => /der$|trasero/.test(x.name) && x.name.includes('zócalo')));
  // patas: no entran en las planchas y se cuentan en el presupuesto
  const q = con({ width: 1900, base: { kind: 'patas', height: 120 } }), patas = q.parts.filter((x) => / pata \d/.test(x.name));
  assert.equal(patas.length, 6); assert.ok(patas.every((x) => x.form === 'cylinder' && x.size[1] === 120));
  assert.deepEqual(applyAutoHardware(q).filter((h) => h.model).map((h) => [h.name, h.qty]), [['Pata de 120 mm', 6]]);
  // agregarla a un mueble elevado: la caja no se mueve ni cambia; a uno en el piso, sube
  for (const y of [100, 0]) {
    const r = con({ y }), antes = pieza(r, 'lateral izq');
    rebuildCabinet(r, 'M', { base: { kind: 'zocalo', height: 100 } });
    const l = pieza(r, 'lateral izq');
    assert.deepEqual([l.size, l.position[1], boundsOf(r.parts).min[1]], [antes.size, 100, 0]);
    assert.equal(r.cabinets!.M.height, 800);
    rebuildCabinet(r, 'M', { base: undefined });
    assert.deepEqual([pieza(r, 'lateral izq').size, r.cabinets!.M.height, r.parts.some((x) => x.name.includes('zócalo'))], [antes.size, 700, false]);
  }
  // frente hacia -Z: el zócalo se retranquea desde ese lado
  const e = con({ faceBack: true, base: { kind: 'zocalo', height: 100 } }), fr = Math.min(...e.parts.map((x) => x.position[2]));
  assert.equal(pieza(e, 'zócalo frontal').position[2], fr + 18 + 50);
});

test('holguras: la caja se achica dentro del hueco y no se corre al regenerar ni al acomodar', () => {
  const p = con({ width: 1000, height: 2400, clearance: { left: 10, right: 15, top: 20, back: 5 } });
  const caja = boundsOf(p.parts.filter((x) => !x.name.includes('puerta')));
  assert.deepEqual([caja.min, caja.max], [[10, 0, 5], [985, 2380, 560]]);
  for (let i = 0; i < 3; i++) rebuildCabinet(p, 'M', {});
  assert.deepEqual(cabinetOrigin(p, 'M'), [0, 0, 0]);
  p.room = { width: 1500, depth: 2000, height: 2400 };
  fitToRoom(p, 'right'); assert.equal(boundsOf(p.parts).max[0], 1485);
  fitToRoom(p, 'fill'); assert.deepEqual([boundsOf(p.parts).min[0], boundsOf(p.parts).max[0]], [10, 1485]);
  fitToRoom(p, 'back'); assert.equal(boundsOf(p.parts).min[2], 5);
});

test('sin nada nuevo los muebles salen como siempre', () => {
  const p = con({ drawers: 2 });
  assert.deepEqual([pieza(p, 'cajón 1 lado izq').size, pieza(p, 'cajón 1 lado izq').position], [[18, 296.5, 500], [31, 22, 60]]);
  assert.deepEqual(pieza(con({}), 'puerta 1').size, [596, 696, 18]);
  assert.ok(!('fittings' in p) && !JSON.stringify(p.cabinets).includes('slide'));
});

test('presupuesto: cuenta y nombra el modelo elegido, conserva precios y vuelve atrás', () => {
  const p = con({ drawers: 3 }); con({ name: 'Alto', x: 700, height: 1700, doors: 1 }, p);
  assert.deepEqual(hardwareCounts(p), { hinge: 4, handle: 4, shelfpin: 0, slide: 3 });
  patchFittings(p, { slide: 'lateral', hinge: 'recta', saveHinge: { id: 'recta', counts: [{ upTo: 1000, qty: 2 }, { qty: 5 }] } });
  rebuildCabinet(p, 'M', {});
  applyAutoHardware(p);
  const item = () => p.hardware!.find((h) => h.model === 'slide:lateral:500');
  assert.deepEqual([item()!.name, item()!.qty], ['Corredera lateral genérica de 500 mm (par)', 3]);
  assert.equal(p.hardware!.find((h) => h.model === 'hinge:recta')!.qty, 5);
  assert.equal(p.hardware!.find((h) => h.id === 'corredera')!.qty, 0, 'sin contarla dos veces');
  item()!.price = 9000;
  patchFittings(p, { slide: '', hinge: '' });
  applyAutoHardware(p);
  assert.deepEqual([item()!.qty, item()!.price, p.hardware!.find((h) => h.id === 'corredera')!.qty], [0, 9000, 3]);
  assert.ok(!p.hardware!.some((h) => h.model === 'hinge:recta'));
});

test('biblioteca: crear, cambiar uno incluido, quitar, y no dejar nada a medias', () => {
  const p = con({ drawers: 1 });
  patchFittings(p, { saveSlide: { id: 'taller', name: 'La del taller', type: 'otra', side: 12.7, lengths: [450], load: 35 }, slide: 'taller' });
  assert.deepEqual([slideFor(p)!.side, slideFor(p)!.load, p.fittings!.slides!.length], [12.7, 35, 1]);
  assert.throws(() => patchFittings(p, { removeSlide: 'taller' }), /lo usa el proyecto/);
  patchFittings(p, { saveSlide: { id: 'lateral', side: 12.5 } });
  assert.equal(slideLibrary(p).find((s) => s.id === 'lateral')!.side, 12.5);
  patchFittings(p, { slide: 'lateral', removeSlide: 'lateral' });
  assert.equal(slideFor(p)!.side, 13, 'vuelve el incluido');
  p.cabinets!.M.slide = 'taller';
  assert.throws(() => patchFittings(p, { removeSlide: 'taller' }), /«M»/);
  const antes = JSON.stringify(p);
  for (const mal of [{ slide: 'nada' }, { saveSlide: { id: 'x' } }, { saveSlide: { id: 'x', name: 'X', side: -1 } }, { saveSlide: { id: 'x', name: 'X', lengths: [5] } }, { saveHinge: { id: 'x', name: 'X', counts: [{ qty: 2 }, { qty: 3 }] } }, { saveHinge: { id: 'x', name: 'X', overlay: NaN } }, { minGap: { ceiling: -1 } }, { removeHinge: 'recta' }]) assert.throws(() => patchFittings(p, mal), JSON.stringify(mal));
  assert.equal(JSON.stringify(p), antes);
});

test('.mcad: ida y vuelta, archivos sin nada nuevo y valores inválidos', () => {
  const p = con({ drawers: 2, base: { kind: 'patas', height: 100 }, clearance: { top: 20 }, slideOptions: { side: 9 } });
  patchFittings(p, { saveHinge: { id: 'propia', name: 'Propia', overlay: 15 }, minGap: { wall: 8 } });
  assert.deepEqual(parseMcad(serializeMcad(p)), JSON.parse(JSON.stringify(p)));
  assert.equal(JSON.parse(serializeMcad(p)).version, 1, 'una versión anterior lo abre: el formato no cambia');
  assert.doesNotThrow(() => parseMcad(serializeMcad(con({}))));
  const romper = (f: (x: any) => void) => { const x = JSON.parse(serializeMcad(p)); f(x.project); return JSON.stringify(x); };
  for (const f of [(x: any) => { x.fittings.hinges[0].overlay = '15'; }, (x: any) => { x.fittings.slides = {}; }, (x: any) => { x.cabinets.M.base.height = -5; }, (x: any) => { x.cabinets.M.base.kind = 'ruedas'; }, (x: any) => { x.cabinets.M.clearance.top = 1e9; }, (x: any) => { x.cabinets.M.slideOptions.lengths = [null]; }]) assert.throws(() => parseMcad(romper(f)), McadError);
  // un modelo que ya no existe no impide abrir: el mueble queda como sin elegir
  const q = parseMcad(romper((x) => { x.cabinets.M.slide = 'perdida'; x.cabinets.M.slideOptions = undefined; }));
  assert.equal(slideFor(q, q.cabinets!.M), null);
  assert.match(validateCabinetOptions(q, q.cabinets!.M)!, /Modelo desconocido/);
});

test('validación de las opciones del mueble', () => {
  const p = defaultProject(), v = (o: Partial<CabinetOptions>) => validateCabinetOptions(p, { ...C, ...o });
  assert.equal(v({ base: { kind: 'zocalo', height: 100 }, clearance: { left: 5 }, slide: '', hinge: 'recta' }), null);
  assert.match(v({ base: { kind: 'zocalo', height: 100, material: 'x' } })!, /base\.material/);
  assert.match(v({ slide: 'x' })!, /Hay: lateral, oculta/);
  assert.match(v({ height: 130, base: { kind: 'zocalo', height: 100 } })!, /no dejan alto/);
  assert.match(v({ height: 800, base: { kind: 'zocalo', height: 100 }, rods: [690] })!, /fuera del mueble/);
  assert.throws(() => buildCabinet(p, { ...C, clearance: { left: 400, right: 300 } }), /no dejan espacio/);
});
