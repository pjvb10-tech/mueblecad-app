import { strFromU8, unzipSync } from 'fflate';
import type { RawObject } from '../meshImport';
import { I4, addTris, mul4, rgbHex, type M4, type ParsedMesh } from './meshTypes';
import { kid, kids, numbers, parseXml, walkXml, type XmlNode } from './xml';

/** COLLADA (.dae, .kmz), 3MF y AMF: lectores propios que conservan nombres, colores, jerarquía y unidades. */

const MAX_UNZIPPED = 600 * 1024 * 1024;
/** Descomprime un ZIP con tope de tamaño (evita bombas de compresión). Solo las entradas que pasan `want`. */
export function unzipSafe(bytes: Uint8Array, want: (name: string) => boolean): Record<string, Uint8Array> {
  let total = 0;
  return unzipSync(bytes, { filter: (f) => { if (!want(f.name)) return false; total += f.originalSize; if (total > MAX_UNZIPPED) throw new Error('El archivo comprimido ocupa demasiado al abrirlo (más de 600 MB).'); return true; } });
}

// ---------------------------------------------------------------- COLLADA

const DEG = Math.PI / 180;
function rotation(x: number, y: number, z: number, deg: number): M4 {
  const l = Math.hypot(x, y, z) || 1, c = Math.cos(deg * DEG), s = Math.sin(deg * DEG), t = 1 - c;
  x /= l; y /= l; z /= l;
  return [t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0, t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0, t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0, 0, 0, 0, 1];
}
const transpose = (m: number[]): M4 => [m[0], m[4], m[8], m[12], m[1], m[5], m[9], m[13], m[2], m[6], m[10], m[14], m[3], m[7], m[11], m[15]];

