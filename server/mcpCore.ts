import { z } from 'zod';
import type { Kit } from './mcpKit';
import type { Store } from './store';
import { applyAutoHardware, budget } from '../src/core/budget';
import { baseHeight } from '../src/core/fittings';
import { applyAutoEdges, edgeMeters } from '../src/core/edges';
import { addCabinet, groupOf, rebuildCabinet, type CabinetOptions } from '../src/core/furniture';
import { fitToRoom } from '../src/core/layout';
import { meshSlim } from '../src/core/mesh';
import { cutList, nest } from '../src/core/nesting';
import { planSummary } from '../src/core/rooms';
import { boundsOf } from '../src/core/solids';
import { cleanMm } from '../src/core/units';
import { validateCabinetOptions, validateEdgeRound } from '../src/core/validate';
import { hingeValues, slideValues } from './mcpDesign';
import { defaultHardware, type CabinetSpec, type Project } from '../src/core/types';

/** Herramientas que solo trabajan sobre el proyecto en memoria (sin disco ni ventana): las comparten el MCP de escritorio (mcp.ts) y el de la versión en línea (online/servidor/herramientas.ts). */

const groupBox = (project: Project, group: string) => {
  const parts = project.parts.filter((p) => groupOf(p) === group);
  if (!parts.length) return null;
  const { min, max, size } = boundsOf(parts); // caja envolvente con los giros de las piezas
  return { parts, min, max, size };
};

export type ProjectStore = Pick<Store, 'readProject' | 'updateProject'>;
/** Lectura con herrajes por omisión. */
export const projectView = (store: ProjectStore) => () => {
  const { project } = store.readProject();
  project.hardware ??= defaultHardware();
  return project;
};
/** Edición: lee, aplica, guarda con respaldo y escritura atómica (si `fn` lanza no se escribe nada). */
export const projectEdit = (store: ProjectStore) => <T>(fn: (project: Project) => T): T => store.updateProject((project) => { project.hardware ??= defaultHardware(); return fn(project); });

/** Lectura general: get_project y list_furniture. */
export function registerProjectTools(kit: Kit, store: ProjectStore): void {
  const view = projectView(store);

  kit.read('get_project', 'Devuelve el proyecto (materiales, piezas, espacio, herrajes, acabados, mueble por mueble). Medidas en mm; X ancho, Y alto, Z fondo; el frente mira a +Z. Las piezas pueden llevar giro (rotX/rotY/rotZ) y forma sólida (form, axis, wall, cornerRadius, profile, segments); para solo ver piezas de forma compacta usa list_parts. El plano importado pesa megabytes: por omisión va resumido (usa list_rooms/describe_room); full=true lo incluye completo. EN: project data; plan summarised unless full=true.', { full: z.boolean().optional().describe('Incluir el plano completo (líneas, paneles, techo): muy grande') }, ({ full }) => {
    const whole = view();
    const project = { ...whole, parts: whole.parts.map(meshSlim) }; // las mallas importadas van resumidas (triángulos, bbox), nunca sus vértices
    if (full) return project;
    const { plan, ...rest } = project;
    return { ...rest, plan: planSummary(plan) };
  });

  kit.read('list_furniture', 'Resumen de los muebles (grupos de piezas): nombre, cantidad de piezas, posición y medidas totales. EN: list furniture groups.', {}, () => {
    const project = view();
    const names = [...new Set(project.parts.map(groupOf))];
    return names.map((n) => {
      const b = groupBox(project, n)!;
      return { name: n, parts: b.parts.length, position: b.min, size: b.size, spec: project.cabinets?.[n] };
    });
  });
}

