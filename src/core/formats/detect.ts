/**
 * Reconoce el formato de un archivo por su contenido y, si no basta, por la extensión. Función pura y barata: solo mira los primeros bytes.
 */
export type FormatId =
  | 'dxf' | 'dwg' | 'svg' | 'pdf' | 'plt'
  | 'step' | 'iges' | 'brep' | 'fcstd' | 'ifc' | 'skp'
  | 'obj' | 'stl' | 'gltf' | 'glb' | 'dae' | 'kmz' | '3mf' | 'amf' | 'ply' | 'fbx' | '3ds' | 'wrl'
  | 'mcad';
export type FormatKind = 'dibujo' | 'modelo' | 'proyecto';

export interface FormatInfo { id: FormatId; kind: FormatKind; label: string; exts: string[] }
export const FORMATS: FormatInfo[] = [
  { id: 'dxf', kind: 'dibujo', label: 'DXF (AutoCAD y otros)', exts: ['dxf'] },
  { id: 'dwg', kind: 'dibujo', label: 'DWG (AutoCAD)', exts: ['dwg'] },
  { id: 'svg', kind: 'dibujo', label: 'SVG', exts: ['svg'] },
  { id: 'pdf', kind: 'dibujo', label: 'PDF vectorial', exts: ['pdf'] },
  { id: 'plt', kind: 'dibujo', label: 'HPGL / PLT (plotter)', exts: ['plt', 'hpgl', 'hpg', 'hgl'] },
  { id: 'step', kind: 'modelo', label: 'STEP', exts: ['step', 'stp'] },
  { id: 'iges', kind: 'modelo', label: 'IGES', exts: ['iges', 'igs'] },
  { id: 'brep', kind: 'modelo', label: 'BREP (OpenCASCADE)', exts: ['brep', 'brp'] },
  { id: 'fcstd', kind: 'modelo', label: 'FreeCAD', exts: ['fcstd'] },
  { id: 'ifc', kind: 'modelo', label: 'IFC (BIM)', exts: ['ifc'] },
  { id: 'skp', kind: 'modelo', label: 'SketchUp', exts: ['skp'] },
  { id: 'dae', kind: 'modelo', label: 'COLLADA', exts: ['dae'] },
  { id: 'kmz', kind: 'modelo', label: 'KMZ (COLLADA comprimido)', exts: ['kmz'] },
  { id: '3mf', kind: 'modelo', label: '3MF', exts: ['3mf'] },
  { id: 'obj', kind: 'modelo', label: 'OBJ', exts: ['obj'] },
  { id: 'stl', kind: 'modelo', label: 'STL', exts: ['stl'] },
  { id: 'glb', kind: 'modelo', label: 'GLB', exts: ['glb'] },
  { id: 'gltf', kind: 'modelo', label: 'glTF', exts: ['gltf'] },
  { id: 'fbx', kind: 'modelo', label: 'FBX', exts: ['fbx'] },
  { id: '3ds', kind: 'modelo', label: '3DS', exts: ['3ds'] },
  { id: 'ply', kind: 'modelo', label: 'PLY', exts: ['ply'] },
  { id: 'wrl', kind: 'modelo', label: 'VRML', exts: ['wrl', 'vrml'] },
  { id: 'amf', kind: 'modelo', label: 'AMF', exts: ['amf'] },
  { id: 'mcad', kind: 'proyecto', label: 'Proyecto MuebleCAD', exts: ['mcad'] },
];
export const formatInfo = (id: FormatId): FormatInfo => FORMATS.find((f) => f.id === id)!;
export const extOf = (name: string | undefined): string => /\.([a-z0-9]+)$/i.exec(name ?? '')?.[1].toLowerCase() ?? '';
/** Lista para el atributo `accept` de los selectores de archivo. Incluye los que solo tienen guía, para poder explicarlos. */
export const acceptList = (kind?: FormatKind): string => [...FORMATS.filter((f) => !kind || f.kind === kind).flatMap((f) => f.exts), ...(kind === 'dibujo' ? [] : Object.keys(GUIDES))].map((e) => `.${e}`).join(',');

