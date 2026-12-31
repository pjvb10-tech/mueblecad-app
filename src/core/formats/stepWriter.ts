import type { Vec3 } from '../types';
import { faceNormal, type ExportSolid } from './partSolids';

/**
 * Escritor STEP AP214 (ISO 10303-21) sin dependencias: cada pieza es un producto con un sólido B-rep de caras planas exactas
 * (y cilindros exactos), con nombre y color, dentro de un ensamble proyecto > mueble > pieza. Unidades: mm.
 */

const num = (v: number): string => { const r = Math.abs(v) < 1e-10 ? 0 : Math.round(v * 1e9) / 1e9; const s = String(r); return /[.e]/i.test(s) ? s.replace('e', 'E').replace(/^(-?\d+)E/, '$1.E') : `${s}.`; };
/** Texto STEP: ASCII, comillas dobladas y el resto en \X2\. */
export const stepString = (s: string): string => `'${[...s].map((c) => { const n = c.codePointAt(0)!; return c === "'" ? "''" : c === '\\' ? '\\\\' : n >= 32 && n < 127 ? c : n < 0x10000 ? `\\X2\\${n.toString(16).toUpperCase().padStart(4, '0')}\\X0\\` : `\\X4\\${n.toString(16).toUpperCase().padStart(8, '0')}\\X0\\`; }).join('')}'`;

const MAX_MESH_FACES = 20_000;

