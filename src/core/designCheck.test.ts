import test from 'node:test';
import assert from 'node:assert/strict';
import { checkDesign, checkSummary, type Finding } from './designCheck';
import { addCabinet, rebuildCabinet, type CabinetOptions } from './furniture';
import { defaultProject, type Part, type Project, type Vec3 } from './types';

const nuevo = (...l: CabinetOptions[]): Project => { const p = defaultProject(); for (const o of l) addCabinet(p, { material: 'mel18', ...o }); return p; };
const hechos = (p: Project) => checkDesign(p).findings.filter((f) => f.severity !== 'dato');
const codigos = (p: Project) => hechos(p).map((f) => f.code).sort();
const uno = (p: Project, code: Finding['code']): Finding => { const l = checkDesign(p).findings.filter((f) => f.code === code); assert.equal(l.length, 1, JSON.stringify(checkDesign(p).findings.map((f) => [f.code, f.title, f.detail]))); return l[0]; };
const caja = (id: string, group: string, name: string, size: Vec3, position: Vec3, mas: Partial<Part> = {}): Part => ({ id, group, name: `${group} ${name}`, size, position, material: 'mel18', ...mas });

test('los muebles del generador no dan falsos positivos', () => {
  const base = { width: 800, height: 760, depth: 560, backMaterial: 'mdf3', doorMaterial: 'frente' };
  const cajas: CabinetOptions[] = [
    { ...base, name: 'Puertas', shelves: 2 }, { ...base, name: 'Rebaje', rebateBack: true, shelves: 1 }, { ...base, name: 'Cajonera', drawers: 3 }, { ...base, name: 'Sin fondo', backMaterial: undefined, drawers: 2 },
    { ...base, name: 'Espejo', faceBack: true, drawers: 3 }, { ...base, name: 'Closet', height: 2200, shelfAt: [300], rods: [1800], doorMaterial: undefined },
    { ...base, name: 'Zócalo', base: { kind: 'zocalo', height: 100 }, drawers: 3, slide: 'lateral' }, { ...base, name: 'Patas', base: { kind: 'patas', height: 100, front: true }, hinge: 'recta' },
    { ...base, name: 'Espejo con zócalo', faceBack: true, base: { kind: 'zocalo', height: 100 }, slide: 'oculta', drawers: 2 },
      ];
  for (const o of cajas) assert.deepEqual(hechos(nuevo(o)), [], o.name);
  // el esquinero cruza su base y su tapa con los laterales de los extremos: es verdad y se dice; las puertas y la base nueva, no
  for (const kind of ['zocalo', 'patas'] as const) {
    const p = nuevo({ ...base, name: 'Rincón', kind: 'corner', width: 1000, wingB: 1100, hinge: 'recta', base: { kind, height: 100 } }), f = uno(p, 'choque');
    assert.deepEqual(codigos(p), ['choque']);
    assert.ok(f.parts.every((id) => /lateral|base|tapa/.test(p.parts.find((x) => x.id === id)!.name)), f.detail);
  }
  // y uno al lado del otro, tampoco
  assert.deepEqual(hechos(nuevo({ ...base, name: 'A', drawers: 3 }, { ...base, name: 'B', x: 800 }, { ...base, name: 'C', x: 1600, drawers: 2 })), []);
});

test('choques: entre muebles, dentro de uno, con muesca y con giro', () => {
  const p = nuevo({ name: 'A', width: 600, height: 700, depth: 500 }, { name: 'B', width: 600, height: 700, depth: 500, x: 590 });
  const f = uno(p, 'choque');
  assert.deepEqual([f.furniture, f.severity], ['A', 'error']);
  assert.match(f.title, /«B»/); assert.match(f.detail, /se cruzan 10 mm/);
  const t = defaultProject();
  t.parts = [caja('a', 'M', 'tabla', [600, 18, 400], [0, 0, 0]), caja('b', 'M', 'pilar', [50, 700, 50], [275, 0, 175])];
  assert.match(uno(t, 'choque').detail, /se cruzan 18 mm/);
  t.parts[0].shape = { holes: [{ x: 270, y: 170, w: 60, h: 60 }] };
  assert.deepEqual(codigos(t), [], 'pasa por el hueco');
  t.parts[0].shape = { notch: { w: 100, h: 100, corner: 2 } };
  t.parts[1].position = [520, 0, 320];
  assert.deepEqual(codigos(t), [], 'cabe en la muesca');
  // las cajas envolventes se cruzan, las piezas giradas no
  t.parts = [caja('a', 'M', 'diagonal', [1000, 18, 100], [0, 300, 0], { rotZ: 45 }), caja('b', 'M', 'taco', [50, 50, 50], [700, 60, 0])];
  assert.deepEqual(codigos(t).filter((c) => c === 'choque'), []);
  t.parts[1].position = [480, 290, 0];
  assert.equal(uno(t, 'choque').furniture, 'M');
});

