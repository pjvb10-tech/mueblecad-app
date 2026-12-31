import './sin-eval';
import { z, type ZodRawShape } from 'zod';
import type { Kit } from '../../server/mcpKit';
import { registerFurnitureTools } from '../../server/mcpCore';
import { registerPartTools } from '../../server/mcpParts';
import { rebuildCabinet } from '../../src/core/furniture';
import type { CabinetSpec, Project } from '../../src/core/types';
import { validateCabinetOptions } from '../../src/core/validate';

/**
 * Las mismas funciones que usan los agentes (server/mcp*.ts), sobre el proyecto que se edita en la página: así una regla nueva vale para los dos.
 * El servidor vuelve a validar todo al guardar.
 */
let actual: Project | null = null;
const almacen = { readProject: () => ({ rev: 0, project: actual! }), updateProject: <T>(f: (p: Project) => T): T => f(actual!) };
const ops = new Map<string, (args: unknown) => unknown>();
const tomar = (nombre: string, _d: string, forma: ZodRawShape, f: (a: any) => unknown) => { const e = z.object(forma); ops.set(nombre, (a) => { const r = e.safeParse(a); if (!r.success) throw new Error('Revisa los valores: alguno falta o no es válido.'); return f(r.data); }); };
const nada = () => {};
const kit = { read: nada, write: tomar, files: nada } as unknown as Kit;
registerPartTools(kit, almacen);
registerFurnitureTools(kit, almacen);

export type Operacion = 'add_cabinet' | 'move_furniture' | 'remove_furniture' | 'add_part' | 'update_part' | 'remove_part';
export function operar<T = unknown>(p: Project, nombre: Operacion, args: object): T {
  actual = p;
  try { return ops.get(nombre)!(args) as T; } finally { actual = null; }
}

/** Regenera un mueble en su lugar. A diferencia de resize_furniture admite quitar una opción (undefined), como el fondo o los frentes. */
export function regenerar(p: Project, mueble: string, cambio: Partial<CabinetSpec>) {
  const spec = p.cabinets?.[mueble];
  if (!spec) throw new Error('Este mueble no se hizo con el generador: cambia sus piezas una por una.');
  const final = { ...spec, ...cambio };
  if (!('height' in cambio) || cambio.height === undefined) final.height = spec.height + (final.base?.height ?? 0) - (spec.base?.height ?? 0);
  validarMueble(p, final);
  if (cambio.height === undefined) { const { height: _, ...resto } = cambio; cambio = resto; }
  if (!rebuildCabinet(p, mueble, cambio)) throw new Error('No se encontraron las piezas de este mueble.');
}

/** Lanza el motivo, en palabras de la página, si el generador no puede hacer ese mueble. */
export function validarMueble(p: Project, spec: CabinetSpec) { const e = validateCabinetOptions(p, spec); if (e) throw new Error(traducir(e)); }

const CAMPOS: [RegExp, string][] = [[/\bwidth\b/g, 'el ancho'], [/\bheight\b/g, 'el alto'], [/\bdepth\b/g, 'el fondo'], [/\bshelfAt\b/g, 'las alturas de las repisas'], [/\brods\b/g, 'las barras de colgar'], [/\bshelves\b/g, 'las repisas'], [/\bdrawers\b/g, 'los cajones'], [/\bdoors\b/g, 'las puertas']];
/** Los avisos del generador nombran sus parámetros en inglés, para los agentes. */
export function traducir(m: string): string {
  if (/faceBack no se combina/.test(m)) return 'El fondo embutido no se puede usar con el frente mirando hacia atrás: elige uno de los dos.';
  if (/solo existen en muebles rectos/.test(m)) return 'Las barras, las repisas a alturas fijas y el frente hacia atrás solo existen en muebles rectos.';
  const t = CAMPOS.reduce((s, [r, x]) => s.replace(r, x), m);
  return t.charAt(0).toUpperCase() + t.slice(1);
}
