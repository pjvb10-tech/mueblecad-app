import { parseSimpleMesh } from '../meshImport';
import { dxfToDrawing, type DxfUnits } from '../dxfDrawing';
import { drawingToDxf } from '../dxfDrawing';
import type { Drawing, DrawingPlane, Project } from '../types';
import type { FormatAssets } from './assets';
import { EXPORT_3D, detectAny, formatInfo, type Export3D, type FormatId } from './detect';
import type { ParsedMesh } from './meshTypes';

/**
 * Punto de entrada único de los formatos: detecta, carga solo el motor necesario y devuelve datos simples (se pueden pasar entre hilos).
 * Se ejecuta en un worker (navegador y .exe) o en Node (MCP).
 */

const MB = 1024 * 1024;
/** Tamaño máximo por formato (MB); los motores WebAssembly tienen menos memoria que el resto. */
const LIMITS: Partial<Record<FormatId, number>> = { step: 100, iges: 100, brep: 100, fcstd: 100, ifc: 200, dwg: 100, svg: 50, pdf: 100, plt: 50 };
export const limitMb = (id: FormatId): number => LIMITS[id] ?? 200;
export function checkSize(id: FormatId, bytes: number): void {
  if (bytes > limitMb(id) * MB) throw new Error(`El archivo pesa ${Math.round(bytes / MB)} MB y el máximo para ${formatInfo(id).label} es ${limitMb(id)} MB. Exporta solo lo que necesitas o divide el archivo.`);
}

const text = (b: Uint8Array): string => { const u = new TextDecoder('utf-8').decode(b); return u.includes('�') ? new TextDecoder('windows-1252').decode(b) : u; };

/** Lee cualquier modelo 3D admitido. */
export async function readMesh(id: FormatId, bytes: Uint8Array, assets: FormatAssets, split = true): Promise<ParsedMesh> {
  checkSize(id, bytes.length);
  switch (id) {
    case 'obj': case 'stl': return { objs: parseSimpleMesh(id, bytes, split), avisos: [], ...(id === 'stl' ? { up: 'z' as const } : {}) };
    case 'gltf': case 'glb': return { objs: parseSimpleMesh(id, bytes), toMm: 1000, up: 'y', avisos: [] };
    case 'dae': return (await import('./xmlMesh')).parseDae(text(bytes));
    case 'kmz': return (await import('./xmlMesh')).parseKmz(bytes);
    case '3mf': return (await import('./xmlMesh')).parse3mf(bytes);
    case 'amf': return (await import('./xmlMesh')).parseAmf(bytes);
    case 'ply': return (await import('./threeMesh')).parsePly(bytes);
    case 'fbx': return (await import('./threeMesh')).parseFbx(bytes);
    case '3ds': return (await import('./threeMesh')).parse3ds(bytes);
    case 'wrl': return (await import('./threeMesh')).parseVrml(text(bytes));
    case 'step': case 'iges': case 'brep': return (await import('./cadMesh')).parseCad(id, bytes, assets);
    case 'fcstd': return (await import('./cadMesh')).parseFcstd(bytes, assets);
    case 'ifc': return (await import('./cadMesh')).parseIfc(bytes, assets);
    case 'skp': return (await import('./cadMesh')).parseSkp(bytes);
    default: throw new Error(`${formatInfo(id).label} no es un modelo 3D.`);
  }
}

export interface DrawingReadOptions {
  name?: string; id?: string; plane?: DrawingPlane;
  /** DXF/DWG: unidad del archivo. SVG, PDF y PLT ya traen medida física. */
  units?: DxfUnits;
  dropDimensions?: boolean; dropFrozen?: boolean; explodeBlocks?: boolean;
  /** SVG / PLT: factor extra. PDF: denominador de la escala del plano (50 = 1:50). */
  escala?: number;
  pagina?: number;
}
export interface DrawingReadResult { drawing: Drawing; warnings: string[]; entities: number; units?: string; omitted?: Record<string, number>; motor?: string; paginas?: number }

function fromDxf(dxf: string, o: DrawingReadOptions): DrawingReadResult {
  const opt = { name: o.name, id: o.id, plane: o.plane, units: o.units, dropDimensions: o.dropDimensions, dropFrozen: o.dropFrozen, explodeBlocks: o.explodeBlocks };
  let r = dxfToDrawing(dxf, opt);
  if (!r.stats.entities && Object.keys(r.stats.omitted).some((k) => k.includes('espacio papel'))) {
    r = dxfToDrawing(dxf, { ...opt, includePaperSpace: true });
    if (r.stats.entities) r.warnings.unshift('El espacio modelo está vacío: se importó lo dibujado en las láminas (espacio papel), en su tamaño de papel.');
  }
  // sin $INSUNITS, $MEASUREMENT = 0 indica que el dibujo se empezó con una plantilla en pulgadas
  if (r.units.source.startsWith('sin unidades') && /\$MEASUREMENT\s*\r?\n\s*70\s*\r?\n\s*0\s*\r?\n/.test(dxf.slice(0, 100_000))) r.warnings.unshift('El archivo parece estar en pulgadas (plantilla imperial) pero no lo declara: si las medidas salen 25,4 veces más chicas, vuelve a importarlo eligiendo pulgadas.');
  return { drawing: r.drawing, warnings: r.warnings, entities: r.stats.entities, units: `${r.units.source} (×${r.units.factor} a mm)`, omitted: r.stats.omitted };
}

