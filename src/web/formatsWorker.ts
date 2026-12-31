import libredwgUrl from '../../node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.wasm?url';
import occtUrl from '../../node_modules/occt-import-js/dist/occt-import-js.wasm?url';
import ifcUrl from '../../node_modules/web-ifc/web-ifc.wasm?url';
import type { FormatAssets, WasmName } from '../core/formats/assets';
import { scanBoxes } from '../core/formats/boxes';
import { formatInfo, type FormatId } from '../core/formats/detect';
import { checkSize, detectAny, export3d, exportDrawing, readDrawing, readMesh } from '../core/formats/engine';
import type { ParsedMesh } from '../core/formats/meshTypes';
import { objectsBox, objectsToParts } from '../core/meshImport';
import type { FormatApi, OpenResult } from './formatsClient';

/** Worker de formatos: aquí corren los lectores pesados (WebAssembly incluido) para no congelar la ventana. Todo es local. */

const URLS: Record<WasmName, string> = { libredwg: libredwgUrl, occt: occtUrl, ifc: ifcUrl };
const assets: FormatAssets = {
  async wasm(n) {
    const r = await fetch(new URL(URLS[n], self.location.origin));
    if (!r.ok) throw new Error(`Falta un componente de la instalación (${n}.wasm). Reinstala MuebleCAD.`);
    return new Uint8Array(await r.arrayBuffer());
  },
  wasmPath: async (n) => new URL(URLS[n], self.location.origin).href,
};

let bytes = new Uint8Array(), format: FormatId = 'dxf', mesh: ParsedMesh | null = null, fileName = '';

const api: FormatApi = {
  async open(data, name): Promise<OpenResult> {
    bytes = data as typeof bytes; fileName = name; mesh = null;
    format = detectAny(bytes, name);
    checkSize(format, bytes.length);
    const info = formatInfo(format);
    if (info.kind !== 'modelo') return { format, kind: info.kind, label: info.label };
    mesh = await readMesh(format, bytes, assets);
    if (!mesh.objs.length) throw new Error('El archivo no contiene ninguna malla ni sólido.');
    const b = objectsBox(mesh.objs);
    return {
      format, kind: info.kind, label: info.label,
      model: { objects: mesh.objs.length, triangles: mesh.objs.reduce((n, o) => n + o.idx.length / 3, 0), box: [0, 1, 2].map((i) => b.max[i] - b.min[i]) as [number, number, number], toMm: mesh.toMm, up: mesh.up, avisos: mesh.avisos, colors: new Set(mesh.objs.map((o) => o.color).filter(Boolean)).size, sets: new Set(mesh.objs.map((o) => o.path?.join('/') ?? '')).size, tooBig: mesh.objs.some((o) => o.idx.length / 3 > 200_000) },
    };
  },
  async parts(opts, materials) {
    if (!mesh) throw new Error('No hay ningún modelo abierto.');
    const result = objectsToParts(mesh, { ...opts, nombreArchivo: fileName });
    const boxes = scanBoxes({ parts: result.parts, materials }).candidates.filter((c) => c.kind === 'caja').length;
    return { result, boxes };
  },
  drawing: (opts) => readDrawing(format, bytes, assets, opts),
  async dwgToDxf(data) { const { dwgToDxf } = await import('../core/formats/dwg'); return (await dwgToDxf(data, assets)).dxf; },
  scan: async (parts, materials) => scanBoxes({ parts, materials }),
  export3d: (project, f, base, opts) => export3d(project, f, base, opts),
  exportDrawing: (d, f, base, version) => exportDrawing(d, f, base, version),
};

self.onmessage = async (ev: MessageEvent<{ id: number; op: keyof FormatApi; args: unknown[] }>) => {
  const { id, op, args } = ev.data;
  try { self.postMessage({ id, ok: true, value: await (api[op] as (...a: unknown[]) => Promise<unknown>)(...args) }); }
  catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    self.postMessage({ id, ok: false, error: /memory access out of bounds|out of memory|unreachable|RangeError: (Array buffer|Invalid)/i.test(m) ? 'El archivo es demasiado grande o complejo para la memoria disponible, o está dañado.' : m });
  }
};
