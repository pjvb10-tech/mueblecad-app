import { EXPORT_3D, type Export3D } from '../core/formats/detect';
import { groupOf } from '../core/furniture';
import type { Project } from '../core/types';
import { formDialog, infoDialog } from './drawingDialogs';
import { download } from './exporters';
import { Cancelled, withFormats } from './formatsClient';

/** «Exportar 3D»: STEP, COLLADA, OBJ, GLB, 3MF y STL del proyecto o de un mueble. */
export function setupExportModel(button: HTMLElement, ctx: { project(): Project; selected(): string | null; toast(text: string, ms?: number): void }): void {
  button.onclick = async () => {
    const p = ctx.project();
    if (!p.parts.length) { ctx.toast('El proyecto no tiene piezas que exportar.'); return; }
    const groups = [...new Set(p.parts.map(groupOf))], sel = ctx.selected();
    const v = await formDialog('Exportar modelo 3D', [
      { key: 'format', label: 'Formato', type: 'select', value: 'step', wide: true, options: EXPORT_3D.map((f) => [f.id, f.label]) },
      { key: 'what', label: 'Qué exportar', type: 'select', value: sel && groups.includes(sel) ? `g:${sel}` : 'all', wide: true, options: [['all', `Todo el proyecto (${p.parts.length} piezas)`], ...groups.map((g): [string, string] => [`g:${g}`, g])] },
      { key: 'up', label: 'Eje vertical', type: 'select', value: 'auto', options: [['auto', 'El habitual del formato'], ['z', 'Z hacia arriba'], ['y', 'Y hacia arriba']] },
      { key: 'bought', label: 'Elementos comprados', type: 'select', value: 'si', options: [['si', 'Incluirlos'], ['no', 'Solo lo que se fabrica']] },
    ], { ok: 'Exportar', note: 'Medidas en milímetros (el GLB en metros, como pide su estándar).' });
    if (!v) return;
    const ids = v.what === 'all' ? undefined : p.parts.filter((q) => groupOf(q) === v.what.slice(2)).map((q) => q.id);
    const base = (v.what === 'all' ? p.name : v.what.slice(2)).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_').trim().slice(0, 80) || 'modelo';
    try {
      const r = await withFormats('Exportando el modelo…', (s) => s.export3d(p, v.format as Export3D, base, { ids, purchased: v.bought === 'si', ...(v.up === 'auto' ? {} : { up: v.up as 'y' | 'z' }) }));
      for (const f of r.files) download(f.name, f.data as BlobPart, 'application/octet-stream');
      ctx.toast(`Exportado: ${r.files.map((f) => f.name).join(' y ')} (${r.count} piezas).`, 5000);
      if (r.warnings.length) await infoDialog('Exportado con avisos', r.warnings, 'warn');
    } catch (e) { if (!(e instanceof Cancelled)) await infoDialog('No se pudo exportar', [e instanceof Error ? e.message : String(e)], 'warn'); }
  };
}
