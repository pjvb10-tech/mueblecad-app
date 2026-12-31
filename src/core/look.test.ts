import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultProject, type Part, type Vec3 } from './types';
import { buildCabinet, groupOf } from './furniture';
import { cutPiece } from './nesting';
import { boundsOf, partBounds, partCenter, toWorld } from './solids';
import { explodeShifts, findOpenables, frontIds, partway, posePoint, type Openable } from './look';

const drawersOf = (o: Record<string, unknown> = {}) => buildCabinet(defaultProject(), { name: 'Closet', width: 780, height: 460, depth: 580, drawers: 3, backMaterial: 'mdf3', x: 1000, y: 920, z: 2300, ...o } as never);
const part = (name: string, size: Vec3, position: Vec3, mas: Partial<Part> = {}): Part => ({ id: name, name, size, position, material: 'm', ...mas });
/** Caja del mundo de unas piezas con su pose aplicada. */
function posed(parts: Part[], o: Openable, f = 1) {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const p of parts.filter((q) => o.ids.includes(q.id))) for (const x of [0, p.size[0]]) for (const y of [0, p.size[1]]) for (const z of [0, p.size[2]]) {
    const v = posePoint(partway(o.pose, f), toWorld(p, [x, y, z]));
    for (let i = 0; i < 3; i++) { min[i] = Math.min(min[i], v[i]); max[i] = Math.max(max[i], v[i]); }
  }
  return { min, max };
}
/** Gira un mueble completo 90° (o lo que se pida) alrededor del eje vertical, como lo haría un agente: posición y rotY. */
function turned(parts: Part[], deg: number): Part[] {
  const a = (deg * Math.PI) / 180;
  return parts.map((p) => { const c = partCenter(p), q = posePoint({ angle: a, pivot: [0, 0], shift: [0, 0, 0] }, c); return { ...p, rotY: deg, position: q.map((v, i) => v - p.size[i] / 2) as Vec3 }; });
}

for (const faceBack of [false, true]) for (const depth of [400, 580, 900]) {
  test(`generador: caja del cajón pegada al frente y trasero al otro extremo (fondo ${depth}${faceBack ? ', frente espejado' : ''})`, () => {
    const parts = drawersOf({ depth, faceBack }), sgn = faceBack ? -1 : 1;
    for (const n of [1, 2, 3]) {
      const by = (s: string) => partBounds(parts.find((p) => p.name === `Closet cajón ${n} ${s}`)!);
      const f = by('frente'), t = by('trasero'), near = sgn > 0 ? f.min[2] : f.max[2];
      const far = (b: ReturnType<typeof by>) => (sgn > 0 ? b.min[2] : b.max[2]);
      for (const s of ['lado izq', 'lado der', 'fondo']) {
        const b = by(s);
        assert.ok(Math.abs((sgn > 0 ? b.max[2] : b.min[2]) - near) < 1e-6, `${s} toca el frente`);
        assert.ok(Math.abs(far(b) - far(t)) < 1e-6, `${s} termina en el trasero`);
      }
      const back = partBounds(parts.find((p) => p.name === 'Closet fondo')!);
      assert.ok(sgn > 0 ? t.min[2] >= back.max[2] : t.max[2] <= back.min[2], 'no atraviesa el fondo del mueble');
    }
  });
}
test('generador: las medidas de corte de los cajones no cambian', () => {
  const cut = (s: string) => { const c = cutPiece(drawersOf({ depth: 580 }).find((p) => p.name === `Closet cajón 1 ${s}`)!); return [c.length, c.width, c.thickness].map((v) => Math.round(v * 10) / 10); };
  assert.deepEqual(cut('lado izq'), [500, 100, 18]);
  assert.deepEqual(cut('trasero'), [682, 100, 18]);
  assert.deepEqual(cut('fondo'), [718, 500, 3]);
  assert.deepEqual(cut('frente'), [776, 150, 18]);
});

