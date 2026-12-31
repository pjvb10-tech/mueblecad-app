import { boardMaterial } from '../core/formats/apply';
import { convertBoxes, type BoxCandidate } from '../core/formats/boxes';
import { fmtMm } from '../core/units';
import { toWorld } from '../core/solids';
import type { Project, Vec3 } from '../core/types';
import { dialogClosed } from './dialogClose';
import { esc } from './drawingRender';
import { busy, type FormatSession } from './formatsClient';

/** Revisión de los tableros detectados en mallas: vista previa, material por espesor y confirmación. Nada cambia hasta aceptar. */

export interface BoardsCtx {
  project(): Project;
  commit(change: () => void): Promise<void>;
  toast(text: string, ms?: number): void;
}

const NEW = '__nuevo';
const EDGES: [number, number][] = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
const MAX_PREVIEW = 600;

/** Proyección isométrica de las aristas de cada tablero. */
function previewSvg(list: BoxCandidate[]): string {
  const c30 = Math.cos(Math.PI / 6), box = [Infinity, Infinity, -Infinity, -Infinity];
  const paths = list.slice(0, MAX_PREVIEW).map((c) => {
    const pts = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => {
      const [x, y, z] = toWorld({ position: c.position, size: c.size, rotX: c.rot[0], rotY: c.rot[1], rotZ: c.rot[2] }, [i & 1 ? c.size[0] : 0, i & 2 ? c.size[1] : 0, i & 4 ? c.size[2] : 0] as Vec3);
      const p: [number, number] = [(x - z) * c30, (x + z) / 2 - y];
      box[0] = Math.min(box[0], p[0]); box[1] = Math.min(box[1], p[1]); box[2] = Math.max(box[2], p[0]); box[3] = Math.max(box[3], p[1]);
      return p.map((v) => v.toFixed(1)).join(' ');
    });
    return `<path data-key="${esc(c.key)}" d="${EDGES.map(([a, b]) => `M${pts[a]}L${pts[b]}`).join('')}" />`;
  });
  const w = Math.max(1, box[2] - box[0]), h = Math.max(1, box[3] - box[1]), m = Math.max(w, h) * 0.04;
  return `<svg viewBox="${box[0] - m} ${box[1] - m} ${w + 2 * m} ${h + 2 * m}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Vista previa de los tableros" style="width:100%;height:190px;background:var(--bg);border-radius:8px"><g fill="none" stroke-width="1.2" vector-effect="non-scaling-stroke">${paths.join('')}</g></svg>`;
}

