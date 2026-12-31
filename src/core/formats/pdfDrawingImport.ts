import { DrawingBuilder, PathTracer, ap2, mul2, type Import2DOptions, type Import2DResult, type Mat2, type Style2D } from './vector2d';

/** PDF vectorial -> dibujo 2D con pdf.js: líneas, curvas, textos y capas (OCG). Los PDF escaneados no sirven (son una foto). */

export interface PdfImportOptions extends Import2DOptions { /** Página, desde 1. */ pagina?: number; /** Escala del plano: 50 si es 1:50. */ escalaPlano?: number; textos?: boolean }

interface OpList { fnArray: number[]; argsArray: unknown[] }
interface PdfPage { view: number[]; rotate: number; userUnit: number; getOperatorList(): Promise<OpList>; getTextContent(): Promise<{ items: { str?: string; transform?: number[]; width?: number }[] }>; cleanup(): void }
interface PdfDoc { numPages: number; getPage(n: number): Promise<PdfPage>; getOptionalContentConfig(): Promise<{ getGroup(id: string): { name?: string } | null }>; }
interface PdfJs { getDocument(o: object): { promise: Promise<PdfDoc>; destroy(): Promise<void> }; OPS: Record<string, number> }

async function loadPdfJs(): Promise<PdfJs> {
  const g = globalThis as { pdfjsWorker?: unknown };
  // el «worker» de pdf.js corre en este mismo hilo, que ya es un worker (o Node): así no hay que buscar otro archivo en disco
  g.pdfjsWorker ??= await import('pdfjs-dist/legacy/build/pdf.worker.mjs' as string);
  return (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as PdfJs;
}

export async function pdfToDrawing(bytes: Uint8Array, opts: PdfImportOptions = {}): Promise<Import2DResult & { paginas: number; pagina: number }> {
  const P = await loadPdfJs();
  const task = P.getDocument({ data: bytes.slice(), useSystemFonts: false, disableFontFace: true, isEvalSupported: false, useWorkerFetch: false, verbosity: 0 });
  let doc: PdfDoc;
  try { doc = await task.promise; }
  catch (e) { throw new Error(/password/i.test(String((e as Error).name) + String((e as Error).message)) ? 'El PDF está protegido con contraseña: quítasela y vuelve a intentarlo.' : `No pude abrir el PDF: ${(e as Error).message}`); }
  try {
    const n = opts.pagina ?? 1;
    if (!(Number.isInteger(n) && n >= 1 && n <= doc.numPages)) throw new Error(`El PDF tiene ${doc.numPages} página(s); pediste la ${n}.`);
    const page = await doc.getPage(n);
    const b = new DrawingBuilder(opts);
    const k = (25.4 / 72) * (page.userUnit || 1) * (opts.escalaPlano ?? 1);
    if (!opts.escalaPlano) b.warnings.push('El PDF está en milímetros de papel (1:1). Si el plano está a escala (1:50…), indícala al importar.');
    const [vx0, vy0, vx1, vy1] = page.view;
    const rot = ((page.rotate % 360) + 360) % 360;
    const base: Mat2 = rot === 90 ? [0, -k, k, 0, -vy0 * k, vx1 * k] : rot === 180 ? [-k, 0, 0, -k, vx1 * k, vy1 * k] : rot === 270 ? [0, k, -k, 0, vy1 * k, -vx0 * k] : [k, 0, 0, k, -vx0 * k, -vy0 * k];
    const ocg = await doc.getOptionalContentConfig().catch(() => null);
    const ol = await page.getOperatorList();
    const O = P.OPS;
    let m = base, stroke = '#000000', fill = '#000000', images = 0;
    const stack: { m: Mat2; stroke: string; fill: string }[] = [], marks: (string | null)[] = [];
    const layer = (): string => { for (let i = marks.length - 1; i >= 0; i--) if (marks[i]) return marks[i]!; return '0'; };
    const col = (a: unknown): string => { const c = (a as unknown[])?.[0]; return typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c.toLowerCase() : '#000000'; };
    const paint = (op: number): 's' | 'f' | null => ([O.stroke, O.closeStroke].includes(op) ? 's' : [O.fillStroke, O.eoFillStroke, O.closeFillStroke, O.closeEOFillStroke].includes(op) ? 's' : [O.fill, O.eoFill].includes(op) ? 'f' : null);
    ol.fnArray.forEach((fn, i) => {
      const a = ol.argsArray[i] as unknown[];
      if (fn === O.save) stack.push({ m, stroke, fill });
      else if (fn === O.restore) { const s = stack.pop(); if (s) ({ m, stroke, fill } = s); }
      else if (fn === O.transform) m = mul2(m, a as unknown as Mat2);
      else if (fn === O.paintFormXObjectBegin) { stack.push({ m, stroke, fill }); if (Array.isArray(a?.[0]) || ArrayBuffer.isView(a?.[0])) m = mul2(m, Array.from(a[0] as number[]) as Mat2); }
      else if (fn === O.paintFormXObjectEnd) { const s = stack.pop(); if (s) ({ m, stroke, fill } = s); }
      else if (fn === O.setStrokeRGBColor) stroke = col(a);
      else if (fn === O.setFillRGBColor) fill = col(a);
      else if (fn === O.beginMarkedContentProps) { const p = a?.[1] as { type?: string; id?: string } | undefined; marks.push(a?.[0] === 'OC' && p?.id ? b.layer(ocg?.getGroup(p.id)?.name ?? '0') : null); }
      else if (fn === O.beginMarkedContent) marks.push(null);
      else if (fn === O.endMarkedContent) marks.pop();
      else if (fn === O.paintImageXObject || fn === O.paintInlineImageXObject || fn === O.paintImageMaskXObject) images++;
      else if (fn === O.constructPath) {
        const kind = paint(a[0] as number), data = (a[1] as (Float32Array | null)[])?.[0];
        if (!kind || !data) return; // recortes y trayectorias sin pintar
        const c = kind === 's' ? stroke : fill;
        const st: Style2D = { layer: layer(), ...(c === '#000000' || c === '#ffffff' ? {} : { color: c }) };
        if (kind === 'f' && c === '#ffffff') return; // máscaras blancas de fondo
        const t = new PathTracer(b, st, true), M = m;
        const pt = (q: number): [number, number] => ap2(M, data[q], data[q + 1]);
        for (let q = 0; q < data.length;) {
          const d = data[q++];
          if (d === 0) { t.move(pt(q)); q += 2; } else if (d === 1) { t.line(pt(q)); q += 2; } else if (d === 2) { t.curve(pt(q), pt(q + 2), pt(q + 4)); q += 6; }
          else if (d === 3) { const s = t.at, c1 = pt(q), e = pt(q + 2); t.curve([s[0] + (2 / 3) * (c1[0] - s[0]), s[1] + (2 / 3) * (c1[1] - s[1])], [e[0] + (2 / 3) * (c1[0] - e[0]), e[1] + (2 / 3) * (c1[1] - e[1])], e); q += 4; }
          else if (d === 4) t.close(); else break;
        }
        t.flush([O.closeStroke, O.closeFillStroke, O.closeEOFillStroke, O.fill, O.eoFill, O.fillStroke, O.eoFillStroke].includes(a[0] as number) && a[0] !== O.stroke);
      }
    });
    if (opts.textos !== false) {
      const tc = await page.getTextContent();
      const L = tc.items.length ? b.layer('Textos') : '';
      for (const it of tc.items) if (it.str?.trim() && it.transform) { const q = mul2(base, it.transform as Mat2); b.text([q[4], q[5]], Math.hypot(q[2], q[3]) * 0.72, it.str, (Math.atan2(q[1], q[0]) * 180) / Math.PI, { layer: L }); }
    }
    if (!b.entities.length) throw new Error(images ? 'Este PDF es una imagen (escaneado o foto): no tiene líneas que importar. Pide el plano en DWG, DXF o PDF exportado desde el programa de dibujo.' : `La página ${n} del PDF está vacía.`);
    if (images) b.warnings.push(`La página trae ${images} imagen(es) que no se importan.`);
    page.cleanup();
    return { ...b.finish(), paginas: doc.numPages, pagina: n };
  } finally { await task.destroy(); }
}
