import { effectiveFinishes, facesByWall, parseCatalog, resolveSurface, SIDES, type RoomFinish, type SurfaceFinish, type TextureItem } from '../src/core/finish';
import { layerOf, groupOf } from '../src/core/furniture';
import { openingIds } from '../src/core/ids';
import type { FloorPlan, Material, Part, PlanOpening, Project, Room } from '../src/core/types';

/**
 * Lo que recibe quien abre un enlace. Es una lista blanca: cada campo se copia a mano y con su tipo comprobado, así que lo que no está
 * escrito aquí (precios, herrajes, ajustes de corte, textos sueltos del plano y del cajetín, nombre del archivo de CAD, dibujos 2D,
 * parámetros de los muebles, notas internas de las aberturas…) no sale del servidor, tampoco si se agrega en el futuro.
 */
export interface Nota { texto: string; hab?: string; muro?: string; porDefinir?: boolean }
export interface Publico {
  nombre: string;
  actualizado: string;
  materiales: Pick<Material, 'id' | 'name' | 'thickness' | 'color' | 'grain' | 'purchased' | 'texture'>[];
  piezas: Part[];
  espacio?: Room;
  plano?: FloorPlan;
  acabados: Record<string, RoomFinish>;
  /** Biblioteca de texturas usada; `archivo` es aquí la huella de la imagen, y falta si el dueño no la subió. */
  catalogo: TextureItem[];
  notas: Nota[];
}
/** Subirla al cambiar lo que se publica: las versiones guardadas se rehacen solas al abrirse. */
export const VERSION_PUBLICO = 1;

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : d);
const txt = (v: unknown, max = 120) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, max) : '');
const color = (v: unknown, d = '#cccccc') => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : d);
const lista = (v: unknown): any[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'object' && x !== null) : []);
const nums = (v: unknown, n: number) => Array.from({ length: n }, (_, i) => num((v as unknown[] | undefined)?.[i]));
/** Clave de panel del plano (B05, I02): letras y un número. Un nombre o unas iniciales no tienen esa forma. */
const codigo = (v: unknown) => (typeof v === 'string' && /^[A-Z]{1,2}\d{1,3}$/.test(v) ? v : undefined);
const def = <T extends object>(o: T): T => { for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k]; return o; };

function pieza(project: Project, p: Part): Part {
  const s = p.shape, m = p.mesh;
  return def<Part>({
    id: txt(p.id, 60), name: txt(p.name), size: nums(p.size, 3) as Part['size'], position: nums(p.position, 3) as Part['position'],
    rotX: p.rotX ? num(p.rotX) : undefined, rotY: p.rotY ? num(p.rotY) : undefined, rotZ: p.rotZ ? num(p.rotZ) : undefined,
    form: p.form, axis: p.axis, wall: p.wall === undefined ? undefined : num(p.wall), cornerRadius: p.cornerRadius === undefined ? undefined : num(p.cornerRadius),
    segments: p.segments, profile: p.profile?.map((q) => nums(q, 2) as [number, number]),
    mesh: m && { vertices: num(m.vertices), triangles: num(m.triangles), bbox: nums(m.bbox, 3) as Part['size'], positions: String(m.positions), indices: String(m.indices), hash: txt(m.hash) },
    material: txt(p.material, 60), group: txt(groupOf(p)), layer: txt(layerOf(project, p), 60),
    shape: s && def({
      radius: s.radius === undefined ? undefined : num(s.radius),
      notch: s.notch && { w: num(s.notch.w), h: num(s.notch.h), corner: ([0, 1, 2, 3] as const)[num(s.notch.corner)] ?? 0 },
      holes: s.holes && lista(s.holes).map((h) => ({ x: num(h.x), y: num(h.y), w: num(h.w), h: num(h.h) })),
      edgeRound: s.edgeRound && { edge: s.edgeRound.edge === 2 ? 2 as const : 0 as const, radius: num(s.edgeRound.radius) },
    }),
  });
}

const tipoVano = (v: unknown) => (v === 'window' ? 'window' as const : 'door' as const);

