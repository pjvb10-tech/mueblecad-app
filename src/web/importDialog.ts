import { addImported } from '../core/formats/apply';
import { FORMATS, GUIDES, acceptList, type FormatKind } from '../core/formats/detect';
import type { DrawingReadOptions } from '../core/formats/engine';
import { groupOf } from '../core/furniture';
import { validateDrawing } from '../core/drawing';
import { MESH_UNITS, detectUnit, type MeshUnit } from '../core/meshImport';
import { partBounds } from '../core/solids';
import type { DrawingPlane, Project } from '../core/types';
import { reviewBoards } from './boardsDialog';
import { dialogClosed } from './dialogClose';
import { formDialog, infoDialog, type DialogField } from './drawingDialogs';
import { esc } from './drawingRender';
import type { DrawingsUi } from './drawingUi';
import { Cancelled, busy, openFormats, type FormatSession, type ModelInfo } from './formatsClient';

/** «Importar…»: única entrada para todos los formatos. Reconoce el archivo por su contenido y pregunta solo lo que el archivo no dice. */

export interface ImportCtx {
  project(): Project;
  /** Un solo punto de deshacer, aplica y guarda. */
  commit(change: () => void): Promise<void>;
  toast(text: string, ms?: number): void;
  select(group: string): void;
  drawings: DrawingsUi;
  openProject(text: string): Promise<void>;
}

const UNIT_LABEL: Record<MeshUnit, string> = { mm: 'Milímetros', cm: 'Centímetros', m: 'Metros', in: 'Pulgadas', ft: 'Pies' };
const yesNo: [string, string][] = [['no', 'No'], ['si', 'Sí']];
const mm = (v: number): string => v.toLocaleString('es', { maximumFractionDigits: v < 10 ? 2 : 0 });

