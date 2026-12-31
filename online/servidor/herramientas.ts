import { z, type ZodRawShape } from 'zod';
import { registerBudgetTools, registerFurnitureTools, registerProjectTools } from '../../server/mcpCore';
import { registerCutToolsWith } from '../../server/mcpCutTools';
import { registerDesignTools } from '../../server/mcpDesign';
import { registerFinishTools } from '../../server/mcpFinish';
import type { Kit } from '../../server/mcpKit';
import { registerPartTools } from '../../server/mcpParts';
import { registerRoomTools } from '../../server/mcpRooms';
import { parseLibrary } from '../../src/core/cutProfiles';
import { groupOf } from '../../src/core/furniture';
import { planSummary } from '../../src/core/rooms';
import type { Project } from '../../src/core/types';
import { espacioLibre, medirDistancia, medirHabitacion, medirMueble } from '../medidas';
import { leerNotas } from '../publico';
import type { Estado } from './proyectos';

/**
 * Herramientas de los agentes en línea. Las de proyecto son las mismas funciones del MCP de escritorio (server/mcp*.ts): se registran aquí con un
 * almacén que apunta al proyecto que se está atendiendo, en memoria. Solo entran las de la lista `REUTILIZADAS`; lo que no está en ella
 * (archivos, rutas, importaciones, dibujo 2D, captura de pantalla…) no existe en línea aunque se agregue al escritorio.
 */
export type Modo = 'leer' | 'escribir';
export interface Herramienta {
  nombre: string; titulo: string; modo: Modo; descripcion: string; forma: ZodRawShape;
  /** Puede borrar o reemplazar trabajo existente. */
  destruye?: boolean;
  /** También sobre proyectos compartidos, que son la versión pública: sin precios, planchas ni ajustes de corte. */
  compartidos?: boolean;
  /** Trabaja sobre el estado del proyecto, en memoria y sin esperas. */
  hacer: (args: any, e: Estado) => unknown;
}

const REUTILIZADAS: Record<string, { titulo: string; destruye?: boolean; compartidos?: boolean; nota?: string; sin?: string[] }> = {
  list_furniture: { titulo: 'Ver muebles', compartidos: true },
  list_parts: { titulo: 'Ver piezas', compartidos: true },
  get_solids: { titulo: 'Ver perfiles y sólidos', compartidos: true },
  list_rooms: { titulo: 'Ver habitaciones', compartidos: true },
  describe_room: { titulo: 'Describir una habitación', compartidos: true },
  list_openings: { titulo: 'Ver puertas y ventanas', compartidos: true },
  list_textures: { titulo: 'Ver texturas del proyecto', compartidos: true, nota: 'En línea son solo las que ya usa el proyecto y los colores agregados con add_color; las imágenes nuevas se suben desde el panel.' },
  get_finishes: { titulo: 'Ver acabados', compartidos: true },
  estimate_tiles: { titulo: 'Estimar cerámicas', compartidos: true, sin: ['optimize'] },
  get_cutlist: { titulo: 'Lista de cortes' },
  optimize_cuts: { titulo: 'Distribuir en planchas' },
  get_cut_report: { titulo: 'Pérdidas del corte' },
  get_cut_settings: { titulo: 'Ver ajustes de corte' },
  get_budget: { titulo: 'Presupuesto' },
  check_design: { titulo: 'Revisar el diseño' },
  get_hardware_models: { titulo: 'Ver correderas y bisagras' },
  set_hardware_models: { titulo: 'Elegir correderas y bisagras' },
  add_part: { titulo: 'Agregar una pieza' },
  update_part: { titulo: 'Cambiar una pieza' },
  batch_parts: { titulo: 'Cambiar varias piezas', destruye: true },
  remove_part: { titulo: 'Quitar una pieza', destruye: true },
  add_cabinet: { titulo: 'Crear un mueble' },
  resize_furniture: { titulo: 'Cambiar medidas de un mueble', destruye: true },
  move_furniture: { titulo: 'Mover un mueble' },
  remove_furniture: { titulo: 'Quitar un mueble', destruye: true },
  add_material: { titulo: 'Agregar o cambiar un material' },
  set_room: { titulo: 'Definir el espacio' },
  set_room_name: { titulo: 'Nombrar una habitación' },
  set_finish: { titulo: 'Poner un acabado' },
  clear_finish: { titulo: 'Quitar un acabado', destruye: true },
  auto_edges: { titulo: 'Tapacanto automático' },
  set_prices: { titulo: 'Poner precios' },
  set_cut_settings: { titulo: 'Cambiar ajustes de corte' },
};

let actual: Estado | null = null;
const estado = () => { if (!actual) throw new Error('Sin proyecto.'); return actual; };
const almacen = {
  readProject: () => ({ rev: 0, project: estado().project }),
  updateProject: <T>(fn: (p: Project) => T): T => fn(estado().project),
};
/** Las funciones de escritorio son síncronas: el estado se fija solo mientras corre una, así que dos peticiones a la vez no se mezclan. */
function con<T>(e: Estado, f: () => T): T {
  actual = e;
  try {
    const r = f();
    if (r instanceof Promise) throw new Error('Herramienta no admitida en línea.');
    return r;
  } finally { actual = null; }
}

