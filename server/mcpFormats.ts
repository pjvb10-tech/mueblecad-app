import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { Kit } from './mcpKit';
import type { Store } from './store';
import { loadFormats } from './lectoresCarga';
import { pickDrawing } from './mcpDrawing';
import { resolveImportFile } from './mcpMesh';
import { nextDrawingId, validateDrawings, withDrawing } from '../src/core/drawing';
import { addImported, boardMaterial } from '../src/core/formats/apply';
import { FORMATS, GUIDES } from '../src/core/formats/detect';
import { groupOf } from '../src/core/furniture';
import { objectsToParts, type MeshUnit } from '../src/core/meshImport';
import { boundsOf } from '../src/core/solids';
import { defaultHardware, type DrawingPlane } from '../src/core/types';

/** Todos los formatos por MCP. Se lee de <datos>/importar/ y se escribe en <datos>/export/. Los motores viven en src/core/formats. */

const safeName = (s: string): string => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_').trim().slice(0, 80) || 'modelo';
const UNITS = ['mm', 'cm', 'm', 'in', 'ft'] as const;

export function registerFormatTools(kit: Kit, store: Store, dataDir: string): void {
  const exportDir = (): string => { const d = path.join(dataDir, 'export'); fs.mkdirSync(d, { recursive: true }); return d; };
  const write = (files: { name: string; data: string | Uint8Array }[]): { folder: string; files: string[] } => { const folder = exportDir(); for (const f of files) fs.writeFileSync(path.join(folder, f.name), f.data); return { folder, files: files.map((f) => f.name) }; };

  kit.read('list_formats', 'Formatos de archivo que se pueden importar (con sus extensiones) y exportar, y qué pedir cuando un programa usa un formato cerrado. EN: supported file formats.', {},
    () => ({ importar: FORMATS.filter((f) => f.kind !== 'proyecto').map((f) => ({ formato: f.label, extensiones: f.exts, tipo: f.kind })), exportar: { modelo3D: ['step', 'dae', 'obj', 'glb', '3mf', 'stl'], dibujo2D: ['dxf', 'dwg', 'plt', 'pdf'] }, cerrados: GUIDES }));

  kit.write('import_file',
    'Importa CUALQUIER archivo admitido reconociéndolo por su contenido. Planos 2D (DWG, DXF, SVG, PDF vectorial, HPGL/PLT) crean un dibujo nuevo; modelos 3D (STEP, IGES, BREP, FreeCAD, SketchUp .skp, IFC, DAE, KMZ, 3MF, OBJ, STL, glTF/GLB, FBX, 3DS, PLY, VRML, AMF) crean piezas de forma malla. El archivo va en la carpeta "importar" de los datos. unidad: solo si el archivo no la declara o la declara mal. Revisa SIEMPRE medida y avisos del resultado. Para que los tableros de un modelo 3D entren en los cortes usa después find_boards y convert_boards. EN: import any supported file.',
    {
      path: z.string().describe('Archivo dentro de la carpeta "importar" de los datos'),
      nombre: z.string().optional(),
      unidad: z.enum(UNITS).optional().describe('Unidad de los números del archivo (3D, DXF y DWG); por omisión la que declara'),
      escala: z.number().positive().optional().describe('Factor extra; en PDF es el denominador de la escala del plano (50 = 1:50)'),
      ejeArriba: z.enum(['x', 'y', 'z']).optional().describe('3D: eje vertical del archivo; por omisión el que declara o el habitual del formato'),
      separar: z.enum(['objetos', 'uno']).optional().describe('3D: una pieza por objeto (omisión) o todo en una'),
      agrupar: z.enum(['archivo', 'conjuntos']).optional().describe('3D: un solo mueble (omisión) o uno por conjunto del archivo'),
      colores: z.boolean().optional().describe('3D: conservar los colores del archivo (omisión true)'),
      material: z.string().optional().describe('3D: material de las piezas sin color'),
      posicion: z.tuple([z.number(), z.number(), z.number()]).optional().describe('3D: esquina mínima del conjunto en mm'),
      decimar: z.boolean().optional().describe('3D: simplificar las piezas de más de 200 000 triángulos'),
      plano: z.enum(['xy', 'xz', 'yz']).optional().describe('2D: plano donde vive el dibujo'),
      pagina: z.number().int().positive().optional().describe('PDF: página (1 por omisión)'),
      sinCotas: z.boolean().optional(), sinCongeladas: z.boolean().optional(), explotarBloques: z.boolean().optional(),
    },
    async (a) => {
      const full = resolveImportFile(dataDir, a.path), bytes = new Uint8Array(fs.readFileSync(full)), nombre = a.nombre?.trim() || path.basename(full).replace(/\.[^.]+$/, '');
      const F = await loadFormats();
      const id = F.detectAny(bytes, full), info = FORMATS.find((f) => f.id === id)!;
      if (info.kind === 'proyecto') throw new Error('Es un proyecto de MuebleCAD: usa import_mcad.');
      if (info.kind === 'dibujo') {
        const r = await F.readDrawing(id, bytes, F.nodeAssets, { name: nombre, plane: a.plano as DrawingPlane | undefined, units: a.unidad, escala: a.escala, pagina: a.pagina, dropDimensions: a.sinCotas, dropFrozen: a.sinCongeladas, explodeBlocks: a.explotarBloques });
        return store.updateProject((project) => {
          project.hardware ??= defaultHardware();
          const d = { ...r.drawing, id: nextDrawingId(project) };
          project.drawings = withDrawing(project, d).drawings;
          const m = validateDrawings(project);
          if (m) throw new Error(m);
          return { formato: info.label, dibujo: d.id, nombre: d.name, entidades: r.entities, unidades: r.units, ...(r.motor ? { motor: r.motor } : {}), ...(r.paginas ? { paginas: r.paginas } : {}), avisos: r.warnings };
        });
      }
      const mesh = await F.readMesh(id, bytes, F.nodeAssets);
      return store.updateProject((project) => {
        project.hardware ??= defaultHardware();
        const material = a.material ?? project.materials.find((m) => !m.purchased)?.id ?? 'mel18';
        if (!project.materials.some((m) => m.id === material)) throw new Error(`Material desconocido: ${material}. Materiales: ${project.materials.map((m) => m.id).join(', ')}.`);
        const r = objectsToParts(mesh, { nombre, unidad: a.unidad as MeshUnit | undefined, escala: a.escala, ejeArriba: a.ejeArriba, separar: a.separar, material, posicion: a.posicion, decimar: a.decimar });
        const size = boundsOf(r.parts).size.map((v) => Math.round(v * 10) / 10);
        const ids = addImported(project, r, { nombre, colores: a.colores !== false, agrupar: a.agrupar });
        const tableros = F.scanBoxes(project, ids).candidates.filter((c) => c.kind === 'caja').length;
        return { formato: info.label, piezas: ids.length, ids: ids.slice(0, 100), medida: size, unidad: r.unidad, unidadDetectada: r.unidadDetectada, tableros, ...(tableros ? { siguiente: 'Hay cajas rectas: enséñale al usuario find_boards y, si acepta, usa convert_boards.' } : {}), avisos: r.avisos };
      });
    });

  kit.read('find_boards',
    'Busca tableros (cajas rectas) dentro de las mallas importadas y propone pieza, medidas, espesor y material. No cambia nada. kind "caja" = exacta; "recortes" = tiene huecos o ranuras que se perderían. Muestra la propuesta al usuario antes de convert_boards. EN: find boards inside imported meshes.',
    { ids: z.array(z.string()).optional().describe('Mallas a revisar (todas por omisión)'), grupo: z.string().optional().describe('Solo las de este mueble') },
    async (a) => {
      const F = await loadFormats(), project = store.readProject().project;
      const ids = a.grupo ? project.parts.filter((p) => groupOf(p) === a.grupo).map((p) => p.id) : a.ids;
      const r = F.scanBoxes(project, ids);
      return { tableros: r.candidates.map((c) => ({ key: c.key, nombre: c.name, mueble: c.group, tipo: c.kind, medidas: [...c.size].sort((x, y) => y - x), espesor: c.thickness, ...(c.rot.some(Boolean) ? { giro: c.rot } : {}), material: c.material ?? null, ...(c.note ? { revisar: c.note } : {}) })), noSonCajas: r.rejected };
    });

  kit.write('convert_boards',
    'Convierte los tableros elegidos (keys de find_boards) en piezas reales, que entran en lista de cortes y planchas. material: id de un material para todas; por omisión el sugerido por espesor y, si no hay, se crea uno «Tablero N mm». Lo no elegido sigue siendo malla. EN: convert detected boards into real parts.',
    { keys: z.array(z.string()).min(1).describe('Claves de find_boards'), material: z.string().optional(), aceptarRecortes: z.boolean().optional().describe('Permite convertir las de tipo "recortes" (pierden sus huecos y ranuras)') },
    async (a) => {
      const F = await loadFormats();
      return store.updateProject((project) => {
        const found = new Map(F.scanBoxes(project, [...new Set(a.keys.map((k) => k.split('#')[0]))]).candidates.map((c) => [c.key, c]));
        const picks = a.keys.map((k) => {
          const c = found.get(k);
          if (!c) throw new Error(`"${k}" no es un tablero de find_boards (o ya se convirtió). Vuelve a llamar a find_boards.`);
          if (c.kind === 'recortes' && !a.aceptarRecortes) throw new Error(`"${k}" (${c.name}) ${c.note}. Si el usuario está de acuerdo, repite con aceptarRecortes=true.`);
          return c;
        });
        const r = F.convertBoxes(project, picks.map((c) => ({ key: c.key, material: a.material ?? c.material ?? boardMaterial(project, c.thickness).id })));
        return { piezas: r.added, mallasQuitadas: r.removed, mallasConResto: r.kept };
      });
    });

  kit.files('export_model',
    'Exporta el modelo 3D en la carpeta export/ de los datos. formato: step (sólidos exactos con nombre, color y ensamble; para SolidWorks, Inventor, Fusion y FreeCAD), dae (SketchUp, Blender), obj, glb, 3mf o stl. Con grupo o ids, solo esas piezas. EN: export the 3D model.',
    { formato: z.enum(['step', 'dae', 'obj', 'glb', '3mf', 'stl']), grupo: z.string().optional().describe('Solo este mueble'), ids: z.array(z.string()).optional(), ejeArriba: z.enum(['y', 'z']).optional().describe('Por omisión el habitual del formato (GLB siempre Y)'), sinComprados: z.boolean().optional().describe('Dejar fuera los elementos comprados') },
    async (a) => {
      const F = await loadFormats(), project = store.readProject().project;
      const ids = a.grupo ? project.parts.filter((p) => groupOf(p) === a.grupo).map((p) => p.id) : a.ids;
      if (a.grupo && !ids!.length) throw new Error(`No existe el mueble "${a.grupo}".`);
      const r = await F.export3d(project, a.formato, safeName(a.grupo ?? project.name), { ids, up: a.ejeArriba, purchased: !a.sinComprados });
      return { ...write(r.files), piezas: r.count, avisos: r.warnings };
    });

  kit.files('export_drawing',
    'Exporta un dibujo 2D como DWG (AutoCAD) o HPGL .plt (plotter y cortadoras, 1:1) en la carpeta export/ de los datos. Para DXF usa export_dxf y para PDF export_pdf. version del DWG: 2013 por omisión. EN: export a drawing as DWG or HPGL.',
    { drawing: z.string().optional().describe('Id o nombre del dibujo (se puede omitir si hay uno solo)'), formato: z.enum(['dwg', 'plt']), version: z.enum(['2000', '2004', '2010', '2013', '2018']).optional() },
    async (a) => {
      const F = await loadFormats(), d = pickDrawing(store.readProject().project, a.drawing);
      return write([await F.exportDrawing(d, a.formato, safeName(d.name), a.version ?? '2013')]);
    });
}