test('cajones: cada uno reúne sus 5 piezas y sale hacia su frente, en +Z y −Z', () => {
  for (const [faceBack, z] of [[false, 1], [true, -1]] as const) {
    const parts = drawersOf({ faceBack }), l = findOpenables(parts);
    assert.deepEqual(l.map((o) => o.label), ['cajón 1', 'cajón 2', 'cajón 3']);
    for (const o of l) {
      assert.equal(o.kind, 'drawer'); assert.equal(o.ids.length, 5); assert.equal(o.frontIds.length, 1);
      assert.deepEqual(o.dir, [0, 0, z]);
      assert.equal(o.pose.shift[2], z * 450); assert.equal(o.pose.shift[0], 0); assert.equal(o.pose.angle, 0);
    }
    assert.ok(l[0].staggered === 1 && l[1].staggered < 1 && l[2].staggered < l[1].staggered, 'los de arriba salen menos');
  }
});

test('cajones guardados con la caja separada del frente y el trasero adelante: se abren enteros hacia el frente', () => {
  const p = [part('C cajón 1 frente', [776, 150, 18], [1022, 922, 2300]), part('C cajón 1 lado izq', [18, 100, 500], [1051, 942, 2385]), part('C cajón 1 trasero', [682, 100, 18], [1069, 942, 2385]), part('C cajón 1 fondo', [718, 3, 500], [1051, 950, 2385])];
  const [o] = findOpenables(p);
  assert.deepEqual(o.dir, [0, 0, -1]); assert.equal(o.ids.length, 4); assert.equal(o.pose.shift[2], -450);
});

test('muebles girados: el movimiento sigue al frente en ±X y en ángulos libres', () => {
  for (const deg of [90, 180, 270, 45]) {
    const a = (deg * Math.PI) / 180, l = findOpenables(turned(drawersOf(), deg));
    assert.equal(l.length, 3);
    for (const o of l) { assert.ok(Math.abs(o.dir[0] - Math.sin(a)) < 1e-6 && Math.abs(o.dir[2] - Math.cos(a)) < 1e-6, `${deg}°: ${o.dir}`); assert.ok(Math.abs(Math.hypot(...o.pose.shift) - 450) < 1e-6); }
    const doors = turned(buildCabinet(defaultProject(), { name: 'B', width: 800, height: 700, depth: 500, doorMaterial: 'frente', doors: 2 }), deg);
    for (const o of findOpenables(doors)) { const b = posed(doors, o), c = [0, 1, 2].map((i) => (b.min[i] + b.max[i]) / 2), body = boundsOf(doors), m = [0, 1, 2].map((i) => (body.min[i] + body.max[i]) / 2); assert.ok((c[0] - m[0]) * o.dir[0] + (c[2] - m[2]) * o.dir[2] > 400, 'abre hacia afuera'); }
  }
  // frente hacia +X sin giro: la pieza ya está dibujada en ese sentido
  const x = [part('M lateral izq', [500, 700, 18], [0, 0, 0]), part('M cajón 1 frente', [18, 200, 600], [500, 0, 0]), part('M cajón 1 lado', [450, 150, 18], [50, 10, 30])];
  assert.deepEqual(findOpenables(x)[0].dir, [1, 0, 0]);
});

test('puertas: de a pares se abren hacia afuera, cada una sin invadir el mueble vecino', () => {
  for (const doors of [1, 2, 3, 4]) {
    const parts = buildCabinet(defaultProject(), { name: 'B', width: 1600, height: 700, depth: 500, doorMaterial: 'frente', doors, x: 300 }), l = findOpenables(parts);
    assert.equal(l.length, doors);
    const izq = l.map((o) => o.pose.angle < 0);
    assert.deepEqual(izq, { 1: [true], 2: [true, false], 3: [true, false, false], 4: [true, false, true, false] }[doors]);
    for (const o of l) {
      const b = posed(parts, o), antes = boundsOf(parts.filter((p) => o.ids.includes(p.id)));
      assert.ok(b.max[2] > antes.max[2] + 200, 'queda hacia adelante');
      assert.ok(b.min[2] >= antes.min[2] - 5, 'no entra en el mueble');
      assert.deepEqual([posed(parts, o, 0).min, posed(parts, o, 0).max], [antes.min, antes.max]); // cerrada = donde estaba
    }
  }
});