export function parseDae(text: string): ParsedMesh {
  const doc = kid(parseXml(text), 'COLLADA');
  if (!doc) throw new Error('El archivo no es un COLLADA (.dae) válido.');
  const avisos: string[] = [];
  const asset = kid(doc, 'asset');
  const meter = Number(kid(asset, 'unit')?.attrs.meter ?? 1);
  const upRaw = kid(asset, 'up_axis')?.text.trim() ?? 'Y_UP';
  const byId = new Map<string, XmlNode>();
  for (const n of walkXml(doc)) if (n.attrs.id && !byId.has(n.attrs.id)) byId.set(n.attrs.id, n);
  const ref = (u: string | undefined): XmlNode | undefined => (u ? byId.get(decodeURIComponent(u.replace(/^#/, ''))) ?? byId.get(u.replace(/^#/, '')) : undefined);

  const colorOf = (matUrl: string | undefined): string | undefined => {
    const effect = ref(kid(ref(matUrl), 'instance_effect')?.attrs.url);
    if (!effect) return undefined;
    for (const n of walkXml(effect)) if (n.tag === 'diffuse') { const c = numbers(kid(n, 'color')?.text); if (c.length >= 3) return rgbHex(c[0], c[1], c[2]); }
    return undefined;
  };
  interface Prim { material?: string; pos: number[]; idx: number[] }
  const geoms = new Map<string, Prim[]>();
  const geometry = (g: XmlNode): Prim[] => {
    const hit = geoms.get(g.attrs.id ?? '');
    if (hit) return hit;
    const out: Prim[] = [], mesh = kid(g, 'mesh');
    // algunos programas repiten los mismos id en cada geometría: manda el de la propia malla
    const own = new Map<string, XmlNode>();
    if (mesh) for (const n of walkXml(mesh)) if (n.attrs.id) own.set(n.attrs.id, n);
    const near = (u: string | undefined): XmlNode | undefined => own.get((u ?? '').replace(/^#/, '').split('/').pop()!) ?? ref(u); // también «#malla/vertices»
    for (const p of mesh?.children ?? []) {
      if (!['triangles', 'polylist', 'polygons', 'trifans', 'tristrips'].includes(p.tag)) continue;
      const inputs = kids(p, 'input');
      const stride = Math.max(0, ...inputs.map((x) => Number(x.attrs.offset ?? 0))) + 1;
      const vIn = inputs.find((x) => x.attrs.semantic === 'VERTEX');
      if (!vIn) continue;
      const src = near(kids(near(vIn.attrs.source), 'input').find((x) => x.attrs.semantic === 'POSITION')?.attrs.source);
      const acc = kid(src, 'technique_common', 'accessor');
      const arr = numbers(kid(src, 'float_array')?.text), st = Number(acc?.attrs.stride ?? 3), of = Number(acc?.attrs.offset ?? 0);
      const pos: number[] = [];
      for (let i = of; i + 2 < arr.length; i += st) pos.push(arr[i], arr[i + 1], arr[i + 2]);
      const off = Number(vIn.attrs.offset ?? 0), idx: number[] = [];
      const fan = (v: number[]): void => { for (let i = 1; i + 1 < v.length; i++) idx.push(v[0], v[i], v[i + 1]); };
      const lists = kids(p, 'p').map((x) => { const a = numbers(x.text), v: number[] = []; for (let i = off; i < a.length; i += stride) v.push(a[i]); return v; });
      if (p.tag === 'triangles') for (const v of lists) for (let i = 0; i + 2 < v.length; i += 3) idx.push(v[i], v[i + 1], v[i + 2]);
      else if (p.tag === 'polylist') { const vc = numbers(kid(p, 'vcount')?.text); let k = 0; for (const n of vc) { fan((lists[0] ?? []).slice(k, k + n)); k += n; } }
      else if (p.tag === 'tristrips') for (const v of lists) for (let i = 0; i + 2 < v.length; i++) { if (i % 2) idx.push(v[i + 1], v[i], v[i + 2]); else idx.push(v[i], v[i + 1], v[i + 2]); }
      else {
        lists.forEach(fan);
        for (const ph of kids(p, 'ph')) { const a = numbers(kid(ph, 'p')?.text), v: number[] = []; for (let i = off; i < a.length; i += stride) v.push(a[i]); fan(v); if (!avisos.length) avisos.push('Algunas caras con huecos del COLLADA se cerraron (el hueco no se conserva).'); }
      }
      if (idx.some((i) => !(i >= 0 && i < pos.length / 3))) throw new Error('COLLADA dañado: una cara apunta a un vértice que no existe.');
      if (idx.length) out.push({ material: p.attrs.material, pos, idx });
    }
    geoms.set(g.attrs.id ?? '', out);
    return out;
  };

  const objs: RawObject[] = [];
  const emit = (g: XmlNode | undefined, inst: XmlNode | undefined, m: M4, name: string, path: string[]): void => {
    if (!g) return;
    const bind = new Map(inst ? [...walkXml(inst)].filter((n) => n.tag === 'instance_material').map((n) => [n.attrs.symbol, n.attrs.target] as const) : []);
    const prims = geometry(g);
    if (!prims.length) return;
    const o: RawObject = { name, pos: [], idx: [], path };
    for (const p of prims) { addTris(o, p.pos, p.idx, m); o.color ??= colorOf(bind.get(p.material ?? '') ?? (p.material ? `#${p.material}` : undefined)); }
    objs.push(o);
  };
  const visiting = new Set<XmlNode>();
  const node = (n: XmlNode, parent: M4, path: string[]): void => {
    if (visiting.has(n)) return; // referencia circular
    visiting.add(n);
    let m = parent;
    for (const t of n.children) {
      const v = numbers(t.text);
      if (t.tag === 'matrix' && v.length === 16) m = mul4(m, transpose(v));
      else if (t.tag === 'translate') m = mul4(m, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, v[0], v[1], v[2], 1]);
      else if (t.tag === 'rotate') m = mul4(m, rotation(v[0], v[1], v[2], v[3]));
      else if (t.tag === 'scale') m = mul4(m, [v[0], 0, 0, 0, 0, v[1], 0, 0, 0, 0, v[2], 0, 0, 0, 0, 1]);
    }
    const own = n.attrs.name || n.attrs.id || '';
    const sub = own ? [...path, own] : path;
    for (const c of n.children) {
      if (c.tag === 'instance_geometry') { const g = ref(c.attrs.url); emit(g, c, m, own || g?.attrs.name || g?.attrs.id || `Objeto ${objs.length + 1}`, path); }
      else if (c.tag === 'instance_controller') { const g = ref(kid(ref(c.attrs.url), 'skin')?.attrs.source); emit(g, c, m, own || g?.attrs.name || 'Objeto', path); }
      else if (c.tag === 'instance_node') { const t = ref(c.attrs.url); if (t) node(t, m, sub); }
      else if (c.tag === 'node') node(c, m, sub);
    }
    visiting.delete(n);
  };
  const chosen = ref(kid(doc, 'scene', 'instance_visual_scene')?.attrs.url);
  const scene = kids(chosen, 'node').length ? chosen : kid(doc, 'library_visual_scenes', 'visual_scene');
  for (const n of kids(scene, 'node')) node(n, I4, []);
  if (!objs.length) for (const g of kids(kid(doc, 'library_geometries'), 'geometry')) emit(g, undefined, I4, g.attrs.name || g.attrs.id || 'Objeto', []);
  return { objs, toMm: (meter > 0 ? meter : 1) * 1000, up: upRaw === 'Z_UP' ? 'z' : upRaw === 'X_UP' ? 'x' : 'y', avisos };
}

export function parseKmz(bytes: Uint8Array): ParsedMesh {
  const files = unzipSafe(bytes, (n) => /\.dae$/i.test(n));
  const all = Object.values(files).map((b) => parseDae(strFromU8(b)));
  if (!all.length) throw new Error('El KMZ no contiene ningún modelo COLLADA (.dae).');
  return { objs: all.flatMap((a) => a.objs), toMm: all[0].toMm, up: all[0].up, avisos: all.flatMap((a) => a.avisos) };
}

// ---------------------------------------------------------------- 3MF

const UNIT_3MF: Record<string, number> = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };
const hexColor = (c: string | undefined): string | undefined => (c && /^#[0-9a-fA-F]{6}/.test(c) ? c.slice(0, 7).toLowerCase() : undefined);

export function parse3mf(bytes: Uint8Array): ParsedMesh {
  const files = unzipSafe(bytes, (n) => /\.model$/i.test(n) || /_rels\/.*\.rels$/i.test(n));
  const norm = (p: string): string => p.replace(/^\//, '').toLowerCase();
  const models = new Map<string, XmlNode>();
  for (const [name, data] of Object.entries(files)) if (/\.model$/i.test(name)) { const m = kid(parseXml(strFromU8(data)), 'model'); if (m) models.set(norm(name), m); }
  const rels = files['_rels/.rels'] ? parseXml(strFromU8(files['_rels/.rels'])) : undefined;
  const target = rels && [...walkXml(rels)].find((r) => /3dmodel$/.test(r.attrs.Type ?? ''))?.attrs.Target;
  const rootName = target && models.has(norm(target)) ? norm(target) : [...models.keys()].find((k) => k === '3d/3dmodel.model') ?? [...models.keys()][0];
  const root = rootName && models.get(rootName);
  if (!root) throw new Error('El 3MF no contiene ningún modelo (.model).');
  const avisos: string[] = [], objs: RawObject[] = [];
  const idxOf = (file: string): { objects: Map<string, XmlNode>; colors: Map<string, (string | undefined)[]> } => {
    const res = kid(models.get(file), 'resources');
    return {
      objects: new Map(kids(res, 'object').map((o) => [o.attrs.id, o])),
      colors: new Map((res?.children ?? []).filter((c) => c.tag === 'basematerials' || c.tag === 'colorgroup').map((c) => [c.attrs.id, c.children.map((b) => hexColor(b.attrs.displaycolor ?? b.attrs.color))])),
    };
  };
  const cache = new Map<string, ReturnType<typeof idxOf>>();
  const tm = (s: string | undefined): M4 => { const v = numbers(s); return v.length === 12 ? [v[0], v[1], v[2], 0, v[3], v[4], v[5], 0, v[6], v[7], v[8], 0, v[9], v[10], v[11], 1] : I4; };
  const add = (file: string, id: string, m: M4, path: string[], depth: number, color?: string): void => {
    if (depth > 32) throw new Error('3MF con componentes anidados sin fin.');
    let ix = cache.get(file);
    if (!ix) cache.set(file, ix = idxOf(file));
    const o = ix.objects.get(id);
    if (!o) return;
    const name = o.attrs.name || `Objeto ${id}`;
    const own = ix.colors.get(o.attrs.pid)?.[Number(o.attrs.pindex ?? 0)] ?? color;
    const mesh = kid(o, 'mesh');
    if (mesh) {
      const pos: number[] = [], idx: number[] = [];
      for (const v of kids(kid(mesh, 'vertices'), 'vertex')) pos.push(Number(v.attrs.x), Number(v.attrs.y), Number(v.attrs.z));
      const nv = pos.length / 3;
      let triColor: string | undefined;
      for (const t of kids(kid(mesh, 'triangles'), 'triangle')) {
        const a = Number(t.attrs.v1), b = Number(t.attrs.v2), c = Number(t.attrs.v3);
        if (!(a < nv && b < nv && c < nv)) throw new Error('3MF dañado: un triángulo apunta a un vértice que no existe.');
        idx.push(a, b, c);
        if (!triColor && t.attrs.pid) triColor = ix.colors.get(t.attrs.pid)?.[Number(t.attrs.p1 ?? 0)];
      }
      const r: RawObject = { name, pos: [], idx: [], path, color: own ?? triColor };
      addTris(r, pos, idx, m);
      if (r.idx.length) objs.push(r);
    }
    for (const c of kids(kid(o, 'components'), 'component')) add(c.attrs.path ? norm(c.attrs.path) : file, c.attrs.objectid, mul4(m, tm(c.attrs.transform)), [...path, name], depth + 1, own);
  };
  for (const it of kids(kid(root, 'build'), 'item')) add(it.attrs.path ? norm(it.attrs.path) : rootName, it.attrs.objectid, tm(it.attrs.transform), [], 0);
  return { objs, toMm: UNIT_3MF[root.attrs.unit ?? 'millimeter'] ?? 1, up: 'z', avisos };
}

// ---------------------------------------------------------------- AMF

export function parseAmf(bytes: Uint8Array): ParsedMesh {
  const zip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  const text = zip ? strFromU8(Object.values(unzipSafe(bytes, (n) => /\.amf$/i.test(n)))[0] ?? new Uint8Array()) : strFromU8(bytes);
  const amf = kid(parseXml(text), 'amf');
  if (!amf) throw new Error('El archivo no es un AMF válido.');
  const color = (n: XmlNode | undefined): string | undefined => { const c = kid(n, 'color'); return c ? rgbHex(Number(kid(c, 'r')?.text ?? 0), Number(kid(c, 'g')?.text ?? 0), Number(kid(c, 'b')?.text ?? 0)) : undefined; };
  const nameOf = (n: XmlNode): string | undefined => kids(n, 'metadata').find((m) => m.attrs.type === 'name')?.text.trim() || undefined;
  const mats = new Map(kids(amf, 'material').map((m) => [m.attrs.id, color(m)]));
  const defs = new Map<string, { name: string; vols: { pos: number[]; idx: number[]; color?: string; name?: string }[] }>();
  for (const o of kids(amf, 'object')) {
    const vols = kids(o, 'mesh').flatMap((mesh) => {
      const pos: number[] = [];
      for (const v of kids(kid(mesh, 'vertices'), 'vertex')) { const c = kid(v, 'coordinates'); pos.push(Number(kid(c, 'x')?.text), Number(kid(c, 'y')?.text), Number(kid(c, 'z')?.text)); }
      return kids(mesh, 'volume').map((vol) => {
        const idx: number[] = [];
        for (const t of kids(vol, 'triangle')) idx.push(Number(kid(t, 'v1')?.text), Number(kid(t, 'v2')?.text), Number(kid(t, 'v3')?.text));
        if (idx.some((i) => !(i >= 0 && i < pos.length / 3))) throw new Error('AMF dañado: un triángulo apunta a un vértice que no existe.');
        return { pos, idx, color: color(vol) ?? mats.get(vol.attrs.materialid) ?? color(o), name: nameOf(vol) };
      });
    });
    defs.set(o.attrs.id, { name: nameOf(o) ?? `Objeto ${o.attrs.id}`, vols });
  }
  const objs: RawObject[] = [];
  const emit = (id: string, m: M4 | undefined, path: string[]): void => {
    const d = defs.get(id);
    if (!d) return;
    d.vols.forEach((v, i) => { const o: RawObject = { name: v.name ?? (d.vols.length > 1 ? `${d.name} ${i + 1}` : d.name), pos: [], idx: [], path, color: v.color }; addTris(o, v.pos, v.idx, m); if (o.idx.length) objs.push(o); });
  };
  const cons = kids(amf, 'constellation');
  for (const c of cons) for (const i of kids(c, 'instance')) {
    const v = (t: string): number => Number(kid(i, t)?.text ?? 0);
    const m = mul4([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, v('deltax'), v('deltay'), v('deltaz'), 1], mul4(rotation(0, 0, 1, v('rz')), mul4(rotation(0, 1, 0, v('ry')), rotation(1, 0, 0, v('rx')))));
    emit(i.attrs.objectid, m, [nameOf(c) ?? 'Conjunto']);
  }
  if (!cons.length) for (const id of defs.keys()) emit(id, undefined, []);
  return { objs, toMm: { millimeter: 1, inch: 25.4, feet: 304.8, meter: 1000, micrometer: 0.001, micron: 0.001 }[amf.attrs.unit ?? 'millimeter'] ?? 1, up: 'z', avisos: [] };
}