test('piezas sueltas y piezas apoyadas en otro lado', () => {
  const p = nuevo({ name: 'A', width: 600, height: 700, depth: 500, shelves: 1 });
  const r = p.parts.find((x) => x.name.includes('entrepaño'))!;
  r.size = [500, 18, 400]; r.position = [50, 350, 20];
  assert.deepEqual(uno(p, 'suelta').parts, [r.id]);
  r.position = [18, 350, 20];
  assert.deepEqual(codigos(p), [], 'toca un lateral');
});

test('cajón separado del frente y abierto por atrás, como los dibujaba la versión 0.2.1', () => {
  for (const faceBack of [false, true]) {
    const p = nuevo({ name: 'C', width: 780, height: 460, depth: 580, drawers: 3, backMaterial: 'mdf3', faceBack }), s = faceBack ? 1 : -1;
    for (const x of p.parts) if (/lado|trasero|fondo/.test(x.name) && x.name.includes('cajón')) x.position[2] += s * 67;
    for (const x of p.parts) if (x.name.includes('trasero')) x.position[2] -= s * 482;
    const f = uno(p, 'cajon-separado');
    assert.equal(f.title, 'cajones 1, 2 y 3: la caja no toca su frente');
    assert.match(f.detail, /67 mm/); assert.equal(f.parts.length, 15);
    assert.equal(uno(p, 'cajon-abierto-atras').severity, 'error');
  }
});

test('cajones y puertas que no pueden abrir: otro mueble, el muro, y lo que no estorba', () => {
  const c = { width: 600, height: 700, depth: 500, doorMaterial: 'frente' };
  const p = nuevo({ ...c, name: 'A', drawers: 2 }, { ...c, name: 'Enfrente', z: 700, doorMaterial: undefined });
  let f = uno(p, 'cajon-no-sale');
  assert.equal(f.furniture, 'A'); assert.equal(f.severity, 'error'); assert.match(f.detail, /Sale 182 mm .*Enfrente/);
  const q = nuevo({ ...c, name: 'P', doors: 1 });
  q.room = { width: 3000, depth: 900, height: 2400 };
  f = uno(q, 'puerta-no-abre');
  assert.match(f.detail, /choca con el muro/);
  q.room.depth = 1200;
  assert.deepEqual(codigos(q), []);
  // una moldura pegada al frente se mueve con él; las puertas de un mismo mueble tapan sus cajones interiores sin problema
  const m = nuevo({ ...c, name: 'A', drawers: 1 });
  m.parts.push(caja('r', 'Molduras', 'ranura', [500, 600, 4], [50, 50, 518]));
  assert.deepEqual(codigos(m), []);
  m.parts.push(...(['i', 'd'] as const).map((k, i) => caja(k, 'A', `puerta ${k === 'i' ? 'izq' : 'der'}`, [298, 696, 18], [i * 300 + 1, 2, 530])));
  assert.ok(!codigos(m).includes('cajon-no-sale'));
});

test('espacio: cielo, muros, piso; y con plano solo rige para lo que está adentro', () => {
  const p = nuevo({ name: 'A', width: 1000, height: 2400, depth: 500 }, { name: 'B', width: 1000, height: 2300, depth: 500, x: 1000 });
  p.room = { width: 2000, depth: 2500, height: 2400 };
  assert.deepEqual(codigos(p), ['cielo', 'muro']);
  assert.equal(uno(p, 'cielo').furniture, 'A');
  p.fittings = { minGap: { ceiling: 120, wall: 0 } };
  assert.deepEqual(codigos(p), ['cielo', 'cielo'], 'las holguras mínimas se eligen');
  p.fittings = undefined; p.room = { width: 1980, depth: 2500, height: 2500 };
  assert.match(uno(p, 'fuera').detail, /20 mm dentro del muro derecho/);
  p.room = { width: 1500, depth: 2500, height: 2500 };
  p.plan = { name: '', lines: [], panelH: 2440 };
  p.parts = p.parts.filter((x) => x.group === 'B');
  for (const x of p.parts) x.position[0] += 3000;
  assert.deepEqual(codigos(p), [], 'otra habitación de la casa');
});

