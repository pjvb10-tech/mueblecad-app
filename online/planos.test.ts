import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { facesByWall, roomWallGeometry, type Buckets } from '../src/core/finish';
import { projectWithRoom, testCatalog } from '../src/core/testPlan';
import type { Project } from '../src/core/types';
import { aPublico, type Nota } from './publico';
import { leerCasa, medidasMueble, murosPorDefinir, notasUbicadas } from './web/datos';
import { alzado, murosConAlzado, plantaGeneral, plantaHabitacion, vistasMueble, type Plano } from './web/planos';

const casa = (p: Project, notas: Nota[] = []) => leerCasa(JSON.parse(JSON.stringify(aPublico(p, { catalogo: testCatalog(), notas, texturas: [], actualizado: new Date(0) }))));
const cotas = (p: Plano) => p.elems.flatMap((e) => (e.k === 'texto' && e.c === 'cota' ? e.op[0] : [])).sort();
function sala(): Project {
  const p = projectWithRoom();
  p.parts = [{ id: 'p1', name: 'Base', group: 'Sala - base', size: [600, 700, 400], position: [1400, 0, 1000 - 400], material: 'mel18' }];
  p.finishes = { H1: { walls: { tex: 'trav' } } };
  return p;
}

test('planta de la habitación: cotas exactas de muros y vanos', () => {
  const c = casa(sala()), h = c.habitaciones[0];
  assert.equal(h.area, 2);
  const p = plantaHabitacion(c, h, [], 10);
  // norte: 500 + puerta 900 + 600 y total 2000; sur 2000; este y oeste 1000
  assert.deepEqual(cotas(p), ['1000', '1000', '2000', '2000', '500', '600', '900']);
  assert.ok(p.elems.some((e) => e.k === 'rect' && e.mueble === 'Sala - base'));
  assert.equal(c.muebles[0].hab, 'H1');
  assert.equal(c.muebles[0].corto, 'Base');
  assert.ok(plantaGeneral(c, [], 10).elems.length > 5);
});

test('las cotas usan la cara exacta del muro aunque no caiga en la cuadrícula de 5 mm', () => {
  const p = sala(), m = (o: Record<string, number>) => { for (const k of ['x0', 'x1', 'z0', 'z1', 'cx', 'cz']) if (k in o) o[k] += 1.7; };
  p.plan!.walls!.forEach((w) => m(w as never)); p.plan!.rooms!.forEach((r) => { m(r as never); r.x0 += 11; r.z0 -= 8; });
  p.plan!.openings = [];
  assert.deepEqual(cotas(plantaHabitacion(casa(p), casa(p).habitaciones[0], [], 10)), ['1000', '1000', '2000', '2000']);
});

test('ancho y fondo según los frentes, no según cuál es mayor', () => {
  const p = sala();
  p.parts.push({ id: 'p2', name: 'Base puerta', group: 'Sala - base', size: [18, 700, 1], position: [1382, 0, 600], material: 'frente' });
  p.parts[1].size[2] = 400;
  const m = casa(p).muebles[0];
  assert.deepEqual([m.fondo, medidasMueble(m)], [0, { ancho: 400, alto: 700, fondo: 618 }]);
});

test('alzado: vanos y muebles, invertido al mirar al sur', () => {
  const c = casa(sala()), h = c.habitaciones[0], muros = murosConAlzado(c, h);
  assert.deepEqual(muros.map((m) => m.lado), ['norte · D1', 'este', 'sur']);
  const sur = alzado(c, h, muros[2].cara, 'sur', [], 10);
  const m = sur.elems.find((e) => e.k === 'rect' && e.mueble === 'Sala - base')!;
  assert.ok(m.k === 'rect' && m.x === 0 && m.w === 600 && m.y === -700, 'pegado al este: a la izquierda de quien mira al sur');
  assert.deepEqual(cotas(sur), ['1400', '1740', '2000', '2440', '600', '700']);
});

test('nota «por definir»: el muro va liso y sin textura, los demás conservan su acabado', () => {
  const p = sala(), c0 = casa(p), norte = facesByWall(c0.plan!, 'H1').find((f) => f.side === 'norte')!.wall!;
  const notas: Nota[] = [{ texto: 'Por definir', hab: 'H1', muro: norte, porDefinir: true }, { texto: 'Muro que ya no está', hab: 'H1', muro: 'P99', porDefinir: true }, { texto: 'General' }];
  const c = casa(p, notas), ubic = notasUbicadas(c);
  assert.deepEqual(ubic.map((n) => [n.n, n.caras.length, n.sala?.id]), [[1, 1, 'H1'], [2, 0, 'H1'], [3, 0, undefined]]);
  const sin: Buckets = new Map(), con: Buckets = new Map(), rf = c.pub.acabados.H1;
  roomWallGeometry(c.plan!, 'H1', rf, testCatalog(), sin);
  roomWallGeometry(c.plan!, 'H1', rf, testCatalog(), con, murosPorDefinir(c.pub.notas).H1);
  const area = (b: Buckets) => [...b.values()].map(({ r, q }) => ({ archivo: r.archivo, tri: q.pos.length / 9 }));
  assert.equal(area(sin).length, 1);
  const [lisos, resto] = [area(con).find((x) => !x.archivo)!, area(con).find((x) => x.archivo)!];
  assert.ok(lisos.tri > 0 && resto.tri > 0);
  assert.equal(lisos.tri + resto.tri, area(sin)[0].tri, 'no cambia la superficie, solo su aspecto');
  const planta = plantaHabitacion(c, c.habitaciones[0], ubic, 10);
  assert.ok(planta.elems.some((e) => e.k === 'linea' && e.c === 'pendiente'));
  const m = murosConAlzado(c, c.habitaciones[0])[0];
  assert.ok(alzado(c, c.habitaciones[0], m.cara, m.lado, ubic, 10).elems.some((e) => e.k === 'rect' && e.c.includes('porDefinir')));
});

test('proyecto sin plano de casa: vistas acotadas', () => {
  const p = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'docs', 'ejemplos', 'porton.json'), 'utf8')) as Project;
  const v = vistasMueble(casa(p), 5);
  assert.deepEqual(v.map((x) => x.clave), ['front', 'top', 'side']);
  assert.ok(cotas(v[0]).length >= 2);
});
