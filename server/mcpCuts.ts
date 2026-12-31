import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { Kit } from './mcpKit';
import { atomicWrite, type Store } from './store';
import { clearCutSettings, cutSettingsFor, setCutSettings, setPartBand, setStock, stockFor } from '../src/core/cutSettings';
import { applyProfile, createProfile, deleteProfile, duplicateProfile, findProfile, parseLibrary, PRESETS_NOTE, profileModified, renameProfile, updateProfile, type CutLibrary } from '../src/core/cutProfiles';
import { cutTotals, misfits, splitPart } from '../src/core/cutReport';
import { cutRows } from '../src/core/cutRows';
import { groupOf } from '../src/core/furniture';
import { nest, usableArea } from '../src/core/nesting';
import { isSolid } from '../src/core/solids';
import type { CutSettingsPatch } from '../src/core/types';

/** Ajustes de corte por MCP: perfiles, planchas y retazos, tapacanto y veta por pieza, pérdidas y división de piezas. Núcleo: src/core/cutSettings.ts, cutProfiles.ts y cutReport.ts. */
export function registerCutTools(kit: Kit, store: Store): void {
  const file = path.join(store.dataDir, 'perfiles-corte.json');
  const readLib = (): CutLibrary => {
    if (!fs.existsSync(file)) return parseLibrary(null);
    try { return parseLibrary(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { throw new Error('perfiles-corte.json no es un JSON válido; no se modificó nada. Corrígelo o bórralo para empezar de nuevo.'); }
  };
  const editLib = <T>(fn: (lib: CutLibrary) => T): T => { const lib = readLib(); const r = fn(lib); fs.mkdirSync(store.dataDir, { recursive: true }); atomicWrite(file, JSON.stringify(lib, null, 2)); return r; };

  const mm = z.number().min(0);
  const settingsShape = {
    kerf: mm.optional().describe('Grosor de la sierra (mm)'),
    trim: z.object({ left: mm, right: mm, top: mm, bottom: mm }).partial().optional().describe('Refilado por lado (mm); 0 = no se refila ese lado'),
    trimKerf: z.object({ left: z.boolean(), right: z.boolean(), top: z.boolean(), bottom: z.boolean() }).partial().optional().describe('Si el corte de refilado de ese lado consume además un grosor de sierra'),
    oversize: z.number().optional().describe('Sobremedida (mm) que se suma al largo y al ancho de cada pieza; negativa = holgura que se resta'),
    discountEdge: z.boolean().optional().describe('Descontar el espesor del tapacanto de la medida de corte'),
    edgeThickness: mm.optional().describe('Espesor de tapacanto por omisión (mm): 0.45, 1, 2...'),
    respectGrain: z.boolean().optional(),
    allowRotate: z.boolean().optional().describe('Permitir girar las piezas sin veta'),
    firstCut: z.enum(['auto', 'largo', 'ancho']).optional().describe('Dirección del primer corte respecto de la plancha'),
    maxStages: z.number().int().min(0).optional().describe('Máximo de etapas de guillotina; 0 = sin límite, si no 2 o más'),
    minOffcut: z.object({ length: mm, width: mm }).partial().optional().describe('Tamaño mínimo de un sobrante útil (mm)'),
    objective: z.enum(['planchas', 'sobrante', 'cortes']).optional().describe('Entre distribuciones con las mismas planchas: menor superficie, mayor sobrante o menos cortes'),
  };
  const given = (o: Record<string, unknown>, skip: string[]) => Object.fromEntries(Object.entries(o).filter(([k, v]) => v !== undefined && !skip.includes(k))) as CutSettingsPatch;

  kit.read('get_cut_settings', 'Ajustes de corte vigentes (generales y por material: sierra, refilado, tapacanto, veta, objetivo), planchas y retazos disponibles, perfiles guardados y medidas de plancha de referencia. EN: effective cutting settings, stock sheets, saved profiles.', {}, () => {
    const { project } = store.readProject();
    const lib = readLib();
    return {
      profile: project.cut?.profile ? { name: project.cut.profile, modified: profileModified(project, lib) } : null,
      settings: cutSettingsFor(project),
      materials: project.materials.filter((m) => !m.purchased).map((m) => {
        const s = cutSettingsFor(project, m.id);
        return { id: m.id, name: m.name, overrides: project.cut?.materials?.[m.id]?.settings ?? null, sheets: stockFor(project, m).map((x) => ({ ...x, id: x.id || '(medida de la ficha del material)', usable: usableArea(x, s) })) };
      }),
      profiles: lib.profiles,
      sheetPresets: { note: PRESETS_NOTE, items: lib.presets },
    };
  });

  kit.write('set_cut_settings', 'Cambia los ajustes de corte del proyecto, o solo los de un material (material = id), que reemplazan a los generales. Los campos omitidos quedan igual; reset=true vuelve antes a los valores por omisión (o a los generales, si es un material). EN: set cutting settings (project-wide or per material).',
    { material: z.string().optional(), reset: z.boolean().optional(), ...settingsShape },
    (a) => store.updateProject((project) => {
      if (a.reset) clearCutSettings(project, a.material);
      setCutSettings(project, given(a, ['material', 'reset']), a.material);
      return cutSettingsFor(project, a.material);
    }));

  kit.write('set_material_sheets', `Define las planchas que hay de un material: varias medidas, con cantidad (omitida = sin límite) y precio, y retazos (offcut=true), que se usan antes que las planchas. Reemplaza la lista; vacía = solo la medida de la ficha del material. La veta corre por el lado largo de cada plancha salvo grainShort=true. ${PRESETS_NOTE} EN: set stock sheets and offcuts of a material.`,
    { material: z.string(), sheets: z.array(z.object({ id: z.string().optional(), name: z.string().optional(), w: z.number().positive(), h: z.number().positive(), qty: z.number().int().min(0).optional(), price: mm.optional(), offcut: z.boolean().optional(), grainShort: z.boolean().optional() })) },
    ({ material, sheets }) => store.updateProject((project) => {
      const ids = new Set(sheets.map((s) => s.id));
      let n = 0;
      const free = () => { let id; do id = `pl${++n}`; while (ids.has(id)); return id; };
      setStock(project, material, sheets.map((s) => ({ ...s, id: s.id || free() })));
      return stockFor(project, project.materials.find((m) => m.id === material)!);
    }));

  kit.write('set_part_cut', 'Tapacanto y veta para el corte, por piezas (ids) o por mueble (group). edgeBand: espesor en mm para los cantos que ya lleva la pieza, o por canto {l1,l2,a1,a2} (l = largos, a = cortos; 0 = sin canto; también define cuántos cantos lleva); null = el espesor de los ajustes. grain: largo / ancho / libre, o null = heredar del material. EN: per-part edge band thickness and grain.',
    {
      ids: z.array(z.string()).optional(), group: z.string().optional(),
      edgeBand: z.union([z.number().positive(), z.object({ l1: mm, l2: mm, a1: mm, a2: mm }).partial(), z.null()]).optional(),
      grain: z.enum(['largo', 'ancho', 'libre']).nullable().optional(),
    },
    ({ ids, group, edgeBand, grain }) => store.updateProject((project) => {
      if (!ids?.length && !group) throw new Error('Indica ids o group.');
      const missing = ids?.find((id) => !project.parts.some((p) => p.id === id));
      if (missing) throw new Error(`No existe la pieza ${missing}.`);
      const targets = project.parts.filter((p) => !isSolid(p) && (ids?.includes(p.id) || (group !== undefined && groupOf(p) === group)));
      if (!targets.length) throw new Error('No hay piezas de plancha que coincidan.');
      for (const p of targets) {
        if (edgeBand !== undefined) setPartBand(p, edgeBand);
        if (grain === null) delete p.grain; else if (grain) p.grain = grain;
      }
      return cutRows({ ...project, parts: targets });
    }));

  kit.read('get_cut_rows', 'Lista de corte pieza por pieza con medida TERMINADA (canto incluido) y medida DE CORTE (la que se pide a la sierra), espesor de cada canto y veta. merge=true suma las iguales. EN: cut list with finished and saw sizes.',
    { group: z.string().optional(), material: z.string().optional(), merge: z.boolean().optional() },
    (o) => cutRows(store.readProject().project, o));

  kit.read('get_cut_report', 'Pérdidas del corte por material y total (m² de sierra, refilado, sobrante útil y desperdicio; metros y número de cortes), sobrantes útiles con su medida, y piezas que no caben con propuestas para dividirlas (no divide nada). EN: cutting losses, usable offcuts and misfit parts with split proposals.', {}, () => {
    const { project } = store.readProject();
    const r = nest(project);
    return {
      ...cutTotals(r),
      offcuts: r.sheets.flatMap((s) => s.offcuts.filter((o) => o.useful).map((o) => ({ material: s.material.name, sheet: s.index, w: o.w, h: o.h }))),
      misfits: misfits(project, r),
      warnings: r.warnings,
    };
  });

  kit.write('split_part', 'Divide una pieza que no cabe en la plancha en tramos (mm, deben sumar su medida), a lo largo o a lo ancho. Úsala solo si el usuario lo decidió: get_cut_report trae las propuestas. EN: split a part into segments (only when the user agreed).',
    { id: z.string(), along: z.enum(['largo', 'ancho']).default('largo'), segments: z.array(z.number().positive()).min(2) },
    ({ id, along, segments }) => store.updateProject((project) => splitPart(project, id, along, segments).map((p) => ({ id: p.id, name: p.name, size: p.size, position: p.position }))));

  kit.write('apply_cut_profile', 'Aplica un perfil de corte guardado al proyecto, o solo a un material (material = id). EN: apply a saved cutting profile.',
    { name: z.string(), material: z.string().optional() },
    ({ name, material }) => { const p = findProfile(readLib(), name); return store.updateProject((project) => { applyProfile(project, p, material); return cutSettingsFor(project, material); }); });

  kit.files('cut_profile', 'Administra los perfiles de corte con nombre (p. ej. «Taller X»), compartidos por todos los proyectos. create/update: guarda los ajustes vigentes del proyecto más los campos que indiques; duplicate y rename usan newName; delete borra. EN: manage named cutting profiles.',
    { action: z.enum(['create', 'update', 'duplicate', 'rename', 'delete']), name: z.string(), newName: z.string().optional(), note: z.string().optional(), ...settingsShape },
    (a) => editLib((lib) => {
      const patch = given(a, ['action', 'name', 'newName', 'note']);
      if (a.action === 'create' || a.action === 'update') {
        const { project } = store.readProject();
        const base = structuredClone(project);
        if (a.action === 'update' && Object.keys(patch).length) setCutSettings(base, findProfile(lib, a.name).settings); // con campos: se retoca el perfil; sin campos: toma los del proyecto
        if (Object.keys(patch).length) setCutSettings(base, patch);
        return (a.action === 'create' ? createProfile : updateProfile)(lib, a.name, cutSettingsFor(base), a.note);
      }
      if (a.action === 'duplicate') return duplicateProfile(lib, a.name, a.newName);
      if (a.action === 'rename') { if (!a.newName) throw new Error('Indica newName.'); return renameProfile(lib, a.name, a.newName); }
      deleteProfile(lib, a.name);
      return `Perfil "${a.name}" borrado. Los proyectos donde se aplicó no cambian.`;
    }));

  kit.files('set_sheet_presets', `Reemplaza la lista de medidas de plancha de referencia que ofrece la app. ${PRESETS_NOTE} EN: replace the reference sheet sizes.`,
    { presets: z.array(z.object({ name: z.string().min(1), w: z.number().positive(), h: z.number().positive() })) },
    ({ presets }) => editLib((lib) => { lib.presets = presets.map((p, i) => ({ id: `p${i + 1}`, ...p })); return lib.presets; }));
}