function reutilizar(): Herramienta[] {
  const lista: Herramienta[] = [];
  const tomar = (modo: Modo | 'archivos') => (nombre: string, descripcion: string, forma: ZodRawShape, fn: (a: any) => unknown) => {
    if (!Object.hasOwn(REUTILIZADAS, nombre)) return;
    if (modo === 'archivos') throw new Error(`${nombre} escribe archivos: no puede ir en línea.`);
    const r = REUTILIZADAS[nombre];
    lista.push({
      nombre, titulo: r.titulo, modo, destruye: r.destruye, compartidos: r.compartidos,
      descripcion: descripcion.replace(' (texturas/catalogo.json)', '') + (r.nota ? ` ${r.nota}` : ''),
      forma: Object.fromEntries(Object.entries(forma).filter(([k]) => !r.sin?.includes(k))),
      hacer: (a, e) => con(e, () => fn(a)),
    });
  };
  const kit = { read: tomar('leer'), write: tomar('escribir'), files: tomar('archivos') } as unknown as Kit;
  registerProjectTools(kit, almacen);
  registerPartTools(kit, almacen);
  registerFurnitureTools(kit, almacen);
  registerBudgetTools(kit, almacen);
  registerDesignTools(kit, almacen);
  registerFinishTools(kit, almacen, { readCatalog: () => estado().catalogo } as never);
  registerRoomTools(kit, almacen);
  registerCutToolsWith(kit, almacen, { read: () => parseLibrary(null), edit: () => { throw new Error('No disponible en línea.'); } });
  const faltan = Object.keys(REUTILIZADAS).filter((n) => !lista.some((h) => h.nombre === n));
  if (faltan.length) throw new Error(`Herramientas que ya no existen: ${faltan.join(', ')}`);
  return lista;
}

const sala = z.string().regex(/^H\d{1,3}$/).describe('Clave de la habitación (H1, H2…; ver list_rooms)');
const punto = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const extremo = z.object({
  mueble: z.string().optional().describe('Nombre del mueble (list_furniture)'), pieza: z.string().optional().describe('Id de pieza (list_parts)'),
  muro: z.string().optional().describe('Clave P# o I# (measure_room)'), vano: z.string().optional().describe('Clave D#, V# o A# (list_openings)'), punto: punto.optional().describe('[x, y, z] en mm'),
}).describe('Indica solo uno de los campos');
const LIM_NOTAS = { notas: 30, textoNota: 200 };