/** Muebles, materiales, capas y espacio. */
export function registerFurnitureTools(kit: Kit, store: ProjectStore): void {
  const edit = projectEdit(store);

  kit.write('set_edge_round', 'Redondea el canto de una pieza plana (media caña / bullnose): edge 0 = canto largo de v mínimo, 2 = de v máximo; radius en mm, máximo la mitad del espesor de la pieza. quitar=true elimina el redondeo. Solo afecta al 3D (el contorno de corte no cambia) y conserva el resto de la forma. EN: round a part edge.',
    { id: z.string(), edge: z.literal([0, 2]).optional(), radius: z.number().positive().optional(), quitar: z.boolean().optional() },
    ({ id, edge, radius, quitar }) => edit((project) => {
      const part = project.parts.find((p) => p.id === id);
      if (!part) throw new Error(`No existe la pieza ${id}`);
      if (quitar) {
        if (part.shape) { delete part.shape.edgeRound; if (!Object.keys(part.shape).length) delete part.shape; }
        return `${id}: redondeo de canto quitado.`;
      }
      if (edge === undefined || radius === undefined) throw new Error('Indica edge (0 o 2) y radius (mm), o quitar=true.');
      const err = validateEdgeRound(part, edge, radius);
      if (err) throw new Error(err);
      part.shape = { ...part.shape, edgeRound: { edge, radius } };
      return `${id}: canto ${edge} redondeado con radio ${radius} mm.`;
    }));

  kit.write('remove_part', 'Elimina una pieza por id. EN: delete a part.', { id: z.string() }, ({ id }) => edit((project) => {
    if (!project.parts.some((p) => p.id === id)) throw new Error(`No existe la pieza ${id}`);
    project.parts = project.parts.filter((p) => p.id !== id);
    return `Pieza ${id} eliminada. Quedan ${project.parts.length}.`;
  }));

  kit.write('remove_furniture', 'Elimina un mueble completo (todas las piezas de un grupo). EN: delete a furniture group.', { group: z.string() }, ({ group }) => edit((project) => {
    const before = project.parts.length;
    project.parts = project.parts.filter((p) => groupOf(p) !== group);
    if (project.cabinets) delete project.cabinets[group];
    return `Se eliminaron ${before - project.parts.length} piezas de "${group}".`;
  }));

  kit.write('move_furniture', 'Mueve un mueble completo: su esquina mínima pasa a la posición dada (mm). Omite un eje para dejarlo igual. EN: move a furniture group.',
    { group: z.string(), x: z.number().optional(), y: z.number().optional(), z: z.number().optional() },
    ({ group, ...pos }) => edit((project) => {
      const b = groupBox(project, group);
      if (!b) throw new Error(`No existe el mueble "${group}"`);
      const target = [pos.x, pos.y, pos.z];
      const delta = target.map((t, i) => (t === undefined ? 0 : t - b.min[i]));
      for (const p of b.parts) p.position = p.position.map((v, i) => cleanMm(v + delta[i])) as [number, number, number];
      return `"${group}" ahora empieza en ${b.min.map((v, i) => cleanMm(v + delta[i])).join(', ')}`;
    }));

  kit.write('add_material', 'Agrega o reemplaza un material de plancha. purchased=true para elementos comprados hechos (no se cortan). EN: add/replace a sheet material.',
    { id: z.string(), name: z.string(), thickness: z.number().positive(), sheetW: z.number().positive().default(2400), sheetH: z.number().positive().default(1200), color: z.string().default('#cccccc'), grain: z.boolean().default(true), price: z.number().optional(), purchased: z.boolean().optional() },
    (m) => edit((project) => {
      project.materials = [...project.materials.filter((x) => x.id !== m.id), m];
      return project.materials;
    }));

  kit.write('set_kerf', 'Define el grosor del corte de la sierra en mm. EN: saw kerf.', { kerf: z.number().min(0) }, ({ kerf }) => edit((project) => { project.kerf = kerf; return `Kerf = ${kerf} mm`; }));

  const cabinetOptions = {
    kind: z.enum(['box', 'corner']).optional().describe('box = mueble recto; corner = esquinero en L (width = brazo en X, wingB = brazo en Z)'),
    wingB: z.number().positive().optional().describe('Esquinero: largo del segundo brazo (Z)'),
    shelves: z.number().int().min(0).optional().describe('Número de entrepaños con reparto uniforme (los reemplaza shelfAt)'),
    shelfAt: z.array(z.number().min(0)).optional().describe('Alturas (mm desde la base del mueble) de la CARA INFERIOR de cada entrepaño; reemplaza el reparto uniforme de shelves. [] la quita. Solo muebles rectos.'),
    rods: z.array(z.number().min(0)).optional().describe('Barras de colgar (tubo de 25 mm): altura (mm desde la base del mueble) de la parte baja de cada barra. [] las quita. Solo muebles rectos.'),
    rodMaterial: z.string().optional().describe('Material comprado (purchased) de la barra; por omisión el del mueble'),
    faceBack: z.boolean().optional().describe('Frente espejado: el frente mira a -Z (mueble pegado a un muro por su lado +Z) y el fondo queda en +Z. No se combina con rebateBack.'),
    material: z.string().optional(), backMaterial: z.string().optional().describe('Material del fondo delgado'), doorMaterial: z.string().optional().describe('Material de puertas/frentes de cajón'),
    drawers: z.number().int().min(0).optional().describe('Cajones (reemplazan a las puertas)'),
    doors: z.number().int().min(0).optional().describe('Número de puertas; 0 u omitido = automático (una cada ~500 mm)'),
    rebateBack: z.boolean().optional().describe('Fondo embutido en un rebaje de 8 mm en laterales, base y tapa'),
    edging: z.boolean().optional().describe('Tapacanto automático (true por omisión)'),
    base: z.object({
      kind: z.enum(['zocalo', 'patas']), height: z.number().min(20).max(1000).describe('Alto de la base (mm)'), setback: z.number().min(0).max(500).optional().describe('Retranqueo del frente (50)'), material: z.string().optional().describe('Material del zócalo'),
      front: z.boolean().optional().describe('Tablero frontal (sí con zócalo, no con patas)'), returns: z.enum(['ambos', 'izq', 'der', 'ninguno']).optional().describe('Laterales del zócalo'), back: z.boolean().optional().describe('Tablero trasero del zócalo'),
      legSize: z.number().min(10).max(200).optional().describe('Diámetro de las patas'), legMaterial: z.string().optional(),
    }).nullable().optional().describe('Zócalo o patas. Con base, height es el alto TOTAL (caja + base). Al agregarla con resize_furniture sin dar height, la caja conserva su medida. null la quita'),
    clearance: z.object({ left: z.number().min(0).max(500).optional(), right: z.number().min(0).max(500).optional(), top: z.number().min(0).max(1000).optional(), back: z.number().min(0).max(500).optional() }).nullable().optional().describe('Holguras (mm) a los muros y al cielo: width, height y depth pasan a ser las medidas del hueco. null las quita'),
    slide: z.string().nullable().optional().describe("Corredera de este mueble (get_hardware_models); '' = medidas de siempre; null = la del proyecto"), slideOptions: z.object(slideValues).nullable().optional().describe('Valores propios de corredera para este mueble'),
    hinge: z.string().nullable().optional().describe('Bisagra de este mueble, igual que slide'), hingeOptions: z.object(hingeValues).nullable().optional().describe('Valores propios de bisagra para este mueble'),
  };
  const clean = <T extends object>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
  /** null = quitar esa opción. */
  const toSpec = <T extends object>(o: T) => Object.fromEntries(Object.entries(clean(o)).map(([k, v]) => [k, v === null ? undefined : v])) as Partial<CabinetSpec>;

  kit.write('add_cabinet',
    'Genera un mueble (laterales, base, tapa, entrepaños) con fondo, puertas o cajones opcionales y tapacanto automático; o un esquinero en L con kind=corner. Opciones: shelfAt (entrepaños a altura fija), rods (barras de colgar para closets), faceBack (frente espejado hacia -Z), rebateBack. Usa x/y/z para ubicarlo (mm); base agrega el zócalo o las patas, slide y hinge aplican las holguras del herraje elegido. El nombre debe ser nuevo. Después se puede cambiar con resize_furniture. EN: generate a cabinet (rods = hanging rails, shelfAt = fixed-height shelves, faceBack = mirrored front).',
    {
      name: z.string().min(1).optional(),
      width: z.number().positive(), height: z.number().positive(), depth: z.number().positive(),
      ...cabinetOptions,
      x: z.number().optional(), y: z.number().optional(), z: z.number().optional(),
    },
    (o) => edit((project) => {
      const name = o.name ?? 'Gabinete';
      if (project.parts.some((p) => groupOf(p) === name)) throw new Error(`Ya existe un mueble llamado "${name}". Elige otro nombre, o usa resize_furniture / remove_furniture.`);
      const opts = { ...o, ...toSpec(o) } as CabinetOptions;
      const err = validateCabinetOptions(project, opts);
      if (err) throw new Error(err);
      const parts = addCabinet(project, { ...opts, name });
      return `Se agregaron ${parts.length} piezas al mueble "${name}": ${parts.map((p) => `${p.id}=${p.name}`).join(', ')}`;
    }));

  kit.write('resize_furniture',
    'Cambia medidas u opciones de un mueble creado con add_cabinet (ancho, alto, fondo, entrepaños, shelfAt, rods, faceBack, cajones, puertas, materiales...) en la misma posición. Regenera sus piezas, así que se pierden las ediciones manuales de ellas. EN: change size/options of a generated cabinet (regenerates its parts).',
    { group: z.string(), width: z.number().positive().optional(), height: z.number().positive().optional(), depth: z.number().positive().optional(), ...cabinetOptions },
    ({ group, ...patch }) => edit((project) => {
      const spec = project.cabinets?.[group];
      if (!spec) throw new Error(`"${group}" no es un mueble generado con add_cabinet.`);
      const change = toSpec(patch), merged: CabinetSpec = { ...spec, ...change };
      if (change.height === undefined) merged.height += baseHeight(merged) - baseHeight(spec); // igual que rebuildCabinet
      const err = validateCabinetOptions(project, merged);
      if (err) throw new Error(err);
      const parts = rebuildCabinet(project, group, change);
      if (!parts) throw new Error(`"${group}" no es un mueble generado con add_cabinet (no se encontraron sus piezas).`);
      return `"${group}" regenerado: ${parts.length} piezas.`;
    }));

  kit.write('fit_to_room', 'Acomoda los muebles en el espacio (requiere set_room): back = pegar al muro del fondo, left/right = pegar el conjunto a un muro, center = centrar, fill = estirar los muebles generados para llenar el ancho del muro. EN: arrange furniture in the room box.',
    { mode: z.enum(['back', 'left', 'right', 'center', 'fill']) },
    ({ mode }) => edit((project) => fitToRoom(project, mode)));

  kit.write('set_layer', 'Asigna una capa propia a un mueble completo (group) o a una pieza (id). Sin layer vuelve a la capa automática. EN: set layer.',
    { group: z.string().optional(), id: z.string().optional(), layer: z.string().optional() },
    ({ group, id, layer }) => edit((project) => {
      const targets = project.parts.filter((p) => (group && groupOf(p) === group) || (id && p.id === id));
      for (const p of targets) { if (layer) p.layer = layer; else delete p.layer; }
      return `${targets.length} piezas ${layer ? `en la capa "${layer}"` : 'con capa automática'}.`;
    }));

  kit.write('clear_parts', 'Borra todas las piezas del proyecto (queda copia en respaldos/). EN: delete all parts.', {}, () => edit((project) => { project.parts = []; project.cabinets = {}; return 'Proyecto vacío.'; }));

  kit.write('set_room',
    'Define el espacio de trabajo simple (caja): ancho del muro, fondo (profundidad) y alto, con una ventana opcional en el muro del fondo (x,y desde la esquina inferior izquierda). Sin argumentos quita el espacio. No confundir con las habitaciones H# del plano (list_rooms). EN: simple room box.',
    { width: z.number().positive().optional(), depth: z.number().positive().optional(), height: z.number().positive().optional(), window: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).optional() },
    (a) => edit((project) => {
      if (a.width === undefined) { delete project.room; return 'Espacio quitado.'; }
      project.room = { width: a.width, depth: a.depth ?? 3000, height: a.height ?? 2400, window: a.window };
      return project.room;
    }));
}

