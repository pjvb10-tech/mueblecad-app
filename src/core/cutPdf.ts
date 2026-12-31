import { pdfText } from './pdfDrawing';

/** PDF de tablas (A4, varias páginas, sin dependencias) para imprimir listas de corte. Texto en Helvetica WinAnsi, como el resto de los PDF. */
export interface PdfTable { title: string; before: string[][]; header: string[] | null; rows: string[][]; /** Columnas numéricas (a la derecha). */ right: boolean[] }

const PT = 72 / 25.4, MARGIN = 12 * PT;
const width = (s: string, size: number): number => pdfText(s).width * size;
const n = (v: number): string => String(Number(v.toFixed(2)));

function wrap(s: string, max: number, size: number): string[] {
  const out: string[] = [];
  let line = '';
  for (let word of s.split(/\s+/).filter(Boolean)) {
    if (line && width(`${line} ${word}`, size) <= max) { line += ` ${word}`; continue; }
    if (line) out.push(line);
    while (width(word, size) > max && word.length > 1) { let k = word.length - 1; while (k > 1 && width(word.slice(0, k), size) > max) k--; out.push(word.slice(0, k)); word = word.slice(k); }
    line = word;
  }
  if (line) out.push(line);
  return out.length ? out : [''];
}

export function tablesToPdf(tables: PdfTable[], docTitle: string): Uint8Array {
  const landscape = tables.some((t) => (t.rows[0]?.length ?? t.header?.length ?? 0) > 7);
  const W = (landscape ? 297 : 210) * PT, H = (landscape ? 210 : 297) * PT, usable = W - 2 * MARGIN, pad = 3;
  const pages: string[][] = [];
  let page: string[] = [], y = 0;
  const newPage = (): void => { page = []; pages.push(page); y = H - MARGIN; };
  const put = (s: string, x: number, yy: number, size: number, bold = false): void => { page.push(`BT /F${bold ? 2 : 1} ${n(size)} Tf 1 0 0 1 ${n(x)} ${n(yy)} Tm (${pdfText(s).bytes}) Tj ET`); };

  for (const t of tables) {
    newPage();
    put(t.title, MARGIN, y - 14, 14, true); y -= 24;
    for (const line of t.before) for (const l of wrap(line.filter(Boolean).join(': '), usable, 9)) { put(l, MARGIN, y - 9, 9); y -= 13; }
    y -= 4;
    const cols = Math.max(1, t.header?.length ?? 0, ...t.rows.map((r) => r.length));
    // ancho natural de cada columna; si no caben, se achica la letra y las más anchas parten su texto en renglones
    let size = 9, widths: number[] = [];
    for (; ; size -= 0.5) {
      const nat = Array.from({ length: cols }, (_, c) => Math.max(14, width(t.header?.[c] ?? '', size) * 1.14, ...t.rows.map((r) => width(r[c] ?? '', size))) + 2 * pad);
      const sum = nat.reduce((a, b) => a + b, 0);
      if (sum <= usable) { widths = nat.map((w) => w * Math.min(1.25, usable / sum)); break; }
      const fair = nat.map((_, c) => Math.min(nat[c], Math.max(width('0000.0', size), ...(t.header?.[c] ?? '').split(/\s+/).map((w) => width(w, size) * 1.14), ...t.rows.map((r) => Math.min(usable * 0.12, width(r[c] ?? '', size)))) + 2 * pad));
      const free = usable - fair.reduce((a, b) => a + b, 0);
      if (free >= 0 || size <= 5) {
        const want = nat.map((w, c) => w - fair[c]), total = want.reduce((a, b) => a + b, 0) || 1, k = free >= 0 ? 1 : usable / (usable - free);
        widths = fair.map((w, c) => (w + (Math.max(0, free) * want[c]) / total) * k);
        break;
      }
    }
    const lh = size * 1.25;
    const row = (cells: string[], bold: boolean): void => {
      const lines = Array.from({ length: cols }, (_, c) => wrap(cells[c] ?? '', widths[c] - 2 * pad, bold ? size * 1.08 : size));
      const h = Math.max(...lines.map((l) => l.length)) * lh + 4;
      if (y - h < MARGIN + 12) { newPage(); if (!bold && t.header) row(t.header, true); }
      if (bold) page.push(`0.9 g ${n(MARGIN)} ${n(y - h)} ${n(widths.reduce((a, b) => a + b, 0))} ${n(h)} re f 0 g`);
      let x = MARGIN;
      for (let c = 0; c < cols; c++) {
        page.push(`${n(x)} ${n(y - h)} ${n(widths[c])} ${n(h)} re S`);
        lines[c].forEach((l, i) => put(l, t.right[c] && !bold ? x + widths[c] - pad - width(l, size) : x + pad, y - 2 - size * 0.8 - i * lh, size, bold));
        x += widths[c];
      }
      y -= h;
    };
    if (t.header) row(t.header, true);
    for (const r of t.rows) row(r, false);
  }
  if (!pages.length) newPage();
  const objs: string[] = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${pages.map((_, i) => `${6 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>', `<< /Title (${pdfText(docTitle).bytes}) /Producer (MuebleCAD) >>`];
  pages.forEach((p, i) => {
    const foot = `Página ${i + 1} de ${pages.length}`;
    const body = ['0.5 G 0.4 w', ...p, `BT /F1 8 Tf 1 0 0 1 ${n(W - MARGIN - width(foot, 8))} ${n(MARGIN - 4)} Tm (${pdfText(foot).bytes}) Tj ET`].join('\n');
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(W)} ${n(H)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${7 + i * 2} 0 R >>`, `<< /Length ${body.length} >>\nstream\n${body}\nendstream`);
  });
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const at: number[] = [];
  objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(out, (ch) => ch.charCodeAt(0) & 0xff);
}
