import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { defaultProject, type Part, type Project } from './types';
import { buildCabinet } from './furniture';
import { cutList, nest } from './nesting';
import { budget } from './budget';
import { dxf, gcode, piecesCsv } from './export';

/** Generador pseudoaleatorio con semilla (mulberry32): los proyectos de prueba son siempre los mismos. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function oldProject(seed: number): Project {
  const r = rng(seed);
  const p = defaultProject();
  p.kerf = [3, 0, 4, 2.8, 3.2][seed % 5];
  p.edgePrice = 1.5;
  p.materials[0].price = 100;
  if (seed % 3 === 0) p.materials[0].grain = false;
  if (seed % 4 === 0) { p.materials[1].sheetW = 1830; p.materials[1].sheetH = 2500; }
  p.parts = buildCabinet(p, { name: 'M', width: 500 + Math.round(r() * 700), height: 700 + Math.round(r() * 1500), depth: 300 + Math.round(r() * 300), shelves: seed % 4, drawers: seed % 2 ? 3 : 0, backMaterial: 'mdf3', doorMaterial: 'frente', rebateBack: seed % 3 === 1 });
  for (let i = 0; i < 25; i++) {
    const m = p.materials[Math.floor(r() * 3)];
    const part: Part = { id: `x${i}`, name: `Tabla ${i}`, size: [40 + Math.round(r() * 11000) / 10, m.thickness, 30 + Math.round(r() * 800)], position: [0, 0, 0], material: m.id };
    if (i % 5 === 0) part.edges = { largo: 1, ancho: 2 };
    if (i % 7 === 0) part.shape = { notch: { w: 20, h: 15, corner: 1 }, radius: 5 };
    p.parts.push(part);
  }
  p.parts.push({ id: 'grande', name: 'zócalo largo', size: [5830, 120, 18], position: [0, 0, 0], material: 'mel18' });
  return p;
}

const sha = (v: unknown) => createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex').slice(0, 16);

// Huellas calculadas con el código ANTERIOR a los ajustes de corte (commit d3cf744): un proyecto sin los campos nuevos debe dar lo mismo, byte a byte.
const GOLDEN = '3e980c26d5a4cf3a';

test('proyecto antiguo (sin ajustes de corte): planchas, cortes, avisos, presupuesto, CSV, DXF y G-code idénticos a los de antes', () => {
  const all = Array.from({ length: 24 }, (_, seed) => {
    const p = oldProject(seed);
    const res = nest(p);
    const sheets = res.sheets.map((s) => ({ material: s.material, index: s.index, placements: s.placements, cuts: s.cuts, efficiency: s.efficiency }));
    return [sheets, res.unplaced, res.warnings, cutList(p), budget(p, res), piecesCsv(p, res), dxf(p, res), gcode(p, res)].map(sha).join(' ');
  });
  assert.equal(sha(all.join('\n')), GOLDEN);
});
