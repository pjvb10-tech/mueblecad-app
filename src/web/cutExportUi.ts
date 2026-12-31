import { exportCuts, fromBase64, toBase64, type ExportResult } from '../core/cutExport';
import { applyImport, guessImport, IMPORT_FIELDS, planImport, readCutFile, type ImportField, type ImportOptions, type ImportTable } from '../core/cutImport';
import { cutRows } from '../core/cutRows';
import { baseTemplate, buildTables, cellText, copyTemplate, CUT_FIELDS, exportInfo, FACTORY_TEMPLATES, FORMAT_LABEL, guessField, isFactory, MAX_STORE_FILE, normalizeTemplate, safeFileName, TOKENS, type CutColumn, type CutField, type CutFormat, type CutTemplate, type CutUnit, type CutVars } from '../core/cutTemplates';
import { groupOf } from '../core/furniture';
import type { Project } from '../core/types';
import { colName, readXlsx, type CellValue, type WorkbookInfo } from '../core/xlsx';
import { download } from './exporters';

/** Diálogo «Exportar para tienda/taller»: elegir y editar plantillas, ver las primeras filas y descargar; también importa listas de corte. */
export interface CutExportCtx {
  project(): Project;
  commit(change: () => void): Promise<void> | void;
  toast(text: string, ms?: number): void;
  askName(title: string, initial: string): Promise<string | null>;
}

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const options = (list: [string, string][], cur: string): string => list.map(([v, t]) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(t)}</option>`).join('');
const fileButton = (id: string, label: string, accept: string): string => `<label class="filebtn">${label}<input type="file" id="${id}" accept="${accept}" hidden /></label>`;
const VARS_KEY = 'mueblecad.cortes.datos', LAST_KEY = 'mueblecad.cortes.plantilla';
const FIELD_OPTIONS = Object.entries(CUT_FIELDS) as [CutField, string][];
const DELIMS: [string, string][] = [[';', 'Punto y coma ;'], [',', 'Coma ,'], ['\t', 'Tabulación'], ['|', 'Barra |'], ['fijo', 'Columnas alineadas (TXT)']];

const STYLE = `
#cutExpDlg,#cutImpDlg{width:1080px;max-height:94vh;overflow:auto} .ce [hidden]{display:none!important} .ce .form{grid-template-columns:repeat(4,1fr)} .ce details{border:1px solid var(--line);border-radius:8px;margin:8px 0;padding:6px 12px;background:#fff}
.ce summary{cursor:pointer;font-weight:600;font-size:13px} .ce details>*:not(summary){margin-top:8px} .ce .list{display:flex;flex-wrap:wrap;gap:4px 14px;max-height:120px;overflow:auto;font-size:13px} .ce .list label{display:flex;gap:5px;align-items:center;color:var(--text)} .ce .list input{width:auto}
.ce textarea{width:100%;min-height:58px;font:12px ui-monospace,Consolas,monospace;border:1px solid var(--line);border-radius:6px;padding:6px} .ce .cols td{padding:3px 5px} .ce .cols input,.ce .cols select{width:100%} .ce .cols .col{width:58px} .ce .cols button{padding:2px 8px}
.ce .prev{overflow:auto;max-height:270px;border:1px solid var(--line);border-radius:8px} .ce .prev table{border:0;font-size:12px} .ce .prev td,.ce .prev th{white-space:nowrap;padding:4px 8px} .ce .prev .num{text-align:right} .ce .top{display:flex;gap:8px;align-items:end;flex-wrap:wrap} .ce .top label:first-child{flex:1;min-width:260px} .ce .warn{font-size:13px} .ce .err{color:var(--danger)}
@media (max-width:760px){.ce .form{grid-template-columns:1fr 1fr}}`;

export function setupCutExport(ctx: CutExportCtx): { open(): Promise<void> } {
  const style = document.createElement('style');
  style.textContent = STYLE;
  document.head.append(style);
  const dlg = document.createElement('dialog');
  dlg.id = 'cutExpDlg'; dlg.className = 'wide ce';
  document.body.append(dlg);
  const $ = <T extends HTMLElement = HTMLElement>(q: string): T => dlg.querySelector(q) as T;

  let mine: CutTemplate[] = [];
  let t: CutTemplate = copyOf(FACTORY_TEMPLATES[0]);
  let dirty = false;
  let book: WorkbookInfo | null = null; // Excel de la tienda de la plantilla actual, para elegir hoja y columnas
  const skipGroups = new Set<string>(), skipMaterials = new Set<string>();
  let vars: CutVars = {};
  try { vars = JSON.parse(localStorage.getItem(VARS_KEY) ?? '{}') as CutVars; } catch { /* sin almacenamiento */ }

  function copyOf(x: CutTemplate): CutTemplate { return JSON.parse(JSON.stringify(x)) as CutTemplate; }
  const err = (e: unknown): void => { const m = $('#ceMsg'); m.textContent = (e as Error).message; m.className = 'err'; };
  const info = (s: string): void => { const m = $('#ceMsg'); m.textContent = s; m.className = 'muted'; };

  async function api(id: string, method: 'PUT' | 'DELETE', body?: unknown): Promise<void> {
    const r = await fetch(`/api/cut-templates/${id}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? 'No se pudo guardar la plantilla.');
  }
  async function loadMine(): Promise<void> {
    const r = await fetch('/api/cut-templates');
    const items = r.ok ? ((await r.json()) as { items: unknown[] }).items : [];
    mine = items.flatMap((x) => { try { return [normalizeTemplate(x)]; } catch { return []; } }).sort((a, b) => a.name.localeCompare(b.name, 'es'));
  }
  function select(id: string): void {
    const found = [...FACTORY_TEMPLATES, ...mine].find((x) => x.id === id) ?? FACTORY_TEMPLATES[0];
    use(copyOf(found), false);
    try { localStorage.setItem(LAST_KEY, found.id); } catch { /* sin almacenamiento */ }
  }
  function use(next: CutTemplate, changed: boolean): void {
    t = next; dirty = changed; book = null;
    if (t.store) { try { book = readXlsx(fromBase64(t.store.data), 200); } catch (e) { ctx.toast((e as Error).message, 6000); } }
    render();
  }
  /** Guarda la plantilla actual; una de fábrica se guarda como copia con otro nombre. */
  async function save(asNew: boolean): Promise<void> {
    let next = t;
    if (asNew || isFactory(t.id)) {
      const name = await ctx.askName('Nombre de la plantilla', isFactory(t.id) ? `${t.name} (mía)` : `${t.name} copia`);
      if (!name) return;
      next = copyTemplate(t, name);
    }
    const clean = normalizeTemplate(next);
    await api(clean.id, 'PUT', clean);
    await loadMine();
    select(clean.id);
    info(`Plantilla «${clean.name}» guardada.`);
  }

  // ---------------------------------------------------------------- formulario

  /** Campo enlazado a una ruta de la plantilla ("edges.mode"). */
  const at = (path: string): unknown => path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], t);
  const put = (path: string, v: unknown): void => { const k = path.split('.'), last = k.pop()!; (k.reduce<unknown>((o, x) => (o as Record<string, unknown>)[x], t) as Record<string, unknown>)[last] = v; };
  const sel = (path: string, label: string, list: [string, string][], attrs = ''): string => `<label ${attrs}>${label}<select data-b="${path}">${options(list, String(at(path)))}</select></label>`;
  const txt = (path: string, label: string, attrs = '', num = false): string => `<label ${attrs}>${label}<input data-b="${path}" ${num ? 'type="number" data-n step="1" min="0"' : ''} value="${esc(String(at(path) ?? ''))}" /></label>`;
  const chk = (path: string, label: string, attrs = ''): string => `<label class="check" ${attrs}><input type="checkbox" data-b="${path}" ${at(path) ? 'checked' : ''} /> ${label}</label>`;
  const lines = {
    before: { get: () => t.before.map((l) => l.join(' | ')).join('\n'), set: (s: string) => { t.before = s.split('\n').filter((l) => l.trim()).map((l) => l.split('|').map((x) => x.trim())); } },
    codes: { get: () => t.edges.codes.map((c) => `${c.thickness ?? '*'} = ${c.code}`).join('\n'), set: (s: string) => { t.edges.codes = pairs(s).flatMap(([k, code]) => (k === '*' ? [{ code }] : Number.isFinite(Number(k.replace(',', '.'))) ? [{ thickness: Number(k.replace(',', '.')), code }] : [])); } },
    combos: { get: () => t.edges.combos.map((c) => `${c.l}-${c.a} = ${c.code}`).join('\n'), set: (s: string) => { t.edges.combos = pairs(s).flatMap(([k, code]) => { const m = /^([0-2])\s*-\s*([0-2])$/.exec(k); return m ? [{ l: Number(m[1]), a: Number(m[2]), code }] : []; }); } },
    cells: { get: () => (t.store?.cells ?? []).map((c) => `${c.ref} = ${c.value}`).join('\n'), set: (s: string) => { if (t.store) t.store.cells = pairs(s).filter(([k]) => /^[A-Za-z]{1,3}\d{1,7}$/.test(k)).map(([k, value]) => ({ ref: k.toUpperCase(), value })); } },
  };
  function pairs(s: string): [string, string][] { return s.split('\n').flatMap((l) => { const i = l.indexOf('='); return i > 0 ? [[l.slice(0, i).trim(), l.slice(i + 1).trim()] as [string, string]] : []; }); }
  const area = (key: keyof typeof lines, label: string, attrs = ''): string => `<label class="wide" ${attrs}>${label}<textarea data-lines="${key}" spellcheck="false">${esc(lines[key].get())}</textarea></label>`;

  function render(): void {
    const p = ctx.project(), rows = cutRows(p, { merge: false }), open = new Set(Array.from(dlg.querySelectorAll<HTMLDetailsElement>('details[open]')).map((d) => d.dataset.sec));
    const groups = [...new Set(rows.map((r) => r.group))], mats = [...new Map(rows.map((r) => [r.material, r.materialName]))];
    const det = (sec: string, title: string, body: string, attrs = ''): string => `<details data-sec="${sec}" ${open.has(sec) || (sec === 'store' && !!t.store) ? 'open' : ''} ${attrs}><summary>${title}</summary>${body}</details>`;
    const store = !!t.store, own = !isFactory(t.id) && mine.some((x) => x.id === t.id);
    const formats = (Object.entries(FORMAT_LABEL) as [CutFormat, string][]).filter(([k]) => k !== 'tienda' || store);
    dlg.innerHTML = `<h3>Exportar cortes para tienda o taller</h3>
      <div class="top"><label>Plantilla<select id="ceTpl"><optgroup label="De fábrica">${options(FACTORY_TEMPLATES.map((x) => [x.id, x.name]), t.id)}</optgroup><optgroup label="Mis plantillas">${options(mine.map((x) => [x.id, x.name]), t.id)}</optgroup>${!own && !isFactory(t.id) ? `<option selected value="">${esc(t.name)} (sin guardar)</option>` : ''}</select></label>
        <button type="button" id="ceSave">Guardar</button><button type="button" id="ceDup">Duplicar</button><button type="button" id="ceRen" ${own ? '' : 'disabled'}>Renombrar</button><button type="button" id="ceDel" class="danger" ${own ? '' : 'disabled'}>Borrar</button></div>
      <div class="tools">${fileButton('ceStore', 'Usar el Excel de la tienda…', '.xlsx,.xlsm')}${fileButton('ceIn', 'Importar plantilla…', '.json')}<button type="button" id="ceOut">Guardar plantilla en un archivo</button>${fileButton('ceList', 'Traer una lista de cortes (CSV/Excel)…', '.csv,.txt,.tsv,.xlsx,.xlsm')}</div>
      <p class="muted" style="margin:4px 0">${esc(t.description ?? '')}</p>
      <div class="form">${sel('format', 'Formato', formats)}${sel('measure', 'Medidas «Largo» y «Ancho»', [['terminada', 'Terminadas (canto incluido)'], ['corte', 'De corte (las de la sierra)']])}${sel('rows', 'Filas', [['iguales', 'Juntar piezas iguales'], ['pieza', 'Una fila por pieza']])}${sel('split', 'Materiales', [['uno', 'Todos juntos'], ['material', 'Un archivo por material'], ['hoja', 'Una hoja por material']])}
        <label>Cliente<input data-var="cliente" value="${esc(vars.cliente ?? '')}" /></label><label>Obra<input data-var="obra" value="${esc(vars.obra ?? '')}" /></label><label>Fecha<input data-var="fecha" value="${esc(vars.fecha ?? '')}" placeholder="vacía" /></label></div>
      ${det('filter', 'Qué muebles y materiales', `<div class="list">${groups.map((g) => `<label><input type="checkbox" data-g="${esc(g)}" ${skipGroups.has(g) ? '' : 'checked'} /> ${esc(g)}</label>`).join('')}</div><div class="list">${mats.map(([id, n]) => `<label><input type="checkbox" data-m="${esc(id)}" ${skipMaterials.has(id) ? '' : 'checked'} /> ${esc(n)}</label>`).join('')}</div>`)}
      ${store ? det('store', `Excel de la tienda: ${esc(t.store!.fileName)}`, `<div class="form">${sel('store.sheet', 'Hoja', (book?.sheets ?? []).map((s) => [s.name, s.hidden ? `${s.name} (oculta)` : s.name]))}${txt('store.startRow', 'Primera fila de piezas', '', true)}${txt('store.lastRow', 'Última fila utilizable (vacío = sin límite)', '', true)}${chk('store.clearRest', 'Limpiar lo que sobre debajo')}
        ${area('cells', 'Celdas sueltas, una por línea. Ej.: <code>B3 = {cliente}</code>')}</div><div class="prev" id="ceSheet"></div>`) : ''}
      ${det('cols', 'Columnas', `<table class="cols"><tr>${store ? '<th>Col.</th>' : ''}<th>Dato</th><th>Título</th><th>Valor fijo</th><th></th></tr>${t.columns.map((c, i) => `<tr data-i="${i}">${store ? `<td class="col"><input data-c="col" maxlength="3" value="${esc(c.col ?? '')}" /></td>` : ''}<td><select data-c="field">${options(FIELD_OPTIONS, c.field)}</select></td><td><input data-c="title" value="${esc(c.title)}" /></td><td><input data-c="value" value="${esc(c.value ?? '')}" ${c.field === 'fijo' ? '' : 'disabled'} /></td>
        <td style="white-space:nowrap"><button type="button" data-mv="-1" title="Subir" aria-label="Subir">↑</button> <button type="button" data-mv="1" title="Bajar" aria-label="Bajar">↓</button> <button type="button" data-rm title="Quitar" aria-label="Quitar">✕</button></td></tr>`).join('')}</table><button type="button" id="ceAdd">+ Agregar columna</button>`)}
      ${det('num', 'Números y archivo', `<div class="form">${sel('unit', 'Unidad de largo y ancho', [['mm', 'mm'], ['cm', 'cm'], ['m', 'm']])}${sel('thicknessUnit', 'Unidad del espesor', [['mm', 'mm'], ['cm', 'cm'], ['m', 'm']])}${txt('decimals', 'Decimales', 'max="4"', true)}${sel('decimalSep', 'Separador decimal', [[',', 'Coma (600,5)'], ['.', 'Punto (600.5)']])}
        ${chk('trimZeros', 'Quitar ceros finales')}${chk('header', 'Con fila de títulos')}${chk('lengthAlongGrain', 'El largo siempre sigue la veta')}${sel('sort', 'Orden', [['material', 'Por material y tamaño'], ['mueble', 'Por mueble'], ['tamano', 'Por tamaño'], ['original', 'Como en el proyecto']])}
        ${sel('delimiter', 'Separador de columnas', DELIMS.some(([d]) => d === t.delimiter) ? DELIMS : [...DELIMS, [t.delimiter, t.delimiter]], 'data-fmt="csv,txt"')}${sel('encoding', 'Codificación', [['utf8-bom', 'UTF-8 con BOM (Excel)'], ['utf8', 'UTF-8 sin BOM'], ['windows-1252', 'Windows-1252 (programas antiguos)']], 'data-fmt="csv,txt,tsv,ptx"')}${sel('quotes', 'Comillas', [['auto', 'Solo si hacen falta'], ['siempre', 'Siempre'], ['nunca', 'Nunca (se quitan los separadores)']], 'data-fmt="csv,txt,tsv"')}${sel('eol', 'Fin de línea', [['crlf', 'Windows (CRLF)'], ['lf', 'Unix (LF)']], 'data-fmt="csv,txt,tsv"')}
        ${chk('formulaGuard', 'Proteger textos que parezcan fórmulas', 'data-fmt="csv,txt,tsv"')}${txt('fileName', 'Nombre del archivo', 'class="wide"')}
        ${area('before', `Filas antes de la tabla, una por línea y con las celdas separadas por <code>|</code>. Marcas: ${TOKENS.map((k) => `{${k}}`).join(' ')}`)}</div>`)}
      ${det('edges', 'Cantos y veta', `<div class="form">${sel('edges.mode', 'Cómo se indica cada canto', [['cantidad', 'Cantidad (0, 1, 2)'], ['espesor', 'Espesor en mm'], ['si-no', 'Sí / No'], ['x', 'Una X por lado'], ['codigo', 'Código propio']])}${txt('edges.yes', 'Texto para «sí»')}${txt('edges.no', 'Texto para «sin canto»')}${sel('edges.combined', 'Columna «Cantos (combinado)»', [['texto', '2L 1A'], ['lados', 'L1+L2+A1'], ['cifras', '1110'], ['propio', 'Tabla propia']])}
        ${area('codes', 'Códigos por espesor, uno por línea: <code>0.4 = TC04</code>. <code>*</code> = cualquier otro; admite {lado} y {espesor}', 'data-mode')}${area('combos', 'Tabla propia «largos-anchos»: <code>2-2 = 4C</code>', 'data-comb')}
        ${txt('grain.largo', 'Veta a lo largo')}${txt('grain.ancho', 'Veta a lo ancho')}${txt('grain.libre', 'Sin veta')}</div>`)}
      <h4>Vista previa</h4><div id="cePrev"></div>
      <p id="ceMsg" class="muted" role="status"></p>
      <div class="actions"><button type="button" id="ceClose">Cerrar</button><button type="button" id="ceFolder" title="Guarda en la carpeta export/ de los datos de MuebleCAD">Guardar en export/</button><button type="button" class="primary" id="ceDl">Descargar</button></div>`;
    preview();
  }

  const filter = (): { groups?: string[]; materials?: string[] } => {
    const rows = cutRows(ctx.project(), { merge: false });
    const g = [...new Set(rows.map((r) => r.group))], m = [...new Set(rows.map((r) => r.material))];
    // sin nada marcado no sale nada (y no «todo», que es lo que significa una lista vacía)
    return { ...(g.some((x) => skipGroups.has(x)) ? { groups: g.filter((x) => !skipGroups.has(x)).concat('\u0000') } : {}), ...(m.some((x) => skipMaterials.has(x)) ? { materials: m.filter((x) => !skipMaterials.has(x)).concat('\u0000') } : {}) };
  };

  function preview(): void {
    for (const el of Array.from(dlg.querySelectorAll<HTMLElement>('[data-fmt]'))) el.hidden = !el.dataset.fmt!.split(',').includes(t.format);
    $('[data-mode]').hidden = t.edges.mode !== 'codigo';
    $('[data-comb]').hidden = t.edges.combined !== 'propio';
    $<HTMLButtonElement>('#ceSave').textContent = isFactory(t.id) ? 'Guardar como…' : dirty ? 'Guardar *' : 'Guardar';
    try {
      const r = buildTables(cutRows(ctx.project(), { merge: false }), t, exportInfo(ctx.project()), vars, filter());
      const warnings = r.tables.length ? r.warnings : ['No hay piezas que exportar.'];
      $('#cePrev').innerHTML = `${warnings.map((w) => `<div class="warn">⚠ ${esc(w)}</div>`).join('')}${r.tables.slice(0, 4).map((x) => `<p style="margin:6px 0 3px;font-size:13px"><b>${esc(t.split === 'hoja' ? x.title : x.fileName)}</b> · ${x.rows.length} filas · ${x.source.reduce((s, k) => s + k.qty, 0)} piezas</p>
        <div class="prev"><table>${t.format === 'tienda' ? '' : x.before.map((l) => `<tr>${l.map((c) => `<td class="muted">${esc(c)}</td>`).join('')}</tr>`).join('')}<tr>${t.columns.map((c) => `<th>${t.format === 'tienda' ? `${esc(c.col || '—')} · ` : ''}${esc(c.title || CUT_FIELDS[c.field])}</th>`).join('')}</tr>${x.rows.slice(0, 8).map((row) => `<tr>${row.map((c) => `<td${'n' in c ? ' class="num"' : ''}>${esc(cellText(c, t.decimalSep))}</td>`).join('')}</tr>`).join('')}</table></div>${x.rows.length > 8 ? `<p class="muted" style="margin:2px 0">… y ${x.rows.length - 8} filas más</p>` : ''}`).join('')}${r.tables.length > 4 ? `<p class="muted">… y ${r.tables.length - 4} tablas más</p>` : ''}`;
    } catch (e) { $('#cePrev').innerHTML = `<div class="warn">${esc((e as Error).message)}</div>`; }
    if (t.store && dlg.querySelector('#ceSheet')) $('#ceSheet').innerHTML = sheetHtml(book?.sheets.find((s) => s.name === t.store!.sheet)?.rows ?? [], t.store.startRow);
  }
  /** Primeras filas del Excel de la tienda, con letras y números para saber dónde escribir. */
  function sheetHtml(rows: CellValue[][], mark: number): string {
    const from = Math.max(0, Math.min(mark - 8, rows.length - 10)), part = rows.slice(from, from + 12), w = Math.min(26, Math.max(1, ...part.map((r) => r.length)));
    return `<table><tr><th></th>${Array.from({ length: w }, (_, c) => `<th>${colName(c)}</th>`).join('')}</tr>${part.map((r, i) => `<tr${from + i + 1 === mark ? ' style="background:var(--accent-soft)"' : ''}><th>${from + i + 1}</th>${Array.from({ length: w }, (_, c) => `<td>${esc(String(r[c] ?? ''))}</td>`).join('')}</tr>`).join('')}</table>`;
  }

  async function useStoreFile(file: File): Promise<void> {
    if (file.size > MAX_STORE_FILE) throw new Error('El Excel de la tienda supera los 8 MB.');
    const bytes = new Uint8Array(await file.arrayBuffer()), wb = readXlsx(bytes, 200);
    // hoja y fila de títulos con más columnas reconocidas
    let best = { sheet: wb.sheets.find((s) => !s.hidden)?.name ?? wb.sheets[0].name, row: 0, cols: [] as CutColumn[] };
    for (const s of wb.sheets.filter((x) => !x.hidden)) s.rows.slice(0, 60).forEach((r, i) => {
      const seen = new Set<CutField>();
      const cols = r.flatMap((v, c): CutColumn[] => { const f = typeof v === 'string' ? guessField(v) : null; if (!f || seen.has(f)) return []; seen.add(f); return [{ field: f, title: String(v).slice(0, 80), col: colName(c) }]; });
      if (cols.length > best.cols.length) best = { sheet: s.name, row: i + 1, cols };
    });
    const name = file.name.replace(/\.[^.]+$/, '');
    const next = baseTemplate({ id: `p-${Date.now().toString(36)}`, name, format: 'tienda', columns: best.cols.length ? best.cols : [{ field: 'cantidad', title: '', col: 'A' }, { field: 'largo', title: '', col: 'B' }, { field: 'ancho', title: '', col: 'C' }], fileName: `{proyecto}-${safeFileName(name)}`, store: { fileName: file.name, data: toBase64(bytes), sheet: best.sheet, startRow: best.row + 1, clearRest: false, cells: [] } });
    use(next, true);
    $<HTMLDetailsElement>('[data-sec="cols"]').open = true;
    info(best.cols.length ? `Reconocí ${best.cols.length} columnas en la hoja «${best.sheet}», fila ${best.row}. Revísalas antes de exportar.` : 'No reconocí los títulos: indica la hoja, la fila y la columna de cada dato.');
  }

  function produce(): ExportResult { return exportCuts(cutRows(ctx.project(), { merge: false }), normalizeTemplate(t), exportInfo(ctx.project()), vars, filter()); }
  const summary = (r: ExportResult): string => (r.warnings.length ? ` Avisos: ${r.warnings.join(' ')}` : '');

  // ---------------------------------------------------------------- eventos

  function apply(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): void {
    const d = el.dataset, checked = el instanceof HTMLInputElement && el.type === 'checkbox' ? el.checked : null;
    if (d.var) { vars[d.var as keyof CutVars] = el.value; try { localStorage.setItem(VARS_KEY, JSON.stringify(vars)); } catch { /* sin almacenamiento */ } return preview(); }
    if (d.g !== undefined) { checked ? skipGroups.delete(d.g) : skipGroups.add(d.g); return preview(); }
    if (d.m !== undefined) { checked ? skipMaterials.delete(d.m) : skipMaterials.add(d.m); return preview(); }
    if (d.lines) lines[d.lines as keyof typeof lines].set(el.value);
    else if (d.b) put(d.b, checked ?? (d.n === undefined ? el.value : el.value === '' ? undefined : Number(el.value)));
    else if (d.c) {
      const c = t.columns[Number(el.closest('tr')!.dataset.i)];
      if (d.c === 'field') { if (!c.title || c.title === CUT_FIELDS[c.field]) c.title = CUT_FIELDS[el.value as CutField]; c.field = el.value as CutField; dirty = true; return render(); }
      if (d.c === 'col') c.col = el.value.trim().toUpperCase(); else if (d.c === 'title') c.title = el.value; else c.value = el.value;
    } else return;
    if (t.decimals === undefined) t.decimals = 0;
    if (t.store && !t.store.startRow) t.store.startRow = 1;
    dirty = true;
    preview();
  }
  dlg.addEventListener('change', async (e) => {
    const el = e.target as HTMLInputElement;
    const file = el.type === 'file' ? el.files?.[0] : undefined;
    try {
      if (el.id === 'ceTpl') { const prev = t.id; if (dirty && !confirm('¿Descartar los cambios sin guardar de esta plantilla?')) { el.value = [...FACTORY_TEMPLATES, ...mine].some((x) => x.id === prev) ? prev : ''; return; } return select(el.value); }
      if (el.type === 'file') {
        if (!file) return;
        el.value = '';
        if (el.id === 'ceStore') await useStoreFile(file);
        else if (el.id === 'ceIn') {
          if (file.size > MAX_STORE_FILE * 1.5) throw new Error('El archivo es demasiado grande para ser una plantilla.');
          let raw: unknown;
          try { raw = JSON.parse(await file.text()); } catch { throw new Error('El archivo no es una plantilla de MuebleCAD (JSON).'); }
          const next = normalizeTemplate(raw), copy = copyTemplate(next, mine.some((x) => x.name === next.name) ? `${next.name} (importada)` : next.name); // id nuevo: nunca pisa una existente
          await api(copy.id, 'PUT', copy); await loadMine(); select(copy.id); info(`Plantilla «${copy.name}» importada.`);
        } else await openImport(file);
        return;
      }
      apply(el);
    } catch (x) { err(x); }
  });
  dlg.addEventListener('input', (e) => { const el = e.target as HTMLInputElement; if (el.tagName !== 'SELECT' && el.type !== 'checkbox' && el.type !== 'file') apply(el); });
  dlg.addEventListener('click', async (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b) return;
    try {
      const i = Number(b.closest('tr')?.dataset.i);
      if (b.dataset.mv) { const k = i + Number(b.dataset.mv); if (k >= 0 && k < t.columns.length) { [t.columns[i], t.columns[k]] = [t.columns[k], t.columns[i]]; dirty = true; render(); } }
      else if ('rm' in b.dataset) { if (t.columns.length > 1) { t.columns.splice(i, 1); dirty = true; render(); } }
      else if (b.id === 'ceAdd') { t.columns.push({ field: 'notas', title: CUT_FIELDS.notas }); dirty = true; render(); }
      else if (b.id === 'ceSave') await save(false);
      else if (b.id === 'ceDup') await save(true);
      else if (b.id === 'ceRen') { const name = await ctx.askName('Nuevo nombre', t.name); if (name) { t.name = name; await save(false); } }
      else if (b.id === 'ceDel') { if (confirm(`¿Borrar la plantilla «${t.name}»? No se puede deshacer.`)) { await api(t.id, 'DELETE'); await loadMine(); select(FACTORY_TEMPLATES[0].id); } }
      else if (b.id === 'ceOut') download(`${safeFileName(t.name)}.plantilla.json`, JSON.stringify(normalizeTemplate(t), null, 1), 'application/json');
      else if (b.id === 'ceClose') dlg.close();
      else if (b.id === 'ceDl') { const r = produce(); for (const f of r.files) { download(f.name, f.data as BlobPart, f.mime); if (r.files.length > 1) await new Promise((k) => setTimeout(k, 300)); } info(`Descargado: ${r.files.map((f) => f.name).join(', ')}.${summary(r)}`); }
      else if (b.id === 'ceFolder') {
        const r = produce(), saved: string[] = [];
        for (const f of r.files) { const q = await fetch(`/api/export-file?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f.data as BodyInit }), j = (await q.json()) as { file: string; error?: string }; if (!q.ok) throw new Error(j.error ?? 'No se pudo guardar.'); saved.push(j.file); }
        info(`Guardado en ${saved.join(', ')}.${summary(r)}`);
      }
    } catch (x) { err(x); }
  });

  // ---------------------------------------------------------------- traer una lista de cortes

  const imp = document.createElement('dialog');
  imp.id = 'cutImpDlg'; imp.className = 'wide ce';
  document.body.append(imp);
  async function openImport(file: File): Promise<void> {
    if (file.size > 25 * 1024 * 1024) throw new Error('El archivo supera los 25 MB.');
    const tables = readCutFile(new Uint8Array(await file.arrayBuffer()), file.name).filter((x) => x.rows.length);
    if (!tables.length) throw new Error('El archivo no tiene filas.');
    let cur: ImportTable = tables.reduce((a, b) => (Object.keys(guessImport(b.rows).map).length > Object.keys(guessImport(a.rows).map).length ? b : a));
    const mats = ctx.project().materials.filter((m) => !m.purchased);
    if (!mats.length) throw new Error('El proyecto no tiene materiales de plancha.');
    const o: ImportOptions = { ...guessImport(cur.rows), unit: 'mm' as CutUnit, material: mats[0].id, createMaterials: false, group: 'Importado' };
    const draw = (): void => {
      const width = Math.min(52, Math.max(1, ...cur.rows.slice(0, 50).map((r) => r.length))), heads = o.headerRow ? cur.rows[o.headerRow - 1] ?? [] : [];
      const colOpts: [string, string][] = [['', '—'], ...Array.from({ length: width }, (_, c): [string, string] => [String(c), `${colName(c)}${heads[c] ? `: ${String(heads[c]).slice(0, 40)}` : ''}`])];
      imp.innerHTML = `<h3>Traer lista de cortes: ${esc(file.name)}</h3><div class="form">
        <label>Hoja<select data-i="sheet">${options(tables.map((x, i) => [String(i), x.name]), String(tables.indexOf(cur)))}</select></label><label>Fila de títulos (0 = no hay)<input type="number" min="0" data-i="headerRow" value="${o.headerRow}" /></label>
        <label>Unidad de largo y ancho<select data-i="unit">${options([['mm', 'mm'], ['cm', 'cm'], ['m', 'm']], o.unit)}</select></label><label>Mueble para las filas sin mueble<input data-i="group" value="${esc(o.group)}" /></label>
        <label>Material si falta o no existe<select data-i="material">${options(mats.map((m) => [m.id, m.name]), o.material)}</select></label><label class="check"><input type="checkbox" data-i="createMaterials" ${o.createMaterials ? 'checked' : ''} /> Crear los materiales que falten</label></div>
        <h4>Qué columna es cada dato</h4><div class="form">${(Object.entries(IMPORT_FIELDS) as [ImportField, string][]).map(([k, l]) => `<label>${l}<select data-f="${k}">${options(colOpts, o.map[k] === undefined ? '' : String(o.map[k]))}</select></label>`).join('')}</div>
        <h4>Archivo</h4><div class="prev">${sheetHtml(cur.rows, o.headerRow + 1)}</div><div id="ciInfo"></div>
        <div class="actions"><button type="button" id="ciClose">Cancelar</button><button type="button" class="primary" id="ciOk">Crear piezas</button></div>`;
      const box = imp.querySelector('#ciInfo')!, ok = imp.querySelector<HTMLButtonElement>('#ciOk')!;
      try {
        const plan = planImport(ctx.project(), cur.rows, o);
        box.innerHTML = plan.warnings.map((w) => `<div class="warn">⚠ ${esc(w)}</div>`).join('') + (plan.materials.length ? `<p class="muted">Se crearán materiales nuevos (${esc(plan.materials.map((m) => m.name).join(", "))}) con el tamaño de plancha del material elegido; corrígelo después si es otro.</p>` : '');
        ok.textContent = `Crear ${plan.parts.length} piezas`; ok.disabled = !plan.parts.length;
      } catch (x) { box.innerHTML = `<div class="warn">${esc((x as Error).message)}</div>`; ok.disabled = true; }
    };
    imp.onchange = (e) => {
      const el = e.target as HTMLInputElement, k = el.dataset.i;
      if (el.dataset.f) { if (el.value === '') delete o.map[el.dataset.f as ImportField]; else o.map[el.dataset.f as ImportField] = Number(el.value); }
      else if (k === 'sheet') { cur = tables[Number(el.value)]; Object.assign(o, guessImport(cur.rows)); }
      else if (k === 'headerRow') o.headerRow = Math.max(0, Math.round(Number(el.value) || 0));
      else if (k === 'createMaterials') o.createMaterials = el.checked;
      else if (k === 'unit') o.unit = el.value as CutUnit;
      else if (k === 'group') o.group = el.value.trim();
      else if (k === 'material') o.material = el.value;
      draw();
    };
    imp.onclick = async (e) => {
      const id = (e.target as HTMLElement).id;
      if (id === 'ciClose') imp.close();
      if (id !== 'ciOk') return;
      const plan = planImport(ctx.project(), cur.rows, o);
      await ctx.commit(() => applyImport(ctx.project(), planImport(ctx.project(), cur.rows, o)));
      imp.close(); render();
      ctx.toast(`Se agregaron ${plan.parts.length} piezas. Ctrl+Z las quita.`, 5000);
    };
    draw();
    imp.showModal();
  }

  return {
    async open() {
      await loadMine();
      let last = '';
      try { last = localStorage.getItem(LAST_KEY) ?? ''; } catch { /* sin almacenamiento */ }
      if (dirty && t.format) render(); else select(last);
      dlg.showModal();
    },
  };
}