function plano(p: FloorPlan): FloorPlan {
  const h = p.house && { x0: num(p.house.x0), z0: num(p.house.z0), x1: num(p.house.x1), z1: num(p.house.z1) };
  // solo las líneas de la casa: fuera quedan la lámina, el cajetín y las demás vistas del archivo de CAD
  const dentro = (margen: number) => (l: number[]) => !h || (Math.min(l[0], l[2]) >= h.x0 - margen && Math.max(l[0], l[2]) <= h.x1 + margen && Math.min(l[1], l[3]) >= h.z0 - margen && Math.max(l[1], l[3]) <= h.z1 + margen);
  const lineas = (v: unknown) => (Array.isArray(v) ? v : []).map((l) => nums(l, 4));
  const techo = p.roof && lineas(p.roof.lines).filter(dentro(1500));
  return def<FloorPlan>({
    name: '',
    lines: lineas(p.lines).filter(dentro(300)),
    panelH: p.panelH === undefined ? undefined : num(p.panelH),
    house: h,
    openings: lista(p.openings).map((o: PlanOpening) => def<PlanOpening>({ x1: num(o.x1), z1: num(o.z1), x2: num(o.x2), z2: num(o.z2), y: num(o.y), h: num(o.h), kind: tipoVano(o.kind), tag: codigo(o.tag), manual: o.manual ? true : undefined, unknown: o.unknown ? true : undefined })),
    walls: lista(p.walls).map((w) => ({ kind: w.kind === 'MP' ? 'MP' as const : 'MI' as const, x0: num(w.x0), z0: num(w.z0), x1: num(w.x1), z1: num(w.z1) })),
    rooms: lista(p.rooms).map((r) => ({ id: txt(r.id, 10), name: txt(r.name, 60), x0: num(r.x0), z0: num(r.z0), x1: num(r.x1), z1: num(r.z1), cx: num(r.cx), cz: num(r.cz), area: num(r.area) })),
    panels: lista(p.panels).map((e) => def({
      w: num(e.w), h: num(e.h), tags: (Array.isArray(e.tags) ? e.tags : []).map(codigo).filter((t: unknown): t is string => !!t),
      at: e.at && { x1: num(e.at.x1), y1: num(e.at.y1), x2: num(e.at.x2), y2: num(e.at.y2) },
      lines: lineas(e.lines), texts: [],
      openings: lista(e.openings).map((o) => ({ x0: num(o.x0), x1: num(o.x1), y: num(o.y), h: num(o.h), kind: tipoVano(o.kind) })),
    })),
    // sin las claves de los paneles de techo: H21 o T22 se confundirían con las de las habitaciones
    roof: p.roof && techo?.length ? def({ lines: techo, thickness: p.roof.thickness === undefined ? undefined : num(p.roof.thickness) }) : undefined,
  });
}

function espacio(r: Room): Room {
  return def<Room>({
    width: num(r.width), depth: num(r.depth), height: num(r.height), wall: r.wall === undefined ? undefined : num(r.wall),
    window: r.window && { x: num(r.window.x), y: num(r.window.y), w: num(r.window.w), h: num(r.window.h) },
    openings: r.openings && lista(r.openings).map((o) => ({ wall: (['back', 'front', 'left', 'right'] as const).find((w) => w === o.wall) ?? 'back', a: num(o.a), b: num(o.b), y: num(o.y), h: num(o.h), kind: tipoVano(o.kind) })),
  });
}

function superficie(s: SurfaceFinish): SurfaceFinish {
  const n = (v: unknown) => (typeof v === 'number' ? num(v) : undefined);
  return def<SurfaceFinish>({ tex: txt(s.tex, 60), w: n(s.w), h: n(s.h), junta: n(s.junta), colorJunta: s.colorJunta ? color(s.colorJunta) : undefined, veta: s.veta === 90 ? 90 : s.veta === 0 ? 0 : undefined, patron: s.patron === 'trabado' ? 'trabado' : s.patron === 'recto' ? 'recto' : undefined, dx: n(s.dx), dy: n(s.dy), altura: n(s.altura) });
}
const superficies = (f: RoomFinish) => [f.floor, f.walls, ...SIDES.map((l) => f.walls?.lados?.[l])].filter((s): s is SurfaceFinish => !!s?.tex);

/** Texturas que usa el proyecto y cuáles faltan: entradas del catálogo (no vienen en el .mcad) e imágenes por subir. */
export function texturasUsadas(project: Project, catalogo: TextureItem[]) {
  const eff = effectiveFinishes(project, catalogo);
  const usadas = [...new Set(Object.values(eff.finishes).flatMap((f) => superficies(f ?? {})).map((s) => s.tex))];
  const items = eff.catalog.filter((c) => usadas.includes(c.id));
  return { eff, usadas, items, sinCatalogo: usadas.filter((id) => !items.some((c) => c.id === id)), archivos: [...new Set(items.flatMap((c) => c.archivo ?? []))] };
}