/** Lee cualquier dibujo 2D admitido. */
export async function readDrawing(id: FormatId, bytes: Uint8Array, assets: FormatAssets, o: DrawingReadOptions = {}): Promise<DrawingReadResult> {
  checkSize(id, bytes.length);
  if (o.escala !== undefined && !(o.escala > 0)) throw new Error('La escala debe ser un número mayor que 0.');
  switch (id) {
    case 'dxf': return fromDxf((await import('./dxfBytes')).decodeDxfBytes(bytes), o);
    case 'dwg': {
      const { dwgToDxf, dwgVersion } = await import('./dwg');
      const has = (t: string): 'bien' | 'vacio' | 'mal' => { try { return dxfToDrawing(t, { includePaperSpace: true }).stats.entities > 0 ? 'bien' : 'vacio'; } catch { return 'mal'; } };
      const r = await dwgToDxf(bytes, assets, has);
      return { ...fromDxf(r.dxf, o), motor: `DWG ${dwgVersion(bytes)}, leído con ${r.motor}` };
    }
    case 'svg': { const r = (await import('./svgDrawing')).svgToDrawing(text(bytes), o); return { ...r, units: `1 unidad = ${Math.round(r.mmPerUnit * 1e5) / 1e5} mm` }; }
    case 'plt': return { ...(await import('./pltDrawing')).pltToDrawing(new TextDecoder('windows-1252').decode(bytes), o), units: '1 unidad = 0,025 mm' };
    case 'pdf': { const r = await (await import('./pdfDrawingImport')).pdfToDrawing(bytes, { ...o, escalaPlano: o.escala }); return { ...r, units: o.escala ? `escala 1:${o.escala}` : 'mm de papel' }; }
    default: throw new Error(`${formatInfo(id).label} no es un dibujo 2D.`);
  }
}

// ---------------------------------------------------------------- exportar

export { EXPORT_3D, type Export3D };
export interface Export3DOptions { up?: 'y' | 'z'; ids?: string[]; purchased?: boolean }
export interface OutFile { name: string; data: string | Uint8Array }

export async function export3d(project: Project, format: Export3D, base: string, o: Export3DOptions = {}): Promise<{ files: OutFile[]; warnings: string[]; count: number }> {
  const def = EXPORT_3D.find((f) => f.id === format);
  if (!def) throw new Error(`Formato de exportación "${String(format)}" desconocido. Usa: ${EXPORT_3D.map((f) => f.id).join(', ')}.`);
  const up = format === 'glb' ? 'y' : o.up ?? def.up; // GLB siempre es Y arriba
  const { projectSolids } = await import('./partSolids');
  const { solids, warnings } = projectSolids(project, { up, ids: o.ids, purchased: o.purchased });
  const one = (ext: string, data: string | Uint8Array): { files: OutFile[]; warnings: string[]; count: number } => ({ files: [{ name: `${base}.${ext}`, data }], warnings, count: solids.length });
  if (format === 'step') { const r = (await import('./stepWriter')).solidsToStep(project.name, solids); return { files: [{ name: `${base}.step`, data: r.text }], warnings: [...warnings, ...r.warnings], count: r.count }; }
  const W = await import('./meshWriters');
  if (format === 'obj') { const mtl = `${base.replace(/\s+/g, '_')}.mtl`, r = W.solidsToObj(solids, mtl); return { files: [{ name: `${base}.obj`, data: r.obj }, { name: mtl, data: r.mtl }], warnings, count: solids.length }; }
  if (format === 'stl') return one('stl', W.solidsToStl(solids));
  if (format === 'glb') return one('glb', W.solidsToGlb(project.name, solids));
  if (format === '3mf') return one('3mf', W.solidsTo3mf(project.name, solids));
  return one('dae', W.solidsToDae(project.name, solids, up));
}

export type Export2D = 'dxf' | 'dwg' | 'plt';
export async function exportDrawing(d: Drawing | Drawing[], format: Export2D, base: string, version?: string): Promise<OutFile> {
  if (format === 'dwg') return { name: `${base}.dwg`, data: await (await import('./dwg')).drawingToDwg(d, version as never) };
  if (format === 'plt') return { name: `${base}.plt`, data: (await import('./pltDrawing')).drawingToPlt(Array.isArray(d) ? d[0] : d) };
  return { name: `${base}.dxf`, data: drawingToDxf(d) };
}

export { detectAny };