export async function reviewBoards(ctx: BoardsCtx, s: FormatSession, ids: string[], intro: string): Promise<void> {
  const want = new Set(ids), start = ctx.project();
  const wait = busy('Buscando tableros…', () => s.close());
  const scan = await s.scan(start.parts.filter((p) => want.has(p.id)), start.materials).finally(wait);
  const list = scan.candidates;
  if (!list.length) { ctx.toast('No se encontraron tableros (cajas rectas) en las mallas.', 6000); return; }
  const bodies = scan.rejected.reduce((n, r) => n + r.bodies, 0);
  const mats = start.materials.filter((m) => !m.purchased);
  const key = (t: number): string => String(Math.round(t * 10) / 10);
  const groups = [...new Set(list.map((c) => key(c.thickness)))].sort((a, b) => Number(b) - Number(a));
  const suggested = new Map(groups.map((g) => [g, list.find((c) => key(c.thickness) === g && c.material)?.material ?? NEW]));
  const auto = (c: BoxCandidate): boolean => c.kind === 'caja' && c.thickness <= 60;

  const dlg = document.createElement('dialog');
  dlg.dataset.live = '1';
  dlg.style.width = '860px';
  dlg.innerHTML = `<form method="dialog"><h3>Tableros encontrados</h3><p class="note">${esc(intro)}</p>
    ${previewSvg(list)}
    ${list.length > MAX_PREVIEW ? `<p class="note">La vista previa muestra los primeros ${MAX_PREVIEW} de ${list.length}.</p>` : ''}
    <h4>Material según el espesor medido</h4>
    <div class="form">${groups.map((g) => `<label>${esc(g.replace('.', ','))} mm (${list.filter((c) => key(c.thickness) === g).length})<select data-g="${g}"><option value="${NEW}">Crear «Tablero ${esc(g.replace('.', ','))} mm»</option>${mats.map((m) => `<option value="${esc(m.id)}" ${suggested.get(g) === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>`).join('')}</div>
    <div style="max-height:30vh;overflow:auto;margin-top:12px"><table style="width:100%;border-collapse:collapse"><thead><tr style="text-align:left"><th><input type="checkbox" data-all aria-label="Marcar todos" style="width:auto" /></th><th>Pieza</th><th>Medida (mm)</th><th>Revisar</th></tr></thead><tbody>${list.map((c) => { const d = [...c.size].sort((a, b) => b - a); return `<tr data-key="${esc(c.key)}"><td><input type="checkbox" style="width:auto" aria-label="Convertir ${esc(c.name)}" ${auto(c) ? 'checked' : ''} /></td><td>${esc(c.name)}</td><td style="white-space:nowrap">${d.map((v) => fmtMm(v)).join(' × ')}${c.rot.some(Boolean) ? ' · girada' : ''}</td><td class="note">${esc(c.note ?? '')}</td></tr>`; }).join('')}</tbody></table></div>
    ${bodies ? `<p class="note">${bodies} cuerpo(s) no son cajas rectas y se quedan como modelo 3D.</p>` : ''}
    <div class="note" data-count style="margin-top:8px" role="status"></div>
    <div class="actions" style="flex-direction:row-reverse;justify-content:flex-start"><button value="ok" class="primary" data-ok>Convertir</button><button value="cancel">Dejar todo como modelo 3D</button></div></form>`;
  document.body.append(dlg);
  const rows = Array.from(dlg.querySelectorAll<HTMLTableRowElement>('tbody tr')), checks = rows.map((r) => r.querySelector('input')!);
  const paths = new Map(Array.from(dlg.querySelectorAll<SVGPathElement>('path')).map((p) => [p.dataset.key!, p]));
  const all = dlg.querySelector<HTMLInputElement>('[data-all]')!;
  let hover = '';
  const paint = (): void => {
    rows.forEach((r, i) => { const p = paths.get(r.dataset.key!), on = checks[i].checked, h = hover === r.dataset.key; if (p) { p.setAttribute('stroke', h ? '#ea580c' : on ? '#2f6fed' : '#b6bdc8'); p.setAttribute('vector-effect', 'non-scaling-stroke'); p.style.strokeWidth = h ? '3px' : '1.2px'; } });
    const n = checks.filter((c) => c.checked).length;
    dlg.querySelector('[data-count]')!.textContent = `${n} de ${rows.length} marcados. Se puede deshacer con Ctrl+Z.`;
    const ok = dlg.querySelector<HTMLButtonElement>('[data-ok]')!;
    ok.disabled = !n; ok.textContent = n ? `Convertir ${n} en piezas` : 'Convertir';
    all.checked = n === rows.length; all.indeterminate = n > 0 && n < rows.length;
  };
  all.onchange = () => { checks.forEach((c) => { c.checked = all.checked; }); paint(); };
  checks.forEach((c) => { c.onchange = paint; });
  rows.forEach((r) => { r.onmouseenter = () => { hover = r.dataset.key!; paint(); }; r.onmouseleave = () => { hover = ''; paint(); }; });
  paint();
  dlg.showModal();
  await dialogClosed(dlg);
  const ok = dlg.returnValue === 'ok';
  const picks = list.filter((_, i) => checks[i].checked);
  const chosen = new Map(Array.from(dlg.querySelectorAll<HTMLSelectElement>('[data-g]')).map((x) => [x.dataset.g!, x.value]));
  dlg.remove();
  if (!ok || !picks.length) return;
  let done = 0;
  await ctx.commit(() => {
    const p = ctx.project();
    done = convertBoxes(p, picks.map((c) => { const m = chosen.get(key(c.thickness))!; return { key: c.key, material: m === NEW ? boardMaterial(p, c.thickness).id : m }; })).added.length;
  });
  ctx.toast(`${done} tablero(s) convertidos en piezas: ya están en «Cortes».`, 6000);
}