/** Formatos propietarios que no se pueden leer: qué exportar desde cada programa. */
export const GUIDES: Record<string, string> = {
  sldprt: 'SolidWorks (.sldprt) es un formato cerrado. En SolidWorks: Archivo > Guardar como > STEP AP214 (*.step).',
  sldasm: 'SolidWorks (.sldasm) es un formato cerrado. En SolidWorks: Archivo > Guardar como > STEP AP214 (*.step); conserva los nombres de las piezas.',
  slddrw: 'Los planos de SolidWorks (.slddrw) son cerrados. En SolidWorks: Archivo > Guardar como > DXF o DWG.',
  ipt: 'Inventor (.ipt) es un formato cerrado. En Inventor: Archivo > Exportar > Formato CAD > STEP.',
  iam: 'Inventor (.iam) es un formato cerrado. En Inventor: Archivo > Exportar > Formato CAD > STEP.',
  f3d: 'Fusion (.f3d) es un formato cerrado. En Fusion: Archivo > Exportar > tipo STEP (*.step).',
  f3z: 'Fusion (.f3z) es un formato cerrado. En Fusion: Archivo > Exportar > tipo STEP (*.step).',
  '3dm': 'Los .3dm de Rhino no se leen. En Rhino: Archivo > Guardar como > STEP (sólidos) u OBJ (mallas).',
  blend: 'Los .blend no se leen. En Blender: Archivo > Exportar > glTF 2.0 (.glb) o Wavefront (.obj).',
  max: 'Los .max no se leen. En 3ds Max: File > Export > FBX u OBJ.',
  rvt: 'Revit (.rvt) es un formato cerrado. En Revit: Archivo > Exportar > IFC, o CAD > DWG para los planos.',
  rfa: 'Las familias de Revit (.rfa) son cerradas. Colócala en un proyecto y usa Archivo > Exportar > IFC.',
  sat: 'ACIS (.sat) no se lee. Exporta como STEP desde el mismo programa.',
  x_t: 'Parasolid (.x_t) no se lee. Exporta como STEP desde el mismo programa.',
  dwf: 'DWF no se lee. Pide el plano en DWG o DXF, o ábrelo en Autodesk Design Review e imprímelo a PDF.',
  ai: 'Los .ai no se leen. En Illustrator: Archivo > Guardar como > SVG o PDF.',
  cdr: 'CorelDRAW (.cdr) no se lee. En Corel: Archivo > Exportar > DXF, SVG o PDF.',
  skb: 'Es una copia de seguridad de SketchUp: cámbiale la extensión .skb por .skp y vuelve a abrirla.',
  bak: 'Es una copia de seguridad (de AutoCAD, normalmente): cámbiale la extensión .bak por .dwg y vuelve a abrirla.',
  cut: 'Este archivo de optimizador no se lee. Pide el plano en DXF, o la lista de piezas en Excel/CSV.',
};

const ascii = (b: Uint8Array, n = 4096): string => { let s = ''; const e = Math.min(b.length, n); for (let i = 0; i < e; i++) s += String.fromCharCode(b[i]); return s; };
const indexOfAscii = (b: Uint8Array, t: string, max: number): number => { const e = Math.min(b.length, max) - t.length; outer: for (let i = 0; i <= e; i++) { for (let k = 0; k < t.length; k++) if (b[i + k] !== t.charCodeAt(k)) continue outer; return i; } return -1; };

