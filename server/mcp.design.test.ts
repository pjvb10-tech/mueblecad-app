import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { defaultProject } from '../src/core/types';
import { createStore } from './store';
import { registerBudgetTools, registerFurnitureTools } from './mcpCore';
import { registerDesignTools } from './mcpDesign';
import type { Kit } from './mcpKit';

test('MCP: elegir corredera, generar con ella, base y holguras, revisar y presupuestar', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mueblecad-design-'));
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(defaultProject()));
  const store = createStore(dir), tools = new Map<string, (a: Record<string, unknown>) => any>();
  const reg = (n: string, _d: string, shape: z.ZodRawShape, fn: (a: any) => any) => { tools.set(n, (a) => fn(z.object(shape).parse(a))); };
  const kit = { read: reg, write: reg, files: reg } as unknown as Kit;
  registerFurnitureTools(kit, store); registerBudgetTools(kit, store); registerDesignTools(kit, store);
  const call = (n: string, a: Record<string, unknown> = {}) => tools.get(n)!(a), project = () => store.readProject().project;
  try {
    call('add_cabinet', { name: 'M', width: 600, height: 700, depth: 560, material: 'mel18', drawers: 2, y: 100 });
    let c = call('check_design');
    assert.match(c.resumen, /1 aviso · 1 por definir/);
    assert.deepEqual(c.hallazgos.map((h: any) => h.tipo), ['sin-apoyo', 'sin-herraje']);
    call('set_hardware_models', { saveSlide: { id: 'mia', name: 'La mía', side: 12.7, lengths: [450] }, slide: 'mia' });
    assert.ok(call('check_design', { group: 'M' }).hallazgos.some((h: any) => h.tipo === 'herraje'));
    call('resize_furniture', { group: 'M', base: { kind: 'zocalo', height: 100 } });
    c = call('check_design');
    assert.deepEqual(c.hallazgos, []);
    assert.equal(project().cabinets!.M.height, 800);
    assert.equal(project().parts.find((p) => p.name === 'M cajón 1 lado izq')!.size[2], 450);
    assert.ok(call('calc_hardware').some((h: any) => h.name === 'La mía de 450 mm (par)' && h.qty === 2));
    assert.equal(call('get_hardware_models').proyecto.slide, 'mia');
    // null quita; lo que no se nombra se conserva
    call('resize_furniture', { group: 'M', base: null, clearance: { left: 10 } });
    assert.ok(!project().parts.some((p) => p.name.includes('zócalo')));
    assert.deepEqual([project().cabinets!.M.height, project().cabinets!.M.clearance, project().cabinets!.M.drawers], [700, { left: 10 }, 2]);
    const antes = JSON.stringify(project());
    assert.throws(() => call('resize_furniture', { group: 'M', slide: 'nada' }), /Modelo desconocido/);
    assert.throws(() => call('resize_furniture', { group: 'M', depth: 300 }), /ninguno de sus largos cabe/);
    assert.throws(() => call('set_hardware_models', { saveSlide: { id: 'x', name: 'X', side: -3 } }));
    assert.throws(() => call('check_design', { group: 'No está' }), /No existe/);
    assert.equal(JSON.stringify(project()), antes);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
