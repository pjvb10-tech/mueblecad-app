import { strFromU8 } from 'fflate';
import type { RawObject } from '../meshImport';
import type { FormatAssets } from './assets';
import { addTris, mul4, rgbHex, linHex, type M4, type ParsedMesh } from './meshTypes';
import { unzipSafe } from './xmlMesh';
import { kid, kids, parseXml, walkXml } from './xml';

/** Formatos de CAD y BIM: STEP, IGES, BREP y FreeCAD (OpenCASCADE), IFC (web-ifc) y SketchUp .skp (openskp). */

// ---------------------------------------------------------------- OpenCASCADE

interface OcctMesh { name?: string; color?: [number, number, number]; brep_faces?: { first: number; last: number; color: [number, number, number] | null }[]; attributes: { position: { array: number[] } }; index: { array: number[] } }
interface OcctNode { name?: string; meshes: number[]; children: OcctNode[] }
interface OcctResult { success: boolean; root?: OcctNode; meshes?: OcctMesh[] }
interface Occt { ReadStepFile(b: Uint8Array, p: object | null): OcctResult; ReadIgesFile(b: Uint8Array, p: object | null): OcctResult; ReadBrepFile(b: Uint8Array, p: object | null): OcctResult }

async function loadOcct(assets: FormatAssets): Promise<Occt> {
  const mod = await import('occt-import-js');
  const init = ((mod as { default?: unknown }).default ?? mod) as (o: object) => Promise<Occt>;
  return init({ wasmBinary: await assets.wasm('occt'), print: () => {}, printErr: () => {} });
}

/** Repara los nombres con escapes de STEP que hayan quedado sin traducir (\X2\00F1\X0\). */
const stepName = (s: string | undefined): string => (s ?? '').replace(/\\X2\\([0-9A-Fa-f]+)\\X0\\/g, (_, h: string) => (h.match(/.{4}/g) ?? []).map((c) => String.fromCharCode(parseInt(c, 16))).join('')).replace(/\\X\\([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))).trim();

function occtObjects(r: OcctResult): RawObject[] {
  const objs: RawObject[] = [], used = new Set<number>(), meshes = r.meshes ?? [];
  const push = (i: number, node: string, path: string[]): void => {
    const m = meshes[i];
    if (!m || used.has(i)) return;
    used.add(i);
    const o: RawObject = { name: stepName(m.name) || node || `Sólido ${i + 1}`, pos: [], idx: [], path };
    const c = m.color ?? m.brep_faces?.find((f) => f.color)?.color;
    if (c) o.color = linHex(c[0], c[1], c[2]); // OpenCASCADE entrega el color en RGB lineal
    addTris(o, m.attributes.position.array, m.index.array);
    if (o.idx.length) objs.push(o);
  };
  const walk = (n: OcctNode, path: string[]): void => {
    const name = stepName(n.name), sub = name ? [...path, name] : path;
    for (const i of n.meshes) push(i, name, name && name !== stepName(meshes[i]?.name) ? sub : path);
    for (const c of n.children) walk(c, sub);
  };
  if (r.root) walk(r.root, []);
  meshes.forEach((_, i) => push(i, '', []));
  return objs;
}

const TESSELLATION = { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.001, angularDeflection: 0.35 };

