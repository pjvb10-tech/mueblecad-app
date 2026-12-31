import { strToU8, zipSync } from 'fflate';
import type { Vec3 } from '../types';
import { triangulate, type ExportSolid } from './partSolids';
import { escapeXml } from './xml';

/** Escritores de mallas: OBJ + MTL, STL binario, GLB, 3MF y COLLADA. Coordenadas en mm (GLB en metros, como pide el estándar). */

const f = (v: number): string => String(Math.round(v * 1e5) / 1e5);
const rgb = (c: string): Vec3 => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255) as Vec3;
const matName = (c: string): string => `color_${c.slice(1)}`;
const clean = (s: string): string => s.replace(/[\r\n]+/g, ' ').trim() || 'pieza';

export function solidsToObj(solids: ExportSolid[], mtlFile: string): { obj: string; mtl: string } {
  const o = [`# MuebleCAD - unidades: mm`, `mtllib ${mtlFile}`];
  let base = 1;
  for (const s of solids) {
    o.push(`o ${clean(s.name)}`, `usemtl ${matName(s.color)}`);
    for (const v of s.verts) o.push(`v ${v.map(f).join(' ')}`);
    const t = triangulate(s);
    for (let i = 0; i < t.length; i += 3) o.push(`f ${t[i] + base} ${t[i + 1] + base} ${t[i + 2] + base}`);
    base += s.verts.length;
  }
  const mtl = [...new Set(solids.map((s) => s.color))].map((c) => `newmtl ${matName(c)}\nKd ${rgb(c).map((v) => v.toFixed(4)).join(' ')}\nKa 0 0 0\nd 1\n`).join('\n');
  return { obj: o.join('\n') + '\n', mtl };
}

export function solidsToStl(solids: ExportSolid[]): Uint8Array {
  const tris = solids.map((s) => triangulate(s));
  const n = tris.reduce((a, t) => a + t.length / 3, 0);
  const out = new Uint8Array(84 + n * 50), dv = new DataView(out.buffer);
  out.set(strToU8('MuebleCAD - STL binario, unidades mm').subarray(0, 80));
  dv.setUint32(80, n, true);
  let p = 84;
  solids.forEach((s, k) => {
    const t = tris[k];
    for (let i = 0; i < t.length; i += 3) {
      const [a, b, c] = [s.verts[t[i]], s.verts[t[i + 1]], s.verts[t[i + 2]]];
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const m = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...m) || 1;
      for (const x of [m[0] / l, m[1] / l, m[2] / l, ...a, ...b, ...c]) { dv.setFloat32(p, x, true); p += 4; }
      p += 2;
    }
  });
  return out;
}

/** GLB (glTF 2.0) en metros y Y arriba: `solids` debe venir con up = 'y'. Un nodo por pieza dentro de un nodo por mueble. */
export function solidsToGlb(name: string, solids: ExportSolid[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  let len = 0;
  const views: object[] = [], accessors: object[] = [], meshes: object[] = [], nodes: Record<string, unknown>[] = [{ name, children: [] as number[] }];
  const push = (d: Float32Array | Uint32Array, target: number): number => { const b = new Uint8Array(d.buffer); chunks.push(b); views.push({ buffer: 0, byteOffset: len, byteLength: b.length, target }); len += b.length; return views.length - 1; };
  const colors = [...new Set(solids.map((s) => s.color))], groups = new Map<string, number>();
  const lin = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  for (const s of solids) {
    // vértices sin compartir entre caras: aristas vivas y normales correctas
    const t = triangulate(s), pos = new Float32Array(t.length * 3), nor = new Float32Array(t.length * 3);
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < t.length; i += 3) {
      const v = [0, 1, 2].map((k) => s.verts[t[i + k]]), a = v[0], u = [0, 1, 2].map((k) => v[1][k] - a[k]), w = [0, 1, 2].map((k) => v[2][k] - a[k]);
      const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n) || 1;
      for (let q = 0; q < 3; q++) for (let k = 0; k < 3; k++) { const x = Math.fround(v[q][k] / 1000); pos[(i + q) * 3 + k] = x; nor[(i + q) * 3 + k] = n[k] / l; if (x < min[k]) min[k] = x; if (x > max[k]) max[k] = x; }
    }
    accessors.push({ bufferView: push(pos, 34962), componentType: 5126, count: t.length, type: 'VEC3', min, max }, { bufferView: push(nor, 34962), componentType: 5126, count: t.length, type: 'VEC3' });
    meshes.push({ name: s.name, primitives: [{ attributes: { POSITION: accessors.length - 2, NORMAL: accessors.length - 1 }, material: colors.indexOf(s.color) }] });
    let g = groups.get(s.group);
    if (g === undefined) { g = nodes.push({ name: s.group, children: [] as number[] }) - 1; groups.set(s.group, g); (nodes[0].children as number[]).push(g); }
    (nodes[g].children as number[]).push(nodes.push({ name: s.name, mesh: meshes.length - 1 }) - 1);
  }
  const json = { asset: { version: '2.0', generator: 'MuebleCAD' }, scene: 0, scenes: [{ nodes: [0] }], nodes, meshes, accessors, bufferViews: views, buffers: [{ byteLength: len }], materials: colors.map((c) => ({ name: matName(c), pbrMetallicRoughness: { baseColorFactor: [...rgb(c).map(lin), 1], metallicFactor: 0, roughnessFactor: 0.8 } })) };
  let j = strToU8(JSON.stringify(json));
  if (j.length % 4) { const p = new Uint8Array(j.length + (4 - (j.length % 4))).fill(0x20); p.set(j); j = p as typeof j; }
  const out = new Uint8Array(12 + 8 + j.length + 8 + len), dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, out.length, true);
  dv.setUint32(12, j.length, true); dv.setUint32(16, 0x4e4f534a, true); out.set(j, 20);
  dv.setUint32(20 + j.length, len, true); dv.setUint32(24 + j.length, 0x004e4942, true);
  let p = 28 + j.length;
  for (const c of chunks) { out.set(c, p); p += c.length; }
  return out;
}