const PROPIAS: Herramienta[] = [
  {
    nombre: 'get_project', titulo: 'Resumen de un proyecto', modo: 'leer', compartidos: true, forma: {},
    descripcion: 'Resumen de un proyecto: materiales, espacio, plano, acabados, herrajes y cuántas piezas y muebles tiene. Medidas en mm; X ancho, Y alto, Z fondo; el frente mira a +Z. Las piezas se consultan con list_parts y los muebles con list_furniture.',
    hacer: (_a, { project: p, notas }) => ({
      nombre: p.name, piezas: p.parts.length, muebles: new Set(p.parts.map(groupOf)).size, materiales: p.materials.map(({ texture, sheetW, sheetH, ...m }) => ({ ...m, ...(sheetW ? { sheetW, sheetH } : {}), ...(texture ? { conFoto: true } : {}) })), // en lo compartido no hay medida de plancha
      espacio: p.room ?? null, plano: planSummary(p.plan), acabados: p.finishes ?? {}, herrajes: p.hardware, notas: notas.length,
    }),
  },
  {
    nombre: 'list_notes', titulo: 'Ver notas', modo: 'leer', compartidos: true, forma: {},
    descripcion: 'Notas para quien construye, numeradas. «porDefinir» indica que el acabado de ese muro todavía no está decidido.',
    hacer: (_a, { notas }) => notas.map((n, i) => ({ numero: i + 1, ...n })),
  },
  {
    nombre: 'measure_room', titulo: 'Medir una habitación', modo: 'leer', compartidos: true,
    forma: { room: sala, muro: z.string().optional().describe('Solo ese muro (P# o I#)') },
    descripcion: 'Mide una habitación: superficie de piso, perímetro, alto, volumen y, muro por muro, largo y superficie con y sin puertas y ventanas.',
    hacer: (a, { project }) => medirHabitacion(project, a.room, a.muro),
  },
  {
    nombre: 'measure_distance', titulo: 'Medir una distancia', modo: 'leer', compartidos: true, forma: { desde: extremo, hasta: extremo },
    descripcion: 'Distancia entre dos muebles, piezas, muros, vanos o puntos: hueco libre por eje, distancia más corta y de centro a centro. Usa la caja envolvente de cada cosa.',
    hacer: (a, { project }) => medirDistancia(project, a.desde, a.hasta),
  },
  {
    nombre: 'measure_furniture', titulo: 'Medir un mueble', modo: 'leer', compartidos: true, forma: { mueble: z.string().describe('Nombre del mueble (list_furniture)') },
    descripcion: 'Medidas de un mueble, su altura desde el piso y el espacio libre que tiene hasta los muros, los muebles vecinos y el cielo.',
    hacer: (a, { project }) => medirMueble(project, a.mueble),
  },
  {
    nombre: 'free_space', titulo: 'Medir el espacio libre', modo: 'leer', compartidos: true,
    forma: { room: sala, hastaAltura: z.number().min(50).max(10000).optional().describe('Solo estorba lo que está por debajo de esta altura (mm); 2000 por omisión'), ancho: z.number().positive().max(100000).optional(), fondo: z.number().positive().max(100000).optional() },
    descripcion: 'Espacio libre de una habitación: superficie sin muebles y el mayor rectángulo despejado. Con ancho y fondo (mm) dice si cabe algo de ese tamaño y dónde.',
    hacer: (a, { project }) => espacioLibre(project, a.room, a),
  },
  {
    nombre: 'rename_project', titulo: 'Cambiar el nombre del proyecto', modo: 'escribir', forma: { nombre: z.string().trim().min(1).max(120) }, descripcion: 'Cambia el nombre de un proyecto.',
    hacer: (a, e) => { e.project.name = a.nombre; return `Ahora se llama «${a.nombre}».`; },
  },
  {
    nombre: 'save_note', titulo: 'Guardar una nota', modo: 'escribir',
    forma: { numero: z.number().int().positive().optional().describe('Nota que se reemplaza (list_notes); sin él se agrega una nueva'), texto: z.string().min(1).max(200), room: sala.optional(), muro: z.string().optional().describe('Clave P# o I# de un muro de esa habitación (measure_room)'), porDefinir: z.boolean().optional().describe('El acabado de ese muro está por definir: se dibuja liso. Requiere room y muro') },
    descripcion: 'Agrega o reemplaza una nota para quien construye, de todo el proyecto, de una habitación o de un muro.',
    hacer: (a, e) => {
      const nueva = { texto: a.texto, hab: a.room, muro: a.muro, porDefinir: a.porDefinir };
      if (a.numero && a.numero > e.notas.length) throw new Error(`No existe la nota ${a.numero}: hay ${e.notas.length}.`);
      if (a.room && !e.project.plan?.rooms?.some((r) => r.id === a.room)) throw new Error(`No existe la habitación ${a.room}.`);
      if (a.muro) medirHabitacion(e.project, a.room, a.muro); // comprueba que el muro sea de esa habitación
      const lista = leerNotas(a.numero ? e.notas.map((n, i) => (i === a.numero - 1 ? nueva : n)) : [...e.notas, nueva], LIM_NOTAS);
      if (typeof lista === 'string') throw new Error(lista);
      e.notas = lista;
      return lista.map((n, i) => ({ numero: i + 1, ...n }));
    },
  },
  {
    nombre: 'remove_note', titulo: 'Quitar una nota', modo: 'escribir', destruye: true, forma: { numero: z.number().int().positive() }, descripcion: 'Quita una nota por su número (list_notes).',
    hacer: (a, e) => {
      if (a.numero > e.notas.length) throw new Error(`No existe la nota ${a.numero}: hay ${e.notas.length}.`);
      e.notas = e.notas.filter((_, i) => i !== a.numero - 1);
      return `Nota quitada. Quedan ${e.notas.length}.`;
    },
  },
  {
    nombre: 'add_color', titulo: 'Agregar un color para muros o pisos', modo: 'escribir',
    forma: { id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/).describe('Identificador nuevo, por ejemplo blanco-hueso'), nombre: z.string().trim().min(1).max(80), color: z.string().regex(/^#[0-9a-fA-F]{6}$/), w: z.number().min(20).max(3000).default(600), h: z.number().min(20).max(3000).default(600), junta: z.number().min(0).max(30).default(0) },
    descripcion: 'Agrega un color liso a las texturas del proyecto para usarlo con set_finish (pintura, o cerámica lisa si se indica junta y medida).',
    hacer: (a, e) => {
      if (e.catalogo.some((c) => c.id === a.id)) throw new Error(`Ya existe la textura ${a.id}.`);
      if (e.catalogo.length >= 100) throw new Error('El proyecto ya tiene 100 texturas.');
      e.catalogo.push({ id: a.id, nombre: a.nombre, categoria: a.junta ? 'ceramica' : 'pintura', color: a.color, w: a.w, h: a.h, junta: a.junta, colorJunta: '#c9c7c1', veta: 0, patron: 'recto' });
      return `Color agregado. Úsalo con set_finish, texture = ${a.id}.`;
    },
  },
];

export const HERRAMIENTAS: Herramienta[] = [...PROPIAS, ...reutilizar()];