test('apoyo: elevado sin base, sobre un zócalo aparte, colgado del muro y en el aire', () => {
  const c = { name: 'A', width: 600, height: 700, depth: 500 };
  const p = nuevo({ ...c, y: 100 });
  assert.match(uno(p, 'sin-apoyo').fix, /patas de 100 mm/);
  p.parts.push(caja('z', 'Zócalo', 'tablero', [600, 100, 18], [0, 0, 400]));
  assert.deepEqual(codigos(p), []);
  // el zócalo del mueble de al lado lo roza en la esquina, pero no lo sostiene
  assert.equal(uno(nuevo({ ...c, y: 100 }, { ...c, name: 'B', x: 600, height: 800, base: { kind: 'zocalo', height: 100 } }), 'sin-apoyo').furniture, 'A');
  const alto = nuevo({ ...c, y: 1450 });
  assert.deepEqual(codigos(alto), [], 'sin espacio no se sabe si cuelga');
  alto.room = { width: 3000, depth: 3000, height: 2400 };
  assert.deepEqual(codigos(alto), [], 'pegado al muro del fondo');
  for (const x of alto.parts) { x.position[0] += 800; x.position[2] += 800; }
  assert.equal(uno(alto, 'sin-apoyo').severity, 'error');
});

test('herraje: avisa si no se eligió, si la caja no calza y si la puerta no tiene de dónde colgar', () => {
  const c = { width: 600, height: 700, depth: 500, doorMaterial: 'frente' };
  const p = nuevo({ ...c, name: 'A', drawers: 2 });
  assert.equal(uno(p, 'sin-herraje').severity, 'dato');
  p.fittings = { slide: 'oculta' }; // elegida después de dibujar: la caja sigue con 13 mm por lado
  assert.match(uno(p, 'herraje').detail, /13 mm a la izquierda.* pide 5 mm por lado.*480 mm de fondo/);
  rebuildCabinet(p, 'A', {});
  assert.deepEqual(checkDesign(p).findings, []);
  const t = nuevo({ ...c, name: 'T', width: 1500, doors: 3 });
  assert.match(uno(t, 'puerta-sin-bisagra').title, /puerta 2/);
  const h = nuevo({ ...c, name: 'H' }); h.fittings = { hinge: 'media' };
  assert.match(uno(h, 'herraje').detail, /tapa 16 mm del lateral.*pide 8 mm/);
});

test('el mismo problema en una fila de muebles se dice una vez; vacío y formas libres no fallan', () => {
  const p = nuevo(...[0, 1, 2].map((i) => ({ name: `M${i}`, width: 600, height: 700, depth: 500, x: i * 600, y: 100 })));
  const f = uno(p, 'sin-apoyo');
  assert.deepEqual([f.furniture, f.groups], ['', ['M0', 'M1', 'M2']]);
  assert.equal(checkSummary(checkDesign(p)), '1 aviso');
  assert.deepEqual(checkDesign(defaultProject()).findings, []);
  const q = defaultProject();
  q.parts = [caja('x', 'X', 'perfil', [100, 100, 100], [0, 0, 0], { form: 'prism', axis: 'z', profile: [[0, 0], [100, 0], [0, 100]] })];
  assert.match(checkDesign(q).limits[0], /1 pieza con forma libre/);
});

test('no cambia el proyecto y aguanta miles de piezas', () => {
  const p = nuevo(...Array.from({ length: 150 }, (_, i) => ({ name: `M${i}`, width: 600, height: 700, depth: 500, drawers: 3, backMaterial: 'mdf3', doorMaterial: 'frente', x: (i % 15) * 600, z: Math.floor(i / 15) * 2000 })));
  const antes = JSON.stringify(p), t = performance.now();
  checkDesign(p);
  assert.ok(performance.now() - t < 5000, `${p.parts.length} piezas en ${Math.round(performance.now() - t)} ms`);
  assert.equal(JSON.stringify(p), antes);
});