/** Formato según el contenido, o null si no hay una marca inequívoca. */
export function sniffFormat(b: Uint8Array): FormatId | null {
  if (b.length < 4) return null;
  // SketchUp clásico: cadena UTF-16 "SketchUp Model"
  if (b[0] === 0xff && b[1] === 0xfe && b[2] === 0xff && ascii(b, 64).replace(/\0/g, '').includes('SketchUp Model')) return 'skp';
  const h = ascii(b).replace(/^\u00ef\u00bb\u00bf/, '').trimStart();
  if (/^AC(1\.\d|2\.\d|10\d\d)/.test(h)) return 'dwg';
  if (h.startsWith('AutoCAD Binary DXF')) return 'dxf';
  if (indexOfAscii(b, '%PDF-', 1024) >= 0) return 'pdf';
  if (h.startsWith('glTF')) return 'glb';
  if (h.startsWith('Kaydara FBX Binary') || /^; FBX \d/.test(h)) return 'fbx';
  if (/^ply\s/.test(h)) return 'ply';
  if (h.startsWith('#VRML')) return 'wrl';
  if (h.startsWith('ISO-10303-21')) return /FILE_SCHEMA\s*\(\s*\(\s*['"]\s*IFC/i.test(ascii(b, 200_000)) ? 'ifc' : 'step';
  if (/^(DBRep_DrawableShape|CASCADE Topology)/.test(h)) return 'brep';
  if (b[0] === 0x4d && b[1] === 0x4d && b.length > 16 && (b[2] | (b[3] << 8) | (b[4] << 16) | (b[5] << 24)) === b.length) return '3ds';
  if (b[0] === 0x50 && b[1] === 0x4b) {
    const tail = b.length > 70_000 ? b.subarray(b.length - 70_000) : b; // el directorio central va al final
    const has = (t: string): boolean => indexOfAscii(tail, t, tail.length) >= 0;
    if (has('.model') && has('3D/')) return '3mf';
    if (has('Document.xml')) return 'fcstd';
    if (has('.amf')) return 'amf';
    if (has('.kml') || has('.dae')) return 'kmz';
    if (has('model.dat') || has('SketchUp') || has('.vff')) return 'skp';
    return null;
  }
  if (/^\s*</.test(h)) {
    const x = ascii(b, 20_000);
    if (/<COLLADA[\s>]/.test(x)) return 'dae';
    if (/<(\w+:)?svg[\s>]/.test(x)) return 'svg';
    if (/<amf[\s>]/i.test(x)) return 'amf';
    return null;
  }
  if (h.startsWith('{')) {
    if (/"asset"\s*:/.test(h) && /"version"\s*:/.test(ascii(b, 200_000))) return 'gltf';
    if (/"(formato|parts|materials|mcad)"\s*:/.test(ascii(b, 20_000))) return 'mcad';
    return null;
  }
  if (b.length >= 134 && 84 + new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(80, true) * 50 === b.length) return 'stl';
  if (/^solid\b/.test(h) && /facet\s+normal/.test(h)) return 'stl';
  if (/^(999\s*\r?\n[^\r\n]*\r?\n\s*)*0\s*\r?\n\s*SECTION/.test(h)) return 'dxf';
  // IGES: la columna 73 de la primera línea es la sección de inicio
  if (/^[^\r\n]{72}S\s*0*1\s*\r?\n/.test(ascii(b, 200))) return 'iges';
  if (/^(\x1b%-?\d+[AB]|\x1b\.\(|\x1bE)|^\s*(IN|DF|PU|PA|SP\d*|WU\d?)\s*[;,\d]/.test(h) && /(PU|PD|PA|PR|PE)/.test(h)) return 'plt';
  if (/^\s*v\s+-?[\d.]+(e[-+]?\d+)?\s+-?[\d.]/im.test(h) || /^\s*mtllib\s/m.test(h)) return 'obj';
  return null;
}

/** Formato de un archivo por contenido y extensión. El contenido manda. Lanza con una explicación útil si no se puede leer. */
export function detectAny(b: Uint8Array, fileName?: string): FormatId {
  if (!b.length) throw new Error('El archivo está vacío.');
  const ext = extOf(fileName);
  const s = sniffFormat(b);
  if (s) return s;
  if (GUIDES[ext]) throw new Error(GUIDES[ext]);
  const f = FORMATS.find((x) => x.exts.includes(ext));
  if (f) {
    // formatos con marca obligatoria: si no está, el archivo no es lo que dice su extensión
    if (['dwg', 'pdf', 'glb', 'step', 'ifc', '3mf', 'fcstd', 'kmz', 'ply', 'wrl', 'svg', 'dae'].includes(f.id)) throw new Error(`El archivo se llama .${ext} pero su contenido no es ${f.label}: puede estar dañado o tener la extensión cambiada.`);
    return f.id;
  }
  if (ext === 'json') return 'mcad';
  throw new Error(`No se reconoce el formato${ext ? ` «.${ext}»` : ''}. Se leen: ${FORMATS.map((x) => x.exts[0].toUpperCase()).join(', ')}.`);
}

// ---------------------------------------------------------------- exportar 3D

export type Export3D = 'step' | 'obj' | 'stl' | 'glb' | '3mf' | 'dae';
export const EXPORT_3D: { id: Export3D; label: string; up: 'y' | 'z' }[] = [
  { id: 'step', label: 'STEP (SolidWorks, Inventor, Fusion, FreeCAD): sólidos exactos', up: 'z' },
  { id: 'dae', label: 'COLLADA .dae (SketchUp, Blender)', up: 'z' },
  { id: 'obj', label: 'OBJ + MTL (casi cualquier programa)', up: 'y' },
  { id: 'glb', label: 'GLB (web, Blender, Windows 3D)', up: 'y' },
  { id: '3mf', label: '3MF (impresión 3D)', up: 'z' },
  { id: 'stl', label: 'STL (impresión 3D, sin colores ni nombres)', up: 'z' },
];