/** Muros que rodean cada habitación, para elegir dónde va una nota. */
export function murosPorHabitacion(p: FloorPlan | undefined) {
  if (!p?.walls?.length) return [];
  return (p.rooms ?? []).map((r) => {
    const muros = new Map<string, { clave: string; lado: string; largo: number; aberturas: string[] }>();
    for (const f of facesByWall(p, r.id)) {
      if (!f.wall || f.a1 - f.a0 < 150) continue;
      const m = muros.get(f.wall) ?? { clave: f.wall, lado: f.side, largo: 0, aberturas: [] };
      m.largo += Math.round(f.a1 - f.a0);
      for (const { o, id } of openingIds(p)) {
        const hz = Math.abs(o.z1 - o.z2) < 1;
        if (hz !== (f.axis === 'z') || Math.abs((hz ? o.z1 : o.x1) - f.c) > 200) continue;
        const m0 = hz ? (o.x1 + o.x2) / 2 : (o.z1 + o.z2) / 2;
        if (m0 > f.a0 && m0 < f.a1 && !m.aberturas.includes(id)) m.aberturas.push(id);
      }
      muros.set(f.wall, m);
    }
    return { id: r.id, nombre: r.name, muros: [...muros.values()] };
  });
}

/** Revisa las notas que manda el panel; devuelve el error en palabras del usuario o las notas limpias. */
export function leerNotas(v: unknown, max: { notas: number; textoNota: number }): Nota[] | string {
  if (!Array.isArray(v)) return 'Las notas no son válidas.';
  if (v.length > max.notas) return `Un proyecto puede tener hasta ${max.notas} notas.`;
  const out: Nota[] = [];
  for (const n of v) {
    const texto = txt(n?.texto, 10000), hab = txt(n?.hab, 10), muro = txt(n?.muro, 10);
    if (!texto) return 'Escribe el texto de la nota.';
    if (texto.length > max.textoNota) return `Cada nota puede tener hasta ${max.textoNota} caracteres.`;
    if (n.porDefinir && !(hab && muro)) return 'Para marcar un acabado «por definir» elige la habitación y el muro.';
    out.push(def<Nota>({ texto, hab: hab || undefined, muro: hab && muro ? muro : undefined, porDefinir: n.porDefinir ? true : undefined }));
  }
  return out;
}

export function aPublico(project: Project, o: { catalogo: unknown; notas: Nota[]; texturas: { archivo: string; hash: string }[]; actualizado: Date }): Publico {
  const tex = texturasUsadas(project, parseCatalog(o.catalogo));
  const usados = new Set(project.parts.map((p) => p.material));
  const p = project.plan && plano(project.plan);
  const habs = new Set(p?.rooms?.map((r) => r.id));
  const acabados: Record<string, RoomFinish> = {};
  for (const [id, f] of Object.entries(tex.eff.finishes)) {
    if (!habs.has(id) || !f) continue;
    const w = f.walls, lados = w?.lados;
    acabados[id] = def<RoomFinish>({
      floor: f.floor && superficie(f.floor),
      walls: w && { ...superficie(w), ...(lados ? { lados: Object.fromEntries(SIDES.flatMap((l) => (lados[l] ? [[l, superficie(lados[l]!)]] : []))) } : {}) },
    });
  }
  return def<Publico>({
    nombre: txt(project.name) || 'Proyecto',
    actualizado: o.actualizado.toISOString(),
    materiales: lista(project.materials).filter((m) => usados.has(m.id)).map((m: Material) => def({
      id: txt(m.id, 60), name: txt(m.name), thickness: num(m.thickness), color: color(m.color), grain: !!m.grain, purchased: m.purchased ? true : undefined,
      texture: typeof m.texture === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(m.texture) ? m.texture : undefined,
    })),
    piezas: project.parts.map((q) => pieza(project, q)),
    espacio: project.room && espacio(project.room),
    plano: p,
    acabados,
    catalogo: tex.items.map((c) => {
      const { archivo, ...resto } = c, t = o.texturas.find((x) => x.archivo === archivo);
      return t ? { ...resto, archivo: t.hash } : { ...resto, color: c.color ?? '#d9d5cc' }; // sin la imagen: baldosa lisa
    }),
    notas: o.notas.map((n) => def<Nota>({ texto: txt(n.texto, 400), hab: n.hab, muro: n.muro, porDefinir: n.porDefinir })),
  });
}

/** El visor y las herramientas trabajan con un Project completo: lo que no se publica va vacío. */
export const comoProyecto = (p: Publico): Project => ({
  name: p.nombre, kerf: 0, parts: p.piezas, room: p.espacio, plan: p.plano, finishes: p.acabados,
  materials: p.materiales.map((m) => ({ ...m, sheetW: 0, sheetH: 0 })),
});

/** Superficie resuelta con la biblioteca publicada (nombre y formato), para los textos del visor. */
export const nombreAcabado = (s: SurfaceFinish | undefined, catalogo: TextureItem[]) => {
  const r = resolveSurface(s, catalogo);
  return r && `${catalogo.find((c) => c.id === s!.tex)!.nombre} (${r.w} × ${r.h} mm, junta ${r.junta} mm)`;
};