export async function parseCad(kind: 'step' | 'iges' | 'brep', bytes: Uint8Array, assets: FormatAssets): Promise<ParsedMesh> {
  const occt = await loadOcct(assets);
  let r: OcctResult;
  try { r = kind === 'step' ? occt.ReadStepFile(bytes, TESSELLATION) : kind === 'iges' ? occt.ReadIgesFile(bytes, TESSELLATION) : occt.ReadBrepFile(bytes, TESSELLATION); }
  catch (e) { throw new Error(`No pude leer el ${kind.toUpperCase()}: el archivo está dañado o es demasiado grande para la memoria disponible (${e instanceof Error ? e.message : String(e)}).`); }
  if (!r.success) throw new Error(`No pude leer el ${kind.toUpperCase()}: el archivo está dañado o no es de ese formato.`);
  const objs = occtObjects(r);
  if (!objs.length && kind === 'step' && /\b(DOCUMENT_FILE|EXTERNALLY_DEFINED_\w+)\s*\(/.test(new TextDecoder('latin1').decode(bytes))) throw new Error('Este STEP es un conjunto con las piezas en archivos aparte. Pide que lo exporten como un solo archivo (sin referencias externas), o importa cada pieza por separado.');
  if (!objs.length) throw new Error(`El ${kind.toUpperCase()} no trae sólidos ni superficies (puede contener solo líneas): exporta los cuerpos como sólidos.`);
  const avisos = ['Si hay superficies curvas, quedan aproximadas con triángulos (tolerancia 0,1 % del tamaño). Se supuso Z arriba, lo habitual en CAD.'];
  if (kind === 'brep') avisos.push('BREP no guarda unidades, nombres ni colores: se tomó en milímetros (lo normal en FreeCAD).');
  return { objs, toMm: 1, up: 'z', avisos };
}

/** FreeCAD .FCStd: ZIP con Document.xml y una forma BREP por objeto. Se leen los objetos visibles. */
export async function parseFcstd(bytes: Uint8Array, assets: FormatAssets): Promise<ParsedMesh> {
  const files = unzipSafe(bytes, (n) => /\.(xml|brp|brep)$/i.test(n));
  const docXml = files['Document.xml'];
  if (!docXml) throw new Error('El .FCStd no contiene Document.xml: el archivo está dañado.');
  const doc = kid(parseXml(strFromU8(docXml)), 'Document');
  const gui = files['GuiDocument.xml'] ? parseXml(strFromU8(files['GuiDocument.xml'])) : undefined;
  const hidden = new Set<string>();
  if (gui) for (const n of walkXml(gui)) if (n.tag === 'ViewProvider') for (const p of kids(kid(n, 'Properties'), 'Property')) if (p.attrs.name === 'Visibility' && kid(p, 'Bool')?.attrs.value === 'false') hidden.add(n.attrs.name);
  const inBody = new Set<string>(), found: { label: string; name: string; file: string }[] = [];
  const types = new Map(kids(kid(doc, 'Objects'), 'Object').map((o) => [o.attrs.name, o.attrs.type]));
  let placed = false;
  for (const o of kids(kid(doc, 'ObjectData'), 'Object')) {
    let label = o.attrs.name, file = '';
    const type = types.get(o.attrs.name) ?? '';
    for (const p of kids(kid(o, 'Properties'), 'Property')) {
      if (p.attrs.name === 'Label') label = kid(p, 'String')?.attrs.value || label;
      if (p.attrs.name === 'Shape') file = kid(p, 'Part')?.attrs.file ?? '';
      if (p.attrs.name === 'Group' && /Body/.test(type)) for (const l of walkXml(p)) if (l.tag === 'Link') inBody.add(l.attrs.value);
      if (p.attrs.name === 'Placement' && /^App::(Part|LinkGroup|Link)$/.test(type)) { const a = kid(p, 'PropertyPlacement')?.attrs ?? {}; if (['Px', 'Py', 'Pz', 'Q0', 'Q1', 'Q2'].some((k) => Math.abs(Number(a[k] ?? 0)) > 1e-9)) placed = true; }
    }
    if (file && files[file]?.length) found.push({ label, name: o.attrs.name, file });
  }
  const list = found.filter((f) => !hidden.has(f.name) && !inBody.has(f.name));
  const use = list.length ? list : found.filter((f) => !inBody.has(f.name));
  if (!use.length) throw new Error('El archivo de FreeCAD no trae formas sólidas guardadas. En FreeCAD: Archivo > Exportar > STEP.');
  const occt = await loadOcct(assets);
  const avisos: string[] = [];
  const objs = use.flatMap((f) => {
    const r = occt.ReadBrepFile(files[f.file], TESSELLATION);
    const os = r.success ? occtObjects(r) : [];
    if (!os.length) avisos.push(`«${f.label}» no tiene caras que importar.`);
    return os.map((o, i) => ({ ...o, name: os.length > 1 ? `${f.label} ${i + 1}` : f.label, path: [] }));
  });
  if (!objs.length) throw new Error('Los objetos visibles del archivo de FreeCAD no tienen caras. En FreeCAD: Archivo > Exportar > STEP.');
  if (placed) avisos.push('Hay contenedores (Part/Link) con posición propia que no se aplica: comprueba la ubicación o exporta a STEP desde FreeCAD.');
  return { objs, toMm: 1, up: 'z', avisos };
}

// ---------------------------------------------------------------- IFC

export async function parseIfc(bytes: Uint8Array, assets: FormatAssets): Promise<ParsedMesh> {
  const W = await import('web-ifc');
  const api = new W.IfcAPI();
  const file = await assets.wasmPath('ifc');
  await api.Init(() => file, true);
  api.SetLogLevel(W.LogLevel.LOG_LEVEL_OFF);
  const model = api.OpenModel(bytes, { COORDINATE_TO_ORIGIN: false });
  if (model < 0) throw new Error('No pude leer el IFC: el archivo está dañado o su esquema no se reconoce.');
  const objs: RawObject[] = [], skip = new Set<number>([W.IFCSPACE, W.IFCOPENINGELEMENT]);
  let skipped = 0;
  const storey = new Map<number, string>();
  const rel = api.GetLineIDsWithType(model, W.IFCRELCONTAINEDINSPATIALSTRUCTURE);
  const val = (v: unknown): string => String((v as { value?: unknown } | null | undefined)?.value ?? '').trim();
  for (let i = 0; i < rel.size(); i++) {
    try {
      const r = api.GetLine(model, rel.get(i)) as { RelatingStructure?: { value: number }; RelatedElements?: { value: number }[] };
      const s = r.RelatingStructure ? api.GetLine(model, r.RelatingStructure.value) as { Name?: unknown } : null;
      for (const e of r.RelatedElements ?? []) storey.set(e.value, val(s?.Name) || 'Edificio');
    } catch { /* relación dañada: el elemento queda sin nivel */ }
  }
  api.StreamAllMeshes(model, (mesh) => {
    const id = mesh.expressID, type = api.GetLineType(model, id) as number;
    if (skip.has(type)) { skipped++; return; }
    let name = '';
    try { name = val((api.GetLine(model, id) as { Name?: unknown }).Name); } catch { /* sin nombre */ }
    const o: RawObject = { name: name || `${api.GetNameFromTypeCode(type) || 'Elemento'} #${id}`, pos: [], idx: [], path: storey.has(id) ? [storey.get(id)!] : [] };
    for (let i = 0; i < mesh.geometries.size(); i++) {
      const pg = mesh.geometries.get(i);
      const g = api.GetGeometry(model, pg.geometryExpressID);
      const v = api.GetVertexArray(g.GetVertexData(), g.GetVertexDataSize()), ix = api.GetIndexArray(g.GetIndexData(), g.GetIndexDataSize());
      if (ix.length >= 3 && ix.length % 3 === 0 && !(pg as { geometryType?: number }).geometryType) {
        const p: number[] = []; // x, y, z, nx, ny, nz
        for (let k = 0; k + 5 < v.length; k += 6) p.push(v[k], v[k + 1], v[k + 2]);
        addTris(o, p, ix, pg.flatTransformation as M4);
        if (pg.hasColor !== false) o.color ??= rgbHex(pg.color.x, pg.color.y, pg.color.z);
      }
      g.delete();
    }
    if (o.idx.length) objs.push(o);
  });
  api.CloseModel(model);
  if (!objs.length) throw new Error('El IFC no contiene elementos con geometría 3D.');
  return { objs, toMm: 1000, up: 'y', avisos: skipped ? [`Se omitieron ${skipped} espacios o huecos del IFC (no son piezas).`] : [] };
}

// ---------------------------------------------------------------- SketchUp

export async function parseSkp(bytes: Uint8Array): Promise<ParsedMesh> {
  const S = await import('openskp');
  let scene: ReturnType<typeof S.buildInstancedScene>;
  try { scene = S.buildInstancedScene(bytes); }
  catch (e) { throw new Error(`No pude leer este .skp (${e instanceof Error ? e.message : String(e)}). En SketchUp usa Archivo > Exportar > Modelo 3D y elige COLLADA (.dae), OBJ o STL, y abre ese archivo aquí.`); }
  const byId = new Map(scene.meshResources.map((r) => [r.id, r]));
  const objs: RawObject[] = [];
  let hidden = 0;
  type Node = typeof scene.sceneHierarchy;
  const walk = (n: Node, parent: M4, path: string[], depth: number): void => {
    if (depth > 128) throw new Error('El .skp tiene componentes anidados sin fin.');
    if (n.hidden || (depth > 0 && scene.layerHidden[n.layer])) { hidden++; return; }
    const m = mul4(parent, n.matrix);
    const named = depth > 0 && !n.nameIsGenerated ? n.name : '';
    const name = depth === 0 ? 'Geometría suelta' : named || n.definitionName || n.name || 'Grupo';
    const res = n.meshResourceId ? byId.get(n.meshResourceId) : undefined;
    if (res) {
      const o: RawObject = { name, pos: [], idx: [], path };
      let best = 0;
      for (const p of res.primitives) {
        if (p.unpaintedBack) continue;
        // las caras traseras vienen duplicadas: solo interesan las delanteras
        const back = new Set(p.backTriangles ? Array.from(p.backTriangles) : []);
        let idx: ArrayLike<number> = p.indices;
        if (back.size) { const keep: number[] = []; for (let t = 0; t * 3 < p.indices.length; t++) if (!back.has(t)) keep.push(p.indices[t * 3], p.indices[t * 3 + 1], p.indices[t * 3 + 2]); idx = keep; }
        if (!idx.length) continue;
        addTris(o, p.positions, idx, m);
        const c = (scene.gltfMaterials[p.materialIndex] as { pbrMetallicRoughness?: { baseColorFactor?: number[] } } | undefined)?.pbrMetallicRoughness?.baseColorFactor;
        if (c && idx.length > best) { best = idx.length; o.color = rgbHex(c[0], c[1], c[2]); }
      }
      if (o.idx.length) objs.push(o);
    }
    for (const c of n.children) walk(c, m, depth === 0 ? path : [...path, name], depth + 1);
  };
  walk(scene.sceneHierarchy, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], [], 0);
  if (!objs.length) throw new Error('El .skp no contiene caras visibles.');
  return { objs, toMm: 1000, up: 'y', avisos: [...(hidden ? [`Se omitieron ${hidden} grupos o componentes ocultos en SketchUp.`] : []), 'El .skp se lee con un lector libre, no oficial: revisa medidas y posiciones antes de fabricar.'] };
}
