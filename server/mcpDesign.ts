import { z } from 'zod';
import type { Kit } from './mcpKit';
import { projectEdit, projectView, type ProjectStore } from './mcpCore';
import { checkDesign, checkSummary } from '../src/core/designCheck';
import { groupOf } from '../src/core/furniture';
import { hingeLibrary, minGapOf, patchFittings, slideLibrary } from '../src/core/fittings';

const mm = (max: number) => z.number().min(0).max(max);
/** Valores de una corredera, todos personalizables. */
export const slideValues = {
  type: z.enum(['lateral', 'oculta', 'otra']).optional(),
  lengths: z.array(z.number().min(100).max(2000)).max(40).optional().describe('Largos que se venden (mm); [] = cualquier largo'),
  side: mm(100).optional().describe('Holgura por lado entre la caja y el lateral'), top: mm(500).optional().describe('Holgura sobre la caja'), bottom: mm(500).optional().describe('Holgura bajo la caja'), rear: mm(500).optional().describe('Holgura detrás de la caja'),
  load: mm(1000).optional().describe('Carga máxima (kg)'), note: z.string().max(300).optional(),
};
export const hingeValues = {
  overlay: mm(50).optional().describe('Recubrimiento: cuánto tapa la puerta el canto del lateral'), angle: z.number().min(30).max(270).optional().describe('Grados de apertura'),
  between: mm(50).optional().describe('Holgura entre puertas'), margin: mm(50).optional().describe('Holgura arriba y abajo de la puerta'),
  counts: z.array(z.object({ upTo: z.number().positive().optional(), qty: z.number().int().min(1).max(20) })).min(1).max(10).optional().describe('Bisagras por alto de puerta, creciente; el último tramo sin upTo: [{"upTo":900,"qty":2},{"qty":3}]'), note: z.string().max(300).optional(),
};
const id = z.string().regex(/^[\w-]{1,40}$/);

/** Revisión del diseño y herrajes personalizables. Las comparten el MCP de escritorio y el de la versión en línea. */
export function registerDesignTools(kit: Kit, store: ProjectStore): void {
  const view = projectView(store), edit = projectEdit(store);

  kit.read('check_design', 'Revisa el diseño antes de cortar: piezas que se cruzan o están sueltas, cajones separados de su frente o que no salen, puertas que no abren, falta de holgura al cielo o entre muros, muebles sin apoyo y herrajes que no calzan. Es informativa: no cambia nada. Úsala después de crear o modificar muebles y corrige los errores; los avisos se consultan con la persona. EN: design check before cutting.',
    { group: z.string().optional().describe('Solo lo que afecta a este mueble') }, ({ group }) => {
      const c = checkDesign(view()), list = group === undefined ? c.findings : c.findings.filter((f) => f.groups.includes(group) || f.title.includes(`«${group}»`));
      if (group !== undefined && !view().parts.some((p) => groupOf(p) === group)) throw new Error(`No existe el mueble "${group}"`);
      return { resumen: checkSummary({ ...c, findings: list, errors: list.filter((f) => f.severity === 'error').length, warnings: list.filter((f) => f.severity === 'aviso').length, notes: list.filter((f) => f.severity === 'dato').length }),
        hallazgos: list.map((f) => ({ gravedad: f.severity, tipo: f.code, muebles: f.groups, titulo: f.title, detalle: f.detail, solucion: f.fix, piezas: f.parts.length > 40 ? [...f.parts.slice(0, 40), `y ${f.parts.length - 40} más`] : f.parts })), noRevisado: c.limits };
    });

  kit.read('get_hardware_models', 'Correderas y bisagras disponibles con sus holguras, las elegidas para el proyecto y en cada mueble, y las holguras mínimas al cielo y a los muros que exige check_design. Los modelos incluidos son genéricos: hay que confirmar sus valores con la ficha del fabricante. EN: drawer slide and hinge library.', {}, () => {
    const p = view(), own = (l: { id: string }[] | undefined, i: string) => !!l?.some((m) => m.id === i);
    return {
      proyecto: { slide: p.fittings?.slide ?? null, hinge: p.fittings?.hinge ?? null }, holgurasMinimas: minGapOf(p),
      correderas: slideLibrary(p).map((m) => ({ ...m, propia: own(p.fittings?.slides, m.id) })), bisagras: hingeLibrary(p).map((m) => ({ ...m, propia: own(p.fittings?.hinges, m.id) })),
      muebles: Object.entries(p.cabinets ?? {}).filter(([, c]) => c.slide !== undefined || c.hinge !== undefined || c.slideOptions || c.hingeOptions).map(([mueble, c]) => ({ mueble, slide: c.slide, slideOptions: c.slideOptions, hinge: c.hinge, hingeOptions: c.hingeOptions })),
    };
  });

  kit.write('set_hardware_models', 'Elige la corredera y la bisagra del proyecto, crea o cambia modelos de la biblioteca (con los valores de la ficha del fabricante; no los inventes) y define holguras mínimas. No regenera los muebles: para aplicarlo usa resize_furniture en cada uno. Para un solo mueble usa slide, hinge, slideOptions y hingeOptions de resize_furniture. EN: choose/edit drawer slides and hinges.',
    {
      slide: z.string().optional().describe("Id de la corredera del proyecto; '' = medidas de siempre"), hinge: z.string().optional().describe("Id de la bisagra del proyecto; '' = medidas de siempre"),
      saveSlide: z.object({ id, name: z.string().min(1).max(80).optional(), ...slideValues }).optional().describe('Crea o modifica una corredera'), saveHinge: z.object({ id, name: z.string().min(1).max(80).optional(), ...hingeValues }).optional().describe('Crea o modifica una bisagra'),
      removeSlide: id.optional(), removeHinge: id.optional(),
      minGap: z.object({ ceiling: mm(1000).optional(), wall: mm(1000).optional() }).optional().describe('Holgura mínima al cielo y entre muros que exige check_design'),
    },
    (a) => edit((p) => { patchFittings(p, a); return `Herrajes guardados: corredera ${p.fittings?.slide ?? 'sin elegir'}, bisagra ${p.fittings?.hinge ?? 'sin elegir'}. Los muebles que ya existen conservan sus medidas hasta regenerarlos con resize_furniture.`; }));
}
