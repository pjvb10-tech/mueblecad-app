import { gunzipSync } from 'node:zlib';
import { parseMcad, serializeMcad } from '../../src/core/mcad';
import { defaultProject, type Part, type Project } from '../../src/core/types';
import { validateCabinetOptions } from '../../src/core/validate';
import { groupOf } from '../../src/core/furniture';
import { aplicarParche, type Parche } from '../parche';
import type { BD } from './bd';
import { contar, Fallo } from './comun';
import type { Limites } from './limites';
import type { Proyectos } from './proyectos';

/** Cómo aparece en el historial. Sin «: », que distingue lo que hace un agente. */
export const MOTIVO = 'Edición en la página';

const esObjeto = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const texto = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const mal = () => new Fallo(400, 'La petición no es válida.');

/** Comprueba la forma del parche. El contenido se valida después, con el proyecto ya cambiado. */
function leerParche(v: unknown): Parche {
  if (!esObjeto(v)) throw mal();
  for (const k of Object.keys(v)) if (!['nuevas', 'cambiadas', 'quitadas', 'muebles', 'espacio', 'nombre'].includes(k)) throw mal();
  const { nuevas, cambiadas, quitadas, muebles, espacio, nombre } = v;
  if (nuevas !== undefined && !(Array.isArray(nuevas) && nuevas.every((p) => esObjeto(p) && /^[\w-]{1,60}$/.test(String(p.id))))) throw mal();
  if (cambiadas !== undefined && !(esObjeto(cambiadas) && Object.values(cambiadas).every(esObjeto))) throw mal();
  if (quitadas !== undefined && !(Array.isArray(quitadas) && quitadas.every((x) => typeof x === 'string'))) throw mal();
  if (muebles !== undefined && !(esObjeto(muebles) && Object.values(muebles).every((x) => x === null || esObjeto(x)))) throw mal();
  if (espacio !== undefined && espacio !== null && !esObjeto(espacio)) throw mal();
  if (nombre !== undefined && !texto(nombre, 120)) throw new Fallo(422, 'El nombre del proyecto debe tener entre 1 y 120 caracteres.');
  return v as Parche;
}

const medida = (v: unknown, min = 1) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= 100_000;
/** Lo que se tocó tiene que quedar bien: un dato raro que ya estaba en el archivo no impide editar lo demás. */
function comprobar(p: Project, x: Parche) {
  const tocadas = new Set([...(x.nuevas ?? []).map((q) => q.id), ...Object.keys(x.cambiadas ?? {})]), materiales = new Set(p.materials.map((m) => m.id));
  for (const q of p.parts as Part[]) {
    if (!tocadas.has(q.id)) continue;
    if (!texto(q.name, 200) || (q.group !== undefined && !texto(q.group, 200))) throw new Fallo(422, 'Cada pieza necesita un nombre de hasta 200 caracteres.');
    if (!materiales.has(q.material)) throw new Fallo(422, `El material de «${q.name}» no está en el proyecto.`);
    if (Array.isArray(q.size) && Array.isArray(q.position) && (q.size.some((n) => n > 100_000) || q.position.some((n) => Math.abs(n) > 1_000_000))) throw new Fallo(422, `«${q.name}» tiene una medida o una posición demasiado grande.`);
  }
  const grupos = new Set(p.parts.map(groupOf));
  for (const [k, c] of Object.entries(x.muebles ?? {})) {
    if (!c) continue;
    if (!grupos.has(k)) throw new Fallo(422, `El mueble «${k}» no tiene piezas.`);
    const e = validateCabinetOptions(p, c);
    if (e) throw new Fallo(422, `«${k}»: ${e}`);
  }
  if (x.espacio) {
    const r = x.espacio;
    if (![r.width, r.depth, r.height].every((n) => medida(n, 100))) throw new Fallo(422, 'El espacio necesita ancho, fondo y alto entre 100 y 100.000 mm.');
    if (r.window && ![r.window.x, r.window.y, r.window.w, r.window.h].every((n) => medida(n, 0))) throw new Fallo(422, 'La ventana del espacio no es válida.');
  }
}

/** Edición en la página, solo de quien es dueño: `proyectos` busca cada proyecto por su usuario. Un enlace o un proyecto compartido no llegan aquí. */
export function crearEdicion(bd: BD, lim: Limites, proyectos: Proyectos) {
  /** El proyecto completo, tal como está guardado, con su revisión. */
  async function abrir(req: Request, usuario: string, id: string): Promise<Response> {
    const { revision, huella, datos } = await proyectos.paraEditar(usuario, id), gzip = /\bgzip\b/.test(req.headers.get('accept-encoding') ?? '');
    return new Response(new Uint8Array(gzip ? datos : gunzipSync(datos)), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', vary: 'Cookie, Accept-Encoding', 'x-revision': String(revision), 'x-huella': huella, ...(gzip ? { 'content-encoding': 'gzip' } : {}) } });
  }
  /** Guarda lo que cambió desde `revision`. Si el proyecto ya no está en ella, no se guarda nada (409) y la página junta los cambios. */
  async function guardar(usuario: string, id: string, d: { revision?: unknown; cambios?: unknown }): Promise<{ revision: number; huella: string }> {
    if (!Number.isInteger(d.revision) || (d.revision as number) < 1) throw mal();
    const x = leerParche(d.cambios);
    if (await contar(bd.q, `editar:${usuario}`, 60) > lim.edicionesPorMinuto) throw new Fallo(429, 'Demasiados cambios seguidos. Se guardarán en un momento.');
    const r = await proyectos.modificar(usuario, id, { revision: d.revision as number, motivo: MOTIVO, tanda: lim.tandaMin }, (e) => {
      aplicarParche(e.project, x);
      comprobar(e.project, x);
      parseMcad(serializeMcad(e.project)); // las mismas reglas que al subir un archivo
    });
    return { revision: r.revision, huella: await proyectos.huellaDe(id, r.revision) };
  }
  async function nuevo(usuario: string, nombre: unknown): Promise<string> {
    if (!texto(nombre, 120)) throw new Fallo(422, 'Escribe un nombre de hasta 120 caracteres.');
    return proyectos.crear(usuario, { project: { ...defaultProject(), name: (nombre as string).trim() }, catalogo: [], notas: [] });
  }
  return { abrir, guardar, nuevo };
}