export function solidsToStep(name: string, input: ExportSolid[], opts: { fecha?: string } = {}): { text: string; warnings: string[]; count: number } {
  const warnings: string[] = [];
  const solids = input.filter((s) => {
    if (s.open) { warnings.push(`«${s.name}» no se exportó: es una malla abierta (no encierra volumen). Usa GLB, OBJ o 3MF para ella.`); return false; }
    if (s.mesh && s.faces.length > MAX_MESH_FACES) { warnings.push(`«${s.name}» no se exportó: su malla tiene ${s.faces.length} caras (máximo ${MAX_MESH_FACES} en STEP).`); return false; }
    return true;
  });
  if (!solids.length) throw new Error(`No hay sólidos que exportar a STEP. ${warnings.join(' ')}`.trim());
  const lines: string[] = [];
  const e = (body: string): string => { lines.push(`#${lines.length + 1}=${body};`); return `#${lines.length}`; };
  const pt = (p: Vec3): string => e(`CARTESIAN_POINT('',(${p.map(num).join(',')}))`);
  const dir = (p: Vec3): string => e(`DIRECTION('',(${p.map(num).join(',')}))`);
  const axis = (o: Vec3, z: Vec3, x: Vec3): string => e(`AXIS2_PLACEMENT_3D('',${pt(o)},${dir(z)},${dir(x)})`);

  const app = e("APPLICATION_CONTEXT('core data for automotive mechanical design processes')");
  e(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,${app})`);
  const pctx = e(`PRODUCT_CONTEXT('',${app},'mechanical')`), dctx = e(`PRODUCT_DEFINITION_CONTEXT('part definition',${app},'design')`);
  const mm = e('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))'), ra = e('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))'), sr = e('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())');
  const unc = e(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-04),${mm},'distance_accuracy_value','confusion accuracy')`);
  const ctx = e(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${unc}))GLOBAL_UNIT_ASSIGNED_CONTEXT((${mm},${ra},${sr}))REPRESENTATION_CONTEXT('Context #1','3D Context with UNIT and UNCERTAINTY'))`);
  const O: Vec3 = [0, 0, 0], X: Vec3 = [1, 0, 0], Z: Vec3 = [0, 0, 1];

  let pid = 0;
  interface Prod { pd: string; rep: string; ax: string }
  const product = (label: string, rep: (ax: string) => string): Prod => {
    const id = `${++pid}`;
    const p = e(`PRODUCT(${stepString(id)},${stepString(label)},'',(${pctx}))`);
    e(`PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(${p}))`);
    const f = e(`PRODUCT_DEFINITION_FORMATION('','',${p})`), pd = e(`PRODUCT_DEFINITION('design','',${f},${dctx})`), pds = e(`PRODUCT_DEFINITION_SHAPE('','',${pd})`);
    const ax = axis(O, Z, X), r = rep(ax);
    e(`SHAPE_DEFINITION_REPRESENTATION(${pds},${r})`);
    return { pd, rep: r, ax };
  };
  let nauo = 0;
  const assemble = (label: string, children: (Prod & { label: string })[]): Prod => {
    const at = children.map(() => axis(O, Z, X));
    const a = product(label, (ax) => e(`SHAPE_REPRESENTATION(${stepString(label)},(${[ax, ...at].join(',')}),${ctx})`));
    children.forEach((c, i) => {
      const n = e(`NEXT_ASSEMBLY_USAGE_OCCURRENCE('${++nauo}',${stepString(c.label)},'',${a.pd},${c.pd},$)`);
      const s = e(`PRODUCT_DEFINITION_SHAPE('Placement','Placement of an item',${n})`);
      const t = e(`ITEM_DEFINED_TRANSFORMATION('','',${c.ax},${at[i]})`);
      const rr = e(`(REPRESENTATION_RELATIONSHIP('','',${c.rep},${a.rep})REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(${t})SHAPE_REPRESENTATION_RELATIONSHIP())`);
      e(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(${rr},${s})`);
    });
    return a;
  };

  const planarBrep = (s: ExportSolid): string => {
    const vp = new Map<number, string>(), ed = new Map<string, { id: string; a: number }>();
    const cp = new Map<number, string>();
    const cpt = (i: number): string => { let p = cp.get(i); if (!p) cp.set(i, p = pt(s.verts[i])); return p; };
    const vertex = (i: number): string => { let v = vp.get(i); if (!v) vp.set(i, v = e(`VERTEX_POINT('',${cpt(i)})`)); return v; };
    const edge = (a: number, b: number): string => {
      const k = a < b ? `${a}_${b}` : `${b}_${a}`;
      let x = ed.get(k);
      if (!x) {
        const A = s.verts[a], B = s.verts[b], d: Vec3 = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], l = Math.hypot(...d);
        const line = e(`LINE('',${cpt(a)},${e(`VECTOR('',${dir([d[0] / l, d[1] / l, d[2] / l])},1.)`)})`);
        ed.set(k, x = { id: e(`EDGE_CURVE('',${vertex(a)},${vertex(b)},${line},.T.)`), a });
      }
      return e(`ORIENTED_EDGE('',*,*,${x.id},${x.a === a ? '.T.' : '.F.'})`);
    };
    const loop = (r: number[]): string => e(`EDGE_LOOP('',(${r.map((a, i) => edge(a, r[(i + 1) % r.length])).join(',')}))`);
    const faces = s.faces.map((f) => {
      const n = faceNormal(s.verts, f.outer), a = s.verts[f.outer[0]];
      // dirección de referencia: el primer lado, hecho perpendicular a la normal
      let x: Vec3 = [1, 0, 0];
      for (const q of f.outer.slice(1)) { const d: Vec3 = [s.verts[q][0] - a[0], s.verts[q][1] - a[1], s.verts[q][2] - a[2]], l = Math.hypot(...d); if (l > 1e-6) { x = [d[0] / l, d[1] / l, d[2] / l]; break; } }
      const bounds = [e(`FACE_OUTER_BOUND('',${loop(f.outer)},.T.)`), ...f.holes.map((h) => e(`FACE_BOUND('',${loop(h)},.T.)`))];
      return e(`ADVANCED_FACE('',(${bounds.join(',')}),${e(`PLANE('',${axis(a, n, x)})`)},.T.)`);
    });
    return e(`MANIFOLD_SOLID_BREP(${stepString(s.name)},${e(`CLOSED_SHELL('',(${faces.join(',')}))`)})`);
  };

  const cylBrep = (s: ExportSolid): string => {
    const c = s.cylinder!, neg = (v: Vec3): Vec3 => [-v[0], -v[1], -v[2]];
    const at = (r: number, h: number): Vec3 => [0, 1, 2].map((i) => c.origin[i] + c.ref[i] * r + c.dir[i] * h) as Vec3;
    const top = [0, 1, 2].map((i) => c.origin[i] + c.dir[i] * c.h) as Vec3;
    const wall = (r: number, outward: boolean): { face: string; b: string; t: string } => {
      const vb = e(`VERTEX_POINT('',${pt(at(r, 0))})`), vt = e(`VERTEX_POINT('',${pt(at(r, c.h))})`);
      const cb = e(`EDGE_CURVE('',${vb},${vb},${e(`CIRCLE('',${axis(c.origin, c.dir, c.ref)},${num(r)})`)},.T.)`);
      const ct = e(`EDGE_CURVE('',${vt},${vt},${e(`CIRCLE('',${axis(top, c.dir, c.ref)},${num(r)})`)},.T.)`);
      const seam = e(`EDGE_CURVE('',${vb},${vt},${e(`LINE('',${pt(at(r, 0))},${e(`VECTOR('',${dir(c.dir)},1.)`)})`)},.T.)`);
      const o = (id: string, f: boolean): string => e(`ORIENTED_EDGE('',*,*,${id},${f ? '.T.' : '.F.'})`);
      const list = outward ? [o(cb, true), o(seam, true), o(ct, false), o(seam, false)] : [o(cb, false), o(seam, true), o(ct, true), o(seam, false)];
      const surf = e(`CYLINDRICAL_SURFACE('',${axis(c.origin, c.dir, c.ref)},${num(r)})`);
      return { face: e(`ADVANCED_FACE('',(${e(`FACE_OUTER_BOUND('',${e(`EDGE_LOOP('',(${list.join(',')}))`)},.T.)`)}),${surf},${outward ? '.T.' : '.F.'})`), b: cb, t: ct };
    };
    const out = wall(c.r, true), inn = c.ri > 0 ? wall(c.ri, false) : null;
    const cap = (o: Vec3, z: Vec3, oe: string, ie: string | undefined, f: boolean): string => {
      const lp = (id: string, d: boolean): string => e(`EDGE_LOOP('',(${e(`ORIENTED_EDGE('',*,*,${id},${d ? '.T.' : '.F.'})`)}))`);
      const b = [e(`FACE_OUTER_BOUND('',${lp(oe, f)},.T.)`), ...(ie ? [e(`FACE_BOUND('',${lp(ie, !f)},.T.)`)] : [])];
      return e(`ADVANCED_FACE('',(${b.join(',')}),${e(`PLANE('',${axis(o, z, c.ref)})`)},.T.)`);
    };
    const faces = [out.face, ...(inn ? [inn.face] : []), cap(c.origin, neg(c.dir), out.b, inn?.b, false), cap(top, c.dir, out.t, inn?.t, true)];
    return e(`MANIFOLD_SOLID_BREP(${stepString(s.name)},${e(`CLOSED_SHELL('',(${faces.join(',')}))`)})`);
  };

  const groups = new Map<string, (Prod & { label: string })[]>(), styled: string[] = [], colors = new Map<string, string>();
  for (const s of solids) {
    const p = product(s.name, (ax) => {
      const brep = s.cylinder ? cylBrep(s) : planarBrep(s);
      let st = colors.get(s.color);
      if (!st) {
        const v = [1, 3, 5].map((i) => parseInt(s.color.slice(i, i + 2), 16) / 255);
        const fa = e(`FILL_AREA_STYLE('',(${e(`FILL_AREA_STYLE_COLOUR('',${e(`COLOUR_RGB('',${v.map(num).join(',')})`)})`)}))`);
        st = e(`PRESENTATION_STYLE_ASSIGNMENT((${e(`SURFACE_STYLE_USAGE(.BOTH.,${e(`SURFACE_SIDE_STYLE('',(${e(`SURFACE_STYLE_FILL_AREA(${fa})`)}))`)})`)}))`);
        colors.set(s.color, st);
      }
      styled.push(e(`STYLED_ITEM('color',(${st}),${brep})`));
      return e(`ADVANCED_BREP_SHAPE_REPRESENTATION(${stepString(s.name)},(${ax},${brep}),${ctx})`);
    });
    (groups.get(s.group) ?? groups.set(s.group, []).get(s.group)!).push({ ...p, label: s.name });
  }
  e(`MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(${styled.join(',')}),${ctx})`);
  assemble(name, [...groups].map(([g, list]) => ({ ...assemble(g, list), label: g })));

  const head = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('MuebleCAD'),'2;1');\nFILE_NAME(${stepString(name)},'${opts.fecha ?? new Date().toISOString().slice(0, 19)}',(''),(''),'MuebleCAD','MuebleCAD','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));\nENDSEC;\nDATA;\n`;
  return { text: `${head}${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`, warnings, count: solids.length };
}