export function setupImport(ctx: ImportCtx, button: HTMLElement): { importFile(file: File): Promise<void>; pick(kind?: FormatKind): void } {
  const picker = document.createElement('input');
  picker.type = 'file'; picker.hidden = true; picker.id = 'importFile';
  document.body.append(picker);
  const pick = (kind?: FormatKind): void => { picker.accept = `${acceptList(kind)}${kind ? '' : ',.json'}`; picker.value = ''; picker.click(); };
  picker.onchange = () => { const f = picker.files?.[0]; if (f) void importFile(f); };

  let running = false;
  async function importFile(file: File): Promise<void> {
    if (running) { ctx.toast('Espera a que termine la importación en curso.'); return; }
    running = true;
    const s = openFormats();
    try {
      if (file.size > 200 * 1024 * 1024) throw new Error('El archivo pesa más de 200 MB: exporta solo lo que necesitas o divídelo.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const wait = busy(`Leyendo «${file.name}»…`, () => s.close());
      const r = await s.open(bytes, file.name).finally(wait);
      if (r.kind === 'proyecto') await ctx.openProject(new TextDecoder().decode(bytes));
      else if (r.kind === 'dibujo') await importDrawing(s, file, r.format, r.label);
      else await importModel(s, file, r.label, r.model!);
    } catch (e) {
      if (!(e instanceof Cancelled)) await infoDialog('No se pudo importar', [e instanceof Error ? e.message : String(e)], 'warn');
    } finally { running = false; s.close(); }
  }

  async function importDrawing(s: FormatSession, file: File, id: string, label: string): Promise<void> {
    const dxf = id === 'dxf' || id === 'dwg', base = file.name.replace(/\.[^.]+$/, '');
    const fields: DialogField[] = [
      { key: 'name', label: 'Nombre del dibujo', type: 'text', value: base, wide: true },
      { key: 'plane', label: 'Plano', type: 'select', value: 'xy', options: [['xy', 'Alzado frontal'], ['xz', 'Planta (visto desde arriba)'], ['yz', 'Alzado lateral']] },
      ...(dxf ? [
        { key: 'units', label: 'Unidades del archivo', type: 'select', value: 'auto', options: [['auto', 'Las que declara el archivo'], ...Object.entries(UNIT_LABEL)] as [string, string][] },
        { key: 'noDims', label: 'Sin cotas', type: 'select', value: 'no', options: yesNo },
        { key: 'noFrozen', label: 'Sin capas congeladas', type: 'select', value: 'no', options: yesNo },
        { key: 'blocks', label: 'Bloques (INSERT)', type: 'select', value: 'edit', wide: true, options: [['edit', 'Conservarlos como bloques editables'], ['explode', 'Explotarlos en entidades sueltas']] },
      ] as DialogField[] : id === 'pdf' ? [
        { key: 'page', label: 'Página', type: 'number', value: 1 },
        { key: 'scale', label: 'Escala del plano 1:', type: 'number', value: 1, note: 'Ej. 50 si el plano está a 1:50. Con 1 quedan los milímetros del papel.' },
      ] as DialogField[] : [
        { key: 'scale', label: 'Factor de escala', type: 'number', value: 1, note: 'Multiplica las medidas del archivo.' },
      ] as DialogField[]),
    ];
    let values: Record<string, string> | null = null, error = '';
    for (;;) {
      values = await formDialog(`Importar ${label}`, fields.map((f) => ({ ...f, value: values?.[f.key] ?? f.value })), { ok: 'Importar', note: error || 'Crea un dibujo 2D nuevo; el resto del proyecto no cambia.', check: (x) => (x.scale !== undefined && !(Number(x.scale) > 0) ? 'La escala debe ser un número mayor que 0.' : null) });
      if (!values) return;
      const v = values;
      const opts: DrawingReadOptions = {
        name: v.name.trim() || base, plane: v.plane as DrawingPlane,
        ...(dxf ? { units: v.units as DrawingReadOptions['units'], dropDimensions: v.noDims === 'si', dropFrozen: v.noFrozen === 'si', explodeBlocks: v.blocks === 'explode' } : {}),
        ...(id === 'pdf' ? { pagina: Math.round(Number(v.page)) } : {}),
        ...(v.scale && Number(v.scale) !== 1 ? { escala: Number(v.scale) } : {}),
      };
      const wait = busy('Convirtiendo el dibujo…', () => s.close());
      try {
        const r = await s.drawing(opts).finally(wait);
        const bad = validateDrawing(r.drawing);
        if (bad) throw new Error(`El archivo produjo un dibujo no válido: ${bad}`);
        await ctx.drawings.addDrawing(r.drawing);
        await infoDialog(`${label} importado`, [
          `${r.entities.toLocaleString('es')} entidades en «${r.drawing.name}».${r.motor ? ` ${r.motor}.` : ''}${r.units ? ` Unidades: ${r.units}.` : ''}${r.paginas && r.paginas > 1 ? ` El PDF tiene ${r.paginas} páginas; importa las demás una por una.` : ''}`,
          ...r.warnings,
        ], r.warnings.length ? 'warn' : 'normal');
        return;
      } catch (e) { if (e instanceof Cancelled || dxf) throw e; error = `⚠ ${e instanceof Error ? e.message : String(e)}`; } // en PDF, SVG y PLT se puede corregir la página o la escala
    }
  }

  async function importModel(s: FormatSession, file: File, label: string, m: ModelInfo): Promise<void> {
    const proj = ctx.project(), mats = proj.materials.filter((x) => !x.purchased);
    if (!mats.length) throw new Error('No hay materiales para asignar; agrega uno en «Materiales».');
    const base = file.name.replace(/\.[^.]+$/, '');
    const declared = m.toMm ? (Object.keys(MESH_UNITS) as MeshUnit[]).find((u) => Math.abs(MESH_UNITS[u] / m.toMm! - 1) < 1e-9) : undefined;
    const guess = detectUnit(Math.max(...m.box));
    const unitOptions: [string, string][] = [...(m.toMm ? [['auto', `La que declara el archivo${declared ? ` (${UNIT_LABEL[declared].toLowerCase()})` : ` (1 unidad = ${m.toMm} mm)`}`] as [string, string]] : []), ...(Object.entries(UNIT_LABEL) as [string, string][])];
    const size = (v: Record<string, string>): number[] => { const k = (v.unit === 'auto' ? m.toMm! : MESH_UNITS[v.unit as MeshUnit]) * (Number(v.scale) || 0), b = m.box.map((x) => x * k); return v.up === 'z' ? [b[0], b[2], b[1]] : v.up === 'x' ? [b[1], b[0], b[2]] : b; };
    const fields: DialogField[] = [
      { key: 'name', label: 'Nombre', type: 'text', value: base, wide: true },
      { key: 'unit', label: m.toMm ? 'Unidad' : 'Unidad (el archivo no la dice: confírmala)', type: 'select', value: m.toMm ? 'auto' : guess, wide: true, options: unitOptions },
      { key: 'up', label: 'Eje vertical en el archivo', type: 'select', value: m.up ?? 'y', options: [['y', 'Y hacia arriba'], ['z', 'Z hacia arriba (CAD)'], ['x', 'X hacia arriba']] },
      { key: 'scale', label: 'Escala extra', type: 'number', value: 1 },
      ...(m.objects > 1 ? [{ key: 'split', label: 'Piezas', type: 'select', value: 'objetos', wide: true, options: [['objetos', `Una por objeto (${m.objects})`], ['uno', 'Todo en una sola pieza']] } as DialogField] : []),
      ...(m.sets > 1 ? [{ key: 'group', label: 'Muebles', type: 'select', value: 'archivo', wide: true, options: [['archivo', 'Todo en un mueble'], ['conjuntos', 'Uno por conjunto del archivo']] } as DialogField] : []),
      ...(m.colors ? [{ key: 'colors', label: 'Colores', type: 'select', value: 'si', wide: true, options: [['si', `Los del archivo (${m.colors})`], ['no', 'El del material elegido']] } as DialogField] : []),
      { key: 'mat', label: 'Material', type: 'select', value: mats[0].id, wide: true, options: mats.map((x) => [x.id, x.name]) },
      ...(m.tooBig ? [{ key: 'dec', label: 'Simplificar', type: 'select', value: 'si', wide: true, options: [['si', 'Reducir a 200 000 triángulos por pieza (pierde detalle)'], ['no', 'No importar si se pasa del máximo']] } as DialogField] : []),
    ];
    let values: Record<string, string> | null = null, error = '';
    for (;;) {
      values = await formDialog(`Importar ${label}`, fields.map((f) => ({ ...f, value: values?.[f.key] ?? f.value })), {
        ok: 'Importar',
        note: [error, `${m.objects} objeto(s), ${m.triangles.toLocaleString('es')} triángulos.`, ...m.avisos].filter(Boolean).join(' '),
        live: (v) => { const b = size(v), M = Math.max(...b); return `Medida resultante: ${mm(b[0])} × ${mm(b[1])} × ${mm(b[2])} mm (ancho × alto × fondo).${M > 50_000 ? ' Más de 50 m: revisa la unidad.' : M < 5 ? ' Menos de 5 mm: revisa la unidad.' : ''}`; },
        check: (x) => (Number(x.scale) > 0 ? null : 'La escala debe ser un número mayor que 0.'),
      });
      if (!values) return;
      const v = values, now = ctx.project();
      const maxX = now.parts.reduce((a, p) => Math.max(a, partBounds(p).max[0]), -Infinity);
      const wait = busy('Creando las piezas…', () => s.close());
      try {
        // la espera cubre también el guardado: con cientos de piezas tarda unos segundos
        const { result, boxes } = await s.parts({
          nombre: v.name.trim() || base, ...(v.unit === 'auto' ? {} : { unidad: v.unit as MeshUnit }), ejeArriba: v.up as 'x' | 'y' | 'z', escala: Number(v.scale),
          separar: (v.split ?? 'objetos') as 'objetos' | 'uno', material: v.mat, decimar: v.dec === 'si', posicion: [Number.isFinite(maxX) ? maxX + 100 : 0, 0, 0],
        }, now.materials);
        let ids: string[] = [], first = '';
        await ctx.commit(() => {
          const p = ctx.project();
          ids = addImported(p, result, { nombre: v.name.trim() || base, colores: v.colors === 'si', agrupar: v.group as 'archivo' | 'conjuntos' | undefined });
          const one = p.parts.find((q) => q.id === ids[0]);
          first = one ? groupOf(one) : '';
        });
        wait();
        if (first) ctx.select(first);
        ctx.toast(`Importado: ${ids.length} pieza(s).`, 5000);
        const extra = result.avisos.filter((a) => !m.avisos.includes(a));
        if (extra.length) await infoDialog(`${label} importado con avisos`, extra, 'warn');
        if (boxes) await reviewBoards(ctx, s, ids, `Se encontraron ${boxes} tablero(s) en «${file.name}». Marca los que quieras pasar a piezas de MuebleCAD para que entren en la lista de cortes; el resto se queda como modelo 3D.`);
        return;
      } catch (e) { if (e instanceof Cancelled) throw e; error = `⚠ ${e instanceof Error ? e.message : String(e)}`; } finally { wait(); }
    }
  }

  function openPanel(): void {
    const meshes = ctx.project().parts.filter((p) => p.form === 'mesh').length;
    const dlg = document.createElement('dialog');
    dlg.dataset.live = '1';
    dlg.style.width = '560px';
    const list = (k: FormatKind): string => FORMATS.filter((f) => f.kind === k).map((f) => f.label).join(', ');
    dlg.innerHTML = `<form method="dialog"><h3>Importar</h3>
      <button type="button" class="primary" data-pick style="width:100%;padding:22px 12px;white-space:normal">Elegir un archivo<br /><span style="font-weight:400">o arrástralo a la ventana en cualquier momento</span></button>
      <p class="note"><b>Modelos 3D:</b> ${esc(list('modelo'))}.</p>
      <p class="note"><b>Planos y dibujos 2D:</b> ${esc(list('dibujo'))}.</p>
      <p class="note">El formato se reconoce por el contenido. Nada sale de este equipo.</p>
      <details><summary>¿Tu taller usa otro programa? Qué pedirle</summary><div class="note" style="max-height:32vh;overflow:auto">
        <p><b>SketchUp:</b> el .skp se abre directamente (versiones 3 a 2026). Si alguno falla: Archivo &gt; Exportar &gt; Modelo 3D &gt; COLLADA (.dae), OBJ o STL.</p>
        ${Object.entries(GUIDES).filter(([k]) => !['skb', 'bak', 'cut', 'sldasm', 'iam', 'f3z', 'rfa'].includes(k)).map(([, t]) => `<p>${esc(t)}</p>`).join('')}</div></details>
      ${meshes ? `<hr style="border:0;border-top:1px solid var(--line);margin:14px 0" /><button type="button" data-boards>Buscar tableros en las mallas del proyecto (${meshes})…</button>` : ''}
      <div class="actions" style="flex-direction:row-reverse;justify-content:flex-start;margin-top:12px"><button value="cancel">Cerrar</button></div></form>`;
    document.body.append(dlg);
    dlg.querySelector<HTMLButtonElement>('[data-pick]')!.onclick = () => { dlg.close(); pick(); };
    const b = dlg.querySelector<HTMLButtonElement>('[data-boards]');
    if (b) b.onclick = async () => {
      dlg.close();
      const s = openFormats();
      try { await reviewBoards(ctx, s, ctx.project().parts.filter((p) => p.form === 'mesh').map((p) => p.id), 'Marca los tableros que quieras pasar a piezas de MuebleCAD para que entren en la lista de cortes; el resto se queda como modelo 3D.'); }
      catch (e) { if (!(e instanceof Cancelled)) ctx.toast(e instanceof Error ? e.message : String(e), 7000); } finally { s.close(); }
    };
    dlg.showModal();
    void dialogClosed(dlg).then(() => dlg.remove());
  }
  button.onclick = openPanel;

  // arrastrar y soltar sobre la ventana
  const hasFile = (e: DragEvent): boolean => !!e.dataTransfer?.types.includes('Files') && !document.querySelector('dialog[open]');
  window.addEventListener('dragover', (e) => { if (hasFile(e)) { e.preventDefault(); e.dataTransfer!.dropEffect = 'copy'; } });
  window.addEventListener('drop', (e) => { if (!hasFile(e)) return; e.preventDefault(); const f = e.dataTransfer!.files[0]; if (f) void importFile(f); });
  return { importFile, pick };
}