/** Tapacanto, precios, presupuesto, lista de cortes y distribución en planchas. */
export function registerBudgetTools(kit: Kit, store: ProjectStore): void {
  const view = projectView(store), edit = projectEdit(store);

  kit.write('auto_edges', 'Aplica tapacanto automático (puertas por 4 cantos, el resto por el canto frontal). Con group solo a ese mueble. EN: auto edge banding.', { group: z.string().optional() }, ({ group }) => edit((project) => {
    const n = applyAutoEdges(project, group);
    const meters = project.parts.reduce((s, p) => s + edgeMeters(p), 0);
    return `Tapacanto aplicado a ${n} piezas. Total: ${meters.toFixed(2)} m.`;
  }));

  kit.write('set_prices', 'Define precios: por plancha de un material, tapacanto por metro y precio/cantidad de herrajes (por id: bisagra, manija, soporte, corredera, tornillos). EN: set prices.',
    {
      materials: z.array(z.object({ id: z.string(), price: z.number().min(0) })).optional(), edgePrice: z.number().min(0).optional(),
      hardware: z.array(z.object({ id: z.string(), price: z.number().min(0).optional(), qty: z.number().min(0).optional() })).optional(),
    },
    (a) => edit((project) => {
      for (const m of a.materials ?? []) { const x = project.materials.find((k) => k.id === m.id); if (!x) throw new Error(`Material desconocido: ${m.id}`); x.price = m.price; }
      if (a.edgePrice !== undefined) project.edgePrice = a.edgePrice;
      for (const h of a.hardware ?? []) {
        const x = project.hardware!.find((k) => k.id === h.id);
        if (!x) throw new Error(`Herraje desconocido: ${h.id}. Ids: ${project.hardware!.map((k) => k.id).join(', ')}`);
        if (h.price !== undefined) x.price = h.price;
        if (h.qty !== undefined) x.qty = h.qty;
      }
      return 'Precios actualizados.';
    }));

  kit.write('calc_hardware', 'Calcula las cantidades de herrajes (bisagras, manijas, soportes de repisa, correderas) a partir del diseño y las guarda. EN: compute hardware quantities.', {}, () => edit((project) => applyAutoHardware(project)));

  kit.read('get_budget', 'Presupuesto: planchas, tapacanto y herrajes con sus precios y el total. EN: budget.', {}, () => budget(view()));

  kit.read('get_cutlist', 'Lista de cortes agrupada por material y medida, con tapacanto. Las formas sólidas (tubo, cilindro, prisma, revolución; ver add_part) no se cortan de planchas y no aparecen aquí: están en get_solids. EN: cut list (non-box solids are in get_solids).', {}, () => cutList(view()));

  kit.read('optimize_cuts', 'Distribuye las piezas (cajas; las formas sólidas quedan fuera, ver get_solids) en planchas con cortes de guillotina y reporta planchas, aprovechamiento, posiciones, secuencia de cortes y advertencias. EN: sheet nesting.', {}, () => {
    const r = nest(view());
    return {
      sheets: r.sheets.map((s) => ({ material: s.material.name, sheet: s.index, size: [s.material.sheetW, s.material.sheetH], ...(s.stock?.offcut ? { offcut: true } : {}), efficiency: `${(s.efficiency * 100).toFixed(1)}%`, placements: s.placements, cuts: s.cuts })),
      totalSheets: r.sheets.length,
      unplaced: r.unplaced.map((p) => p.name),
      warnings: r.warnings,
    };
  });
}