test('puertas: nombre izq/der, esquinero, corredera y hoja armada con varias piezas', () => {
  const caja = part('A lateral izq', [18, 700, 400], [0, 0, 0]);
  const ang = (l: Openable[]) => Object.fromEntries(l.map((o) => [o.label, Math.sign(o.pose.angle)]));
  assert.deepEqual(ang(findOpenables([caja, part('A puerta der', [400, 700, 18], [0, 0, 400]), part('A puerta der manilla', [10, 90, 20], [20, 300, 418])])), { 'puerta der': 1 });
  const esq = buildCabinet(defaultProject(), { name: 'E', kind: 'corner', width: 1000, wingB: 900, depth: 560, height: 760, doorMaterial: 'frente', doors: 2 }), e = findOpenables(esq);
  assert.equal(e.length, 2);
  // las dos hojas se abren desde el extremo de su brazo, lejos de la esquina donde se juntan
  for (const o of e) { const c = [560, 560], q = o.pose.pivot; assert.ok(Math.hypot(q[0] - c[0], q[1] - c[1]) > 250, String(q)); }
  const c = findOpenables([caja, part('A puerta corredera 1', [400, 700, 18], [0, 0, 400]), part('A puerta corredera 2', [400, 700, 18], [400, 0, 400])]);
  assert.deepEqual(c.map((o) => [o.label, o.pose.angle, Math.sign(o.pose.shift[0])]), [['puerta corredera 1', 0, 1], ['puerta corredera 2', 0, -1]]);
  const hoja = findOpenables([part('Portón poste', [50, 2000, 50], [0, 0, 0], { group: 'Portón' }), ...['larguero izq', 'larguero der', 'tabla 1', 'tabla 2'].map((n, i) => part(`Portón puerta ${n}`, [100, 1900, 20], [60 + i * 100, 0, 60], { group: 'Portón' }))]);
  assert.equal(hoja.length, 1); assert.equal(hoja[0].ids.length, 4);
});

test('lo que solo menciona un cajón o una puerta no se mueve', () => {
  const l = findOpenables([part('Cajón de noche lateral', [18, 500, 400], [0, 0, 0], { group: 'Cajón de noche' }), part('Muro dintel sobre la puerta', [900, 300, 40], [0, 2000, 0], { group: 'Muro' }), part('Cajonera lateral', [18, 500, 400], [0, 0, 0], { group: 'Cajonera' }), part('B puerta abatible', [600, 18, 400], [0, 700, 0], { group: 'B' })]);
  assert.deepEqual(l, []);
});

test('despiece: 0 no mueve nada; la base no se hunde y las piezas dejan de tocarse', () => {
  const parts = [...drawersOf({ x: 0, z: 0, y: 0 }), ...buildCabinet(defaultProject(), { name: 'Vecino', width: 780, height: 460, depth: 580, x: 780, shelves: 1, backMaterial: 'mdf3' })];
  parts.forEach((p, i) => { p.id = `p${i}`; });
  assert.equal(explodeShifts(parts, 0, true).size, 0);
  const s = explodeShifts(parts, 1, true), at = (p: Part) => { const b = partBounds(p), d = s.get(p.id)!; return { min: b.min.map((v, i) => v + d[i]), max: b.max.map((v, i) => v + d[i]) }; };
  assert.ok(parts.every((p) => at(p).min[1] >= -1e-6));
  const cruces = (f: typeof at) => { let n = 0; parts.forEach((p, i) => parts.slice(i + 1).forEach((q) => { const a = f(p), b = f(q); if ([0, 1, 2].every((k) => Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]) > 0.5)) n++; })); return n; };
  assert.equal(cruces(at), 0);
  // los muebles vecinos tampoco se cruzan
  const caja = (g: string) => { const l = parts.filter((p) => groupOf(p) === g).map(at); return [Math.min(...l.map((b) => b.min[0])), Math.max(...l.map((b) => b.max[0]))]; };
  assert.ok(caja('Closet')[1] < caja('Vecino')[0]);
});

test('ver por dentro: frentes y puertas, no el resto; y nada toca el proyecto', () => {
  const parts = drawersOf(), antes = JSON.stringify(parts), o = findOpenables(parts), f = frontIds(parts, o);
  explodeShifts(parts, 0.5, false);
  assert.deepEqual(parts.filter((p) => f.has(p.id)).map((p) => p.name), ['Closet cajón 1 frente', 'Closet cajón 2 frente', 'Closet cajón 3 frente']);
  assert.equal(JSON.stringify(parts), antes);
});