export function solidsTo3mf(name: string, solids: ExportSolid[]): Uint8Array {
  const colors = [...new Set(solids.map((s) => s.color))];
  const x = ['<?xml version="1.0" encoding="UTF-8"?>', '<model unit="millimeter" xml:lang="es" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">', `<metadata name="Title">${escapeXml(name)}</metadata>`, '<resources>',
    `<basematerials id="1">${colors.map((c) => `<base name="${matName(c)}" displaycolor="${c.toUpperCase()}"/>`).join('')}</basematerials>`];
  solids.forEach((s, i) => {
    const t = triangulate(s);
    x.push(`<object id="${i + 2}" type="model" name="${escapeXml(s.name)}" pid="1" pindex="${colors.indexOf(s.color)}"><mesh><vertices>`);
    for (const v of s.verts) x.push(`<vertex x="${f(v[0])}" y="${f(v[1])}" z="${f(v[2])}"/>`);
    x.push('</vertices><triangles>');
    for (let k = 0; k < t.length; k += 3) x.push(`<triangle v1="${t[k]}" v2="${t[k + 1]}" v3="${t[k + 2]}"/>`);
    x.push('</triangles></mesh></object>');
  });
  x.push('</resources><build>', ...solids.map((_, i) => `<item objectid="${i + 2}"/>`), '</build></model>');
  return zipSync({
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
    '3D/3dmodel.model': strToU8(x.join('\n')),
  }, { level: 6 });
}

export function solidsToDae(name: string, solids: ExportSolid[], up: 'y' | 'z', fecha = new Date().toISOString()): string {
  const colors = [...new Set(solids.map((s) => s.color))], groups = new Map<string, string[]>();
  const geo: string[] = [];
  solids.forEach((s, i) => {
    const t = triangulate(s);
    geo.push(`<geometry id="g${i}" name="${escapeXml(s.name)}"><mesh><source id="g${i}p"><float_array id="g${i}a" count="${s.verts.length * 3}">${s.verts.map((v) => v.map(f).join(' ')).join(' ')}</float_array><technique_common><accessor source="#g${i}a" count="${s.verts.length}" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source><vertices id="g${i}v"><input semantic="POSITION" source="#g${i}p"/></vertices><triangles count="${t.length / 3}" material="m"><input semantic="VERTEX" source="#g${i}v" offset="0"/><p>${t.join(' ')}</p></triangles></mesh></geometry>`);
    (groups.get(s.group) ?? groups.set(s.group, []).get(s.group)!).push(`<node id="n${i}" name="${escapeXml(s.name)}"><instance_geometry url="#g${i}"><bind_material><technique_common><instance_material symbol="m" target="#${matName(s.color)}"/></technique_common></bind_material></instance_geometry></node>`);
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">
<asset><contributor><authoring_tool>MuebleCAD</authoring_tool></contributor><created>${fecha}</created><modified>${fecha}</modified><unit name="millimeter" meter="0.001"/><up_axis>${up === 'z' ? 'Z_UP' : 'Y_UP'}</up_axis></asset>
<library_effects>${colors.map((c) => `<effect id="${matName(c)}_fx"><profile_COMMON><technique sid="common"><lambert><diffuse><color>${rgb(c).map((v) => v.toFixed(4)).join(' ')} 1</color></diffuse></lambert></technique></profile_COMMON></effect>`).join('')}</library_effects>
<library_materials>${colors.map((c) => `<material id="${matName(c)}" name="${matName(c)}"><instance_effect url="#${matName(c)}_fx"/></material>`).join('')}</library_materials>
<library_geometries>${geo.join('\n')}</library_geometries>
<library_visual_scenes><visual_scene id="escena" name="${escapeXml(name)}">${[...groups].map(([g, n], i) => `<node id="grupo${i}" name="${escapeXml(g)}">${n.join('')}</node>`).join('\n')}</visual_scene></library_visual_scenes>
<scene><instance_visual_scene url="#escena"/></scene>
</COLLADA>
`;
}
