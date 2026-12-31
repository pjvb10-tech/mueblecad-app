import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { Kit } from './mcpKit';
import { atomicWrite, type Store } from './store';
import { leerPlantillas } from './plantillasCorte.cjs';
import { cutRows } from '../src/core/cutRows';
import { groupOf } from '../src/core/furniture';
import { exportCuts } from '../src/core/cutExport';
import { buildTables, cellText, exportInfo, FACTORY_TEMPLATES, FORMAT_LABEL, isFactory, normalizeTemplate, type CutFormat, type CutTemplate } from '../src/core/cutTemplates';
import type { Project } from '../src/core/types';

/** Exportar la lista de cortes con las plantillas de tiendas y talleres. Núcleo: src/core/cutTemplates.ts y cutExport.ts; guía: docs/exportar-cortes.md. */
export function registerCutExportTools(kit: Kit, store: Store, dataDir: string): void {
  const all = (): CutTemplate[] => [...FACTORY_TEMPLATES, ...leerPlantillas(dataDir).flatMap((t) => { try { return [normalizeTemplate(t)]; } catch { return []; } })];
  const FORMATS = Object.keys(FORMAT_LABEL).filter((f) => f !== 'tienda') as [CutFormat, ...CutFormat[]];
  const shape = {
    template: z.string().describe('Id o nombre de la plantilla (list_cut_templates)'),
    format: z.enum(FORMATS).optional().describe('Formato de archivo distinto del de la plantilla'),
    groups: z.array(z.string()).optional().describe('Solo estos muebles'),
    materials: z.array(z.string()).optional().describe('Solo estos materiales (id o nombre)'),
    cliente: z.string().optional(), obra: z.string().optional(), fecha: z.string().optional(),
  };
  interface Args { template: string; format?: CutFormat; groups?: string[]; materials?: string[]; cliente?: string; obra?: string; fecha?: string }

  function prepare(a: Args): { project: Project; t: CutTemplate; filter: { groups?: string[]; materials?: string[] }; vars: { cliente?: string; obra?: string; fecha?: string } } {
    const list = all(), key = a.template.trim().toLowerCase();
    const found = list.find((t) => t.id === key) ?? list.find((t) => t.name.toLowerCase() === key);
    if (!found) throw new Error(`No existe la plantilla "${a.template}". Hay: ${list.map((t) => `${t.id} (${t.name})`).join(', ')}.`);
    const project = store.readProject().project;
    const groups = new Set(project.parts.map(groupOf));
    for (const g of a.groups ?? []) if (!groups.has(g)) throw new Error(`No existe el mueble "${g}".`);
    const materials = a.materials?.map((m) => {
      const x = project.materials.find((k) => k.id === m || k.name.toLowerCase() === m.toLowerCase());
      if (!x) throw new Error(`No existe el material "${m}".`);
      return x.id;
    });
    return { project, t: a.format ? { ...found, format: a.format } : found, filter: { groups: a.groups, materials }, vars: { cliente: a.cliente, obra: a.obra, fecha: a.fecha } };
  }

  kit.read('list_cut_templates', 'Plantillas para exportar la lista de cortes a tiendas, talleres y optimizadores: las de fábrica y las que guardó el usuario en la app. EN: list cut-list export templates.', {},
    () => all().map((t) => ({ id: t.id, name: t.name, format: t.format, factory: isFactory(t.id), description: t.description, measure: t.measure, unit: t.unit, split: t.split, columns: t.columns.map((c) => (c.col ? `${c.col}: ${c.title || c.field}` : c.title || c.field)), ...(t.store ? { store: { fileName: t.store.fileName, sheet: t.store.sheet, startRow: t.store.startRow } } : {}) })));

  kit.read('preview_cut_export', 'Muestra las primeras filas que saldrían con una plantilla, y los avisos (cantos o notas que se pierden, redondeos), sin escribir archivos. EN: preview a cut-list export.',
    { ...shape, limit: z.number().int().min(1).max(200).optional().describe('Filas por archivo (10)') },
    (a) => {
      const { project, t, filter, vars } = prepare(a);
      const r = buildTables(cutRows(project, { merge: false }), t, exportInfo(project), vars, filter);
      return { template: t.name, format: t.format, files: r.tables.map((x) => ({ file: x.fileName, before: x.before, header: x.header, totalRows: x.rows.length, rows: x.rows.slice(0, a.limit ?? 10).map((row) => row.map((c) => cellText(c, t.decimalSep))) })), warnings: r.warnings };
    });

  kit.files('export_cut_list', 'Exporta la lista de cortes con una plantilla (CSV, TXT, TSV, XLSX, ODS, HTML, PDF, JSON, PTX o el Excel de la tienda rellenado) en la carpeta export/ de los datos. Reemplaza los archivos del mismo nombre. Revisa los avisos antes de mandarlo. EN: export the cut list with a template into export/.',
    shape,
    (a) => {
      const { project, t, filter, vars } = prepare(a);
      const r = exportCuts(cutRows(project, { merge: false }), t, exportInfo(project), vars, filter);
      const dir = path.join(dataDir, 'export');
      fs.mkdirSync(dir, { recursive: true });
      const files = r.files.map((f) => { const file = path.join(dir, f.name); atomicWrite(file, Buffer.from(f.data)); return { file, bytes: f.data.length }; });
      return { files, rows: r.tables.map((x) => x.rows.length), pieces: r.tables.reduce((s, x) => s + x.source.reduce((n, k) => n + k.qty, 0), 0), warnings: r.warnings };
    });
}
