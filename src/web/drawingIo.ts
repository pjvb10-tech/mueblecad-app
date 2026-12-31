import { drawingToDxf, drawingsToDxfFiles } from '../core/dxfDrawing';
import type { Export2D } from '../core/formats/engine';
import { drawingToPdf, parseScale, pdfLayout, PAPER_MM, type PdfOptions } from '../core/pdfDrawing';
import type { Drawing } from '../core/types';
import { formDialog } from './drawingDialogs';
import { withFormats } from './formatsClient';
import { download } from './exporters';
import type { DrawingsUi } from './drawingUi';

/**
 * Exportar el dibujo 2D desde la interfaz: DXF, DWG, HPGL/PLT y PDF vectorial con cajetín. Importar pasa por «Importar…» (importDialog.ts).
 * Se conecta con `drawings.setIoHandlers`; las funciones puras están en src/core/dxfDrawing.ts y pdfDrawing.ts.
 */

const safeName = (s: string): string => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_').slice(0, 80) || 'dibujo';

export function setupDrawingIo(drawings: DrawingsUi, ctx: { toast(text: string, ms?: number): void; importFile(file: File): Promise<void> }): void {
  const importDxf = (file: File): Promise<void> => ctx.importFile(file);

  async function exportDxf(d: Drawing): Promise<void> {
    const all = drawings.drawings();
    const v = await formDialog('Exportar plano', [
      { key: 'format', label: 'Formato', type: 'select', value: 'dxf', wide: true, options: [['dxf', 'DXF (lo lee casi cualquier programa y tienda)'], ['dwg-2013', 'DWG 2013 (AutoCAD 2013 o posterior)'], ['dwg-2010', 'DWG 2010'], ['dwg-2004', 'DWG 2004'], ['dwg-2000', 'DWG 2000 (programas antiguos)'], ['dwg-2018', 'DWG 2018'], ['plt', 'HPGL .plt (plotter o cortadora, escala 1:1)']] },
      ...(all.length > 1 ? [{ key: 'scope', label: 'Qué exportar', type: 'select' as const, value: 'one', wide: true, options: [['one', `Dibujo activo: ${d.name}`], ['all', `Todos (${all.length}) en un solo archivo, con prefijo de capa`], ['files', `Todos: un archivo por dibujo (${all.length} descargas)`]] as [string, string][] }] : []),
    ], { ok: 'Exportar', note: 'Unidades: milímetros. Las cotas salen como líneas y texto.', check: (x) => (x.format === 'plt' && x.scope === 'all' ? 'El HPGL lleva un solo dibujo: elige el activo o un archivo por dibujo.' : null) });
    if (!v) return;
    const scope = v.scope ?? 'one';
    if (v.format === 'dxf') {
      if (scope === 'one') download(`${safeName(d.name)}.dxf`, drawingToDxf(d), 'application/dxf');
      else if (scope === 'all') download('dibujos.dxf', drawingToDxf(all), 'application/dxf');
      else for (const f of drawingsToDxfFiles(all)) download(f.name, f.text, 'application/dxf');
    } else {
      const [format, version] = v.format.split('-') as [Export2D, string | undefined];
      const jobs: [Drawing | Drawing[], string][] = scope === 'one' ? [[d, safeName(d.name)]] : scope === 'all' ? [[all, 'dibujos']] : all.map((x) => [x, safeName(x.name)]);
      const files = await withFormats('Exportando el plano…', async (s) => { const out = []; for (const [x, base] of jobs) out.push(await s.exportDrawing(x, format, base, version)); return out; });
      for (const f of files) download(f.name, f.data as BlobPart, 'application/octet-stream');
    }
    ctx.toast('Plano exportado (unidades mm).', 4000);
  }

  function optionsOf(d: Drawing, v: Record<string, string>): PdfOptions {
    return {
      paper: v.paper as PdfOptions['paper'], orientation: v.orientation as 'landscape' | 'portrait', scale: parseScale(v.scale.trim() || 'fit'),
      colors: v.colors as 'layer' | 'mono', title: v.titulo || d.name,
      ...(v.tb === 'si' ? { titleBlock: { titulo: v.titulo || d.name, autor: v.autor || undefined, fecha: v.fecha || new Date().toISOString().slice(0, 10) } } : {}),
    };
  }

  async function exportPdf(d: Drawing): Promise<void> {
    const today = new Date().toISOString().slice(0, 10);
    const v = await formDialog('Exportar PDF', [
      { key: 'paper', label: 'Papel', type: 'select', value: 'A3', options: Object.keys(PAPER_MM).map((k) => [k, `${k} (${PAPER_MM[k][0]}×${PAPER_MM[k][1]} mm)`]) },
      { key: 'orientation', label: 'Orientación', type: 'select', value: 'landscape', options: [['landscape', 'Horizontal'], ['portrait', 'Vertical']] },
      { key: 'scale', label: 'Escala', type: 'text', value: 'fit', note: '"fit" = la mayor escala normalizada que cabe; o 1:50, 1:20, 0.02…' },
      { key: 'colors', label: 'Colores', type: 'select', value: 'layer', options: [['layer', 'Por capa'], ['mono', 'Todo en negro']] },
      { key: 'tb', label: 'Cajetín', type: 'select', value: 'si', options: [['si', 'Con cajetín'], ['no', 'Sin cajetín']] },
      { key: 'titulo', label: 'Título', type: 'text', value: d.name, wide: true },
      { key: 'autor', label: 'Autor', type: 'text', value: '' },
      { key: 'fecha', label: 'Fecha', type: 'text', value: today },
    ], {
      ok: 'Exportar',
      check: (x) => { try { pdfLayout(d, optionsOf(d, x)); return null; } catch (e) { return e instanceof Error ? e.message : String(e); } },
    });
    if (!v) return;
    const opts = optionsOf(d, v);
    const bytes = drawingToPdf(d, opts);
    download(`${safeName(d.name)}.pdf`, bytes as BlobPart, 'application/pdf');
    ctx.toast(`PDF exportado: ${v.paper} · escala ${pdfLayout(d, opts).scaleLabel}.`, 5000);
  }

  drawings.setIoHandlers({ importDxf, exportDxf, exportPdf });
}
