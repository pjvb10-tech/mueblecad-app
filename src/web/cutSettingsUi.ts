import './cuts.css';
import type { CutSettings, CutSettingsPatch, EdgeBand, Part, Project, SheetSide, StockSheet } from '../core/types';
import { bandSides, clearCutSettings, cutSettingsFor, cutSize, cutText, EDGE_THICKNESSES, partBands, setCutSettings, setPartBand, setStock, SIDES, SIDE_NAMES, validateCutSettings, validateStock } from '../core/cutSettings';
import { applyProfile, createProfile, deleteProfile, duplicateProfile, findProfile, parseLibrary, PRESETS_NOTE, profileModified, renameProfile, updateProfile, type CutLibrary } from '../core/cutProfiles';
import { cutTotals, misfits, splitPart, type MisfitPiece } from '../core/cutReport';
import type { NestingResult, Sheet } from '../core/nesting';
import { isSolid } from '../core/solids';
import { fmtMm } from '../core/units';

interface Deps {
  root: HTMLElement;
  inspector: HTMLElement;
  project: () => Project;
  selectedPart: () => Part | undefined;
  commit: (change: () => void) => Promise<void>;
  render: () => void;
  toast: (text: string, ms?: number) => void;
  askName: (title: string, initial: string) => Promise<string | null>;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const opts = (list: [string | number, string][], value: string | number) => list.map(([v, t]) => `<option value="${esc(String(v))}" ${String(v) === String(value) ? 'selected' : ''}>${esc(t)}</option>`).join('');
const m2 = (n: number) => n.toLocaleString('es', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Ajustes de corte, planchas y pérdidas en la pestaña Cortes, y tapacanto/veta por pieza en el panel de propiedades. Los cálculos están en src/core/cut*.ts. */
export function setupCutSettings(d: Deps) {
  let lib: CutLibrary = parseLibrary(null);
  let libOk = false;
  let scope = ''; // '' = todo el proyecto; si no, id del material
  let stockMat = '';
  let chosen = ''; // perfil elegido en la lista
  let pending: MisfitPiece[] = [];
  const open = new Set<string>();

  // --- biblioteca de perfiles (compartida con el agente: se relee antes de cada cambio) ---
  async function loadLib(): Promise<void> {
    const res = await fetch('/api/cut-profiles');
    const raw = await res.json();
    libOk = res.ok;
    if (!res.ok) throw new Error(raw.error ?? 'No se pudieron leer los perfiles de corte.');
    lib = parseLibrary(raw);
  }
  async function editLib(fn: () => string | void): Promise<void> {
    try {
      await loadLib();
      const msg = fn();
      const res = await fetch('/api/cut-profiles', { method: 'PUT', body: JSON.stringify(lib) });
      if (!res.ok) throw new Error('No se pudieron guardar los perfiles de corte.');
      if (msg) d.toast(msg);
    } catch (e) { d.toast((e as Error).message, 6000); }
    d.render();
  }
  const refreshLib = () => loadLib().then(d.render).catch((e) => d.toast((e as Error).message, 6000));

  // --- bloques de la pestaña ---
  const cutMats = () => d.project().materials.filter((m) => !m.purchased);

  function summary(s: CutSettings): string {
    const t = SIDES.map((k) => s.trim[k]);
    const trim = t.every((v) => v === t[0]) ? (t[0] ? `refilado ${fmtMm(t[0])} mm por lado` : 'sin refilado') : `refilado ${SIDES.map((k) => `${SIDE_NAMES[k]} ${fmtMm(s.trim[k])}`).join(', ')}`;
    return [`sierra ${fmtMm(s.kerf)} mm`, trim, s.discountEdge ? 'descuenta tapacanto' : 'no descuenta tapacanto', s.oversize ? `sobremedida ${fmtMm(s.oversize)} mm` : ''].filter(Boolean).join(' · ');
  }

  function settingsBox(): string {
    const p = d.project();
    if (scope && !cutMats().some((m) => m.id === scope)) scope = '';
    const s = cutSettingsFor(p, scope || undefined);
    const own = scope ? p.cut?.materials?.[scope]?.settings : undefined;
    const over = (k: keyof CutSettings, side?: string) => (own && (side ? (own[k] as Record<string, unknown> | undefined)?.[side] : own[k]) !== undefined ? ' class="over" title="Propio de este material"' : '');
    const numIn = (k: string, v: number, extra = 'min="0"') => `<input type="number" step="any" ${extra} data-cs="${k}" value="${v}" />`;
    const chk = (k: string, v: boolean, text: string, o = '') => `<label class="chk"><input type="checkbox" data-cs="${k}" ${v ? 'checked' : ''} /><span${o}>${text}</span></label>`;
    if (!lib.profiles.some((x) => x.name === chosen)) chosen = lib.profiles.find((x) => x.name === p.cut?.profile)?.name ?? lib.profiles[0]?.name ?? '';
    const applied = p.cut?.profile ? `Perfil aplicado: <b>${esc(p.cut.profile)}</b>${profileModified(p, lib) ? ' (modificado)' : ''}` : 'Sin perfil aplicado';
    const has = chosen ? '' : 'disabled';
    const banded = p.parts.some((x) => x.edges && (x.edges.largo || x.edges.ancho));
    const withOwn = cutMats().filter((m) => p.cut?.materials?.[m.id]?.settings);
    return `<details class="cutbox noprint" data-box="ajustes" ${open.has('ajustes') ? 'open' : ''}><summary>Ajustes de corte <span>${esc(summary(cutSettingsFor(p)))}</span></summary><div class="in">
      <h4>Perfil (p. ej. uno por taller)</h4>
      <div class="bar"><select data-prof>${opts(lib.profiles.map((x) => [x.name, x.name]), chosen) || '<option value="">(sin perfiles)</option>'}</select>
        <button data-cact="apply" class="primary" ${has}>Aplicar${scope ? ' a este material' : ''}</button><button data-cact="new">Guardar como nuevo…</button><button data-cact="update" ${has}>Actualizar con lo actual</button>
        <button data-cact="dup" ${has}>Duplicar</button><button data-cact="ren" ${has}>Renombrar</button><button data-cact="del" class="danger" ${has}>Borrar</button></div>
      <div class="note">${applied}${chosen && lib.profiles.find((x) => x.name === chosen)?.note ? ` · ${esc(lib.profiles.find((x) => x.name === chosen)!.note!)}` : ''}</div>
      <h4>Se aplica a</h4>
      <div class="bar"><select data-scope>${opts([['', 'Todo el proyecto'], ...cutMats().map((m): [string, string] => [m.id, `Solo ${m.name}${withOwn.includes(m) ? ' •' : ''}`])], scope)}</select>
        <button data-cact="reset">${scope ? 'Usar los ajustes generales' : 'Volver a los valores por omisión'}</button>
        <span class="note">${scope ? 'Lo que cambies aquí reemplaza a los ajustes generales solo en este material (en azul, lo propio).' : withOwn.length ? `Con ajustes propios: ${withOwn.map((m) => esc(m.name)).join(', ')}.` : ''}</span></div>
      <h4>Sierra y refilado de la plancha</h4>
      <div class="cutgrid"><label><span${over('kerf')}>Grosor de la sierra (mm por corte)</span>${numIn('kerf', s.kerf)}</label></div>
      <div class="cuttrim" style="margin-top:8px">${SIDES.map((k) => `<div><label><span${over('trim', k)}>Refilado ${SIDE_NAMES[k]} (mm)</span></label>${numIn(`trim.${k}`, s.trim[k])}${chk(`trimKerf.${k}`, s.trimKerf[k], 'más un corte de sierra', over('trimKerf', k))}</div>`).join('')}</div>
      <h4>Medida de las piezas y tapacanto</h4>
      <div class="cutgrid">${chk('discountEdge', s.discountEdge, 'Descontar el tapacanto de la medida de corte', over('discountEdge'))}
        <label><span${over('edgeThickness')}>Espesor de tapacanto por omisión (mm)</span><input type="number" step="any" min="0" list="edgeThk" data-cs="edgeThickness" value="${s.edgeThickness}" /></label>
        <label><span${over('oversize')}>Sobremedida por pieza (mm; negativa = holgura)</span>${numIn('oversize', s.oversize, '')}</label></div>
      ${banded && !s.discountEdge ? '<div class="note">Hay piezas con tapacanto y el descuento está apagado: la medida de corte es igual a la terminada. Pregunta en el taller si descuentan ellos el canto o debes mandarlo descontado.</div>' : ''}
      <h4>Veta y giro</h4>
      <div class="cutgrid">${chk('respectGrain', s.respectGrain, 'Respetar la veta', over('respectGrain'))}${chk('allowRotate', s.allowRotate, 'Permitir girar piezas sin veta', over('allowRotate'))}</div>
      <h4>Optimización</h4>
      <div class="cutgrid">
        <label><span${over('objective')}>Con las mismas planchas, preferir</span><select data-cs="objective">${opts([['planchas', 'menos superficie comprada'], ['sobrante', 'el mayor sobrante útil'], ['cortes', 'menos cortes']], s.objective)}</select></label>
        <label><span${over('firstCut')}>Primer corte de la plancha</span><select data-cs="firstCut">${opts([['auto', 'automático'], ['largo', 'a lo largo'], ['ancho', 'a lo ancho']], s.firstCut)}</select></label>
        <label><span${over('maxStages')}>Etapas de corte (cambios de dirección)</span><select data-cs="maxStages">${opts([[0, 'sin límite'], ...[2, 3, 4, 5, 6].map((n): [number, string] => [n, `máximo ${n}`])], s.maxStages)}</select></label>
        <label><span${over('minOffcut')}>Sobrante útil desde (largo × ancho, mm)</span><span class="pair">${numIn('minOffcut.length', s.minOffcut.length)} × ${numIn('minOffcut.width', s.minOffcut.width)}</span></label></div>
    </div></details>`;
  }

  function stockBox(): string {
    const p = d.project();
    const mats = cutMats();
    if (!mats.length) return '';
    if (!mats.some((m) => m.id === stockMat)) stockMat = (mats.find((m) => p.parts.some((x) => x.material === m.id)) ?? mats[0]).id;
    const m = mats.find((x) => x.id === stockMat)!;
    const sheets = p.cut?.materials?.[m.id]?.sheets ?? [];
    const whole = sheets.filter((s) => !s.offcut).length;
    const listed = mats.filter((x) => p.cut?.materials?.[x.id]?.sheets?.length).length;
    const row = (s: StockSheet, i: number) => `<tr><td>${s.offcut ? '<span class="tag">retazo</span>' : 'plancha'}</td>
      <td><input data-st="${i}.name" value="${esc(s.name ?? '')}" /></td>
      <td><input class="sm" type="number" step="any" min="1" data-st="${i}.w" value="${s.w}" /></td><td><input class="sm" type="number" step="any" min="1" data-st="${i}.h" value="${s.h}" /></td>
      <td><input class="sm" type="number" step="1" min="0" data-st="${i}.qty" value="${s.qty ?? (s.offcut ? 1 : '')}" placeholder="sin límite" /></td>
      <td><input class="sm" type="number" step="any" min="0" data-st="${i}.price" value="${s.price ?? ''}" placeholder="${s.offcut ? 0 : m.price ?? 0}" /></td>
      <td><input type="checkbox" data-st="${i}.grainShort" ${s.grainShort ? 'checked' : ''} ${m.grain ? '' : 'disabled'} /></td>
      <td><button class="danger" data-stdel="${i}" title="Quitar">✕</button></td></tr>`;
    const presets = lib.presets.map((x, i) => `<tr><td><input data-pre="${i}.name" value="${esc(x.name)}" /></td><td><input class="sm" type="number" min="1" step="any" data-pre="${i}.w" value="${x.w}" /></td><td><input class="sm" type="number" min="1" step="any" data-pre="${i}.h" value="${x.h}" /></td><td><button class="danger" data-predel="${i}" title="Quitar">✕</button></td></tr>`).join('');
    return `<details class="cutbox noprint" data-box="planchas" ${open.has('planchas') ? 'open' : ''}><summary>Planchas y retazos disponibles <span>${listed ? `${listed} material${listed > 1 ? 'es' : ''} con lista propia` : 'se usa la medida de la ficha de cada material'}</span></summary><div class="in">
      <div class="bar"><select data-stockmat>${opts(mats.map((x) => [x.id, x.name + (p.cut?.materials?.[x.id]?.sheets?.length ? ' •' : '')]), stockMat)}</select>
        <select data-addpreset><option value="">+ Agregar plancha…</option>${opts([...lib.presets.map((x): [string, string] => [x.id, `${x.name} (referencia)`]), ['otra', 'Otra medida']], '')}</select>
        <button data-cact="offcut">+ Retazo</button></div>
      ${whole ? '' : `<div class="note">Se usa la medida de la ficha del material: ${fmtMm(m.sheetW)} × ${fmtMm(m.sheetH)} mm, sin límite de cantidad${m.grain ? `, con la veta a lo largo de los ${fmtMm(m.sheetW)} mm` : ''}. Al agregar una plancha aquí, la lista reemplaza a esa medida.</div>`}
      ${sheets.length ? `<table><tr><th>Tipo</th><th>Nombre</th><th>Largo</th><th>Ancho</th><th>Cantidad</th><th>Precio</th><th>Veta por el lado corto</th><th></th></tr>${sheets.map(row).join('')}</table>` : ''}
      <div class="note">Los retazos se usan antes que las planchas y no se refilan. ${PRESETS_NOTE}</div>
      <details data-box="presets" ${open.has('presets') ? 'open' : ''}><summary class="note">Editar las medidas de referencia</summary>
        <table><tr><th>Nombre</th><th>Largo</th><th>Ancho</th><th></th></tr>${presets}</table><div class="row"><button data-cact="preadd">+ Medida</button></div></details>
    </div></details>`;
  }

  function lossBox(result: NestingResult): string {
    if (!result.sheets.length) return '';
    const { rows, total } = cutTotals(result);
    const pct = (n: number, t: number) => `${m2(n)} <small>${t ? ((n / t) * 100).toFixed(1).replace('.', ',') : 0}%</small>`;
    const tr = (t: typeof total, cls = '') => `<tr class="${cls}"><td>${esc(t.name)}</td><td class="num">${t.sheets}${t.offcutSheets ? ` <small>+ ${t.offcutSheets} retazo${t.offcutSheets > 1 ? 's' : ''}</small>` : ''}</td><td class="num">${m2(t.board)}</td><td class="num">${pct(t.pieces, t.board)}</td><td class="num">${pct(t.saw, t.board)}</td><td class="num">${pct(t.trim, t.board)}</td><td class="num">${pct(t.useful, t.board)}</td><td class="num">${pct(t.waste, t.board)}</td><td class="num">${t.cuts}</td><td class="num">${t.cutMeters.toFixed(1).replace('.', ',')}</td></tr>`;
    return `<h2>Pérdidas del corte <span class="muted" style="font-weight:400;font-size:13px">· superficies en m²</span></h2>
      <table class="cutloss"><tr><th>Material</th><th class="num">Planchas</th><th class="num">Total</th><th class="num">Piezas</th><th class="num">Sierra</th><th class="num">Refilado</th><th class="num">Sobrante útil</th><th class="num">Desperdicio</th><th class="num">Cortes</th><th class="num">Metros de corte</th></tr>${rows.map((r) => tr(r)).join('')}${rows.length > 1 ? tr(total, 'tot') : ''}</table>`;
  }

  function misfitBox(result: NestingResult): string {
    pending = misfits(d.project(), result);
    return pending.map((m, i) => `<div class="warn"><b>${esc(m.name)}</b> (${fmtMm(m.length)} × ${fmtMm(m.width)} mm). ${esc(m.message)}
      ${m.options.length || m.reason === 'veta' ? `<div class="cutsplit noprint">${m.reason === 'veta' ? `<button data-free="${i}">Dejar con veta libre</button>` : ''}${m.options.map((o, j) => `<button data-split="${i}.${j}" title="${esc(o.label)}">Dividir ${o.along === 'ancho' ? 'a lo ancho ' : ''}en ${o.segments.map((x) => fmtMm(x)).join(' + ')}</button>`).join('')}</div>` : ''}</div>`).join('');
  }

  /** Al volver a dibujar la pestaña se pierde el foco: se recupera el campo donde estaba el usuario. */
  function keepFocus() {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement) || !d.root.contains(el)) return;
    const attr = ['data-cs', 'data-st', 'data-pre', 'data-prof', 'data-scope', 'data-stockmat'].find((a) => el.hasAttribute(a));
    if (!attr) return;
    const sel = `[${attr}="${CSS.escape(el.getAttribute(attr)!)}"]`;
    queueMicrotask(() => d.root.querySelector<HTMLElement>(sel)?.focus());
  }

  // --- acciones ---
  const guard = (fn: () => void | Promise<void>) => { Promise.resolve().then(fn).catch((e) => { d.toast((e as Error).message, 6000); d.render(); }); };

  function changeSetting(key: string, el: HTMLInputElement | HTMLSelectElement) {
    const [k, sub] = key.split('.');
    const value = el instanceof HTMLInputElement && el.type === 'checkbox' ? el.checked : k === 'objective' || k === 'firstCut' ? el.value : el.value.trim() === '' ? NaN : Number(el.value);
    const patch = (sub ? { [k]: { [sub]: value } } : { [k]: value }) as CutSettingsPatch;
    const err = validateCutSettings(patch);
    if (err) throw new Error(Number.isNaN(value) ? 'Escribe un número.' : err);
    const target = scope || undefined;
    return d.commit(() => setCutSettings(d.project(), patch, target));
  }

  function changeStock(fn: (sheets: StockSheet[]) => void) {
    const id = stockMat;
    const next = () => { const list = structuredClone(d.project().cut?.materials?.[id]?.sheets ?? []); fn(list); return list; };
    const err = validateStock(next());
    if (err) throw new Error(err);
    return d.commit(() => setStock(d.project(), id, next()));
  }
  const newId = () => `pl${Date.now().toString(36)}`;

  d.root.addEventListener('toggle', (e) => {
    const box = (e.target as HTMLElement).dataset?.box;
    if (!box) return;
    if ((e.target as HTMLDetailsElement).open) open.add(box); else open.delete(box);
  }, true);

  d.root.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    const v = t.dataset;
    if (v.cs) guard(() => changeSetting(v.cs!, t));
    else if ('prof' in v) { chosen = t.value; d.render(); }
    else if ('scope' in v) { scope = t.value; d.render(); }
    else if ('stockmat' in v) { stockMat = t.value; d.render(); }
    else if ('addpreset' in v && t.value) {
      const p = lib.presets.find((x) => x.id === t.value);
      const id = newId();
      guard(() => changeStock((l) => { l.push(p ? { id, name: p.name, w: p.w, h: p.h } : { id, w: 2440, h: 1830 }); }));
    } else if (v.st) {
      const [i, f] = v.st.split('.');
      guard(() => changeStock((l) => {
        const s = l[Number(i)] as unknown as Record<string, unknown>;
        if (!s) return;
        const raw = t.value.trim();
        if (f === 'grainShort') { if (t.checked) s[f] = true; else delete s[f]; }
        else if (raw === '' && f !== 'w' && f !== 'h') delete s[f];
        else s[f] = f === 'name' ? raw : Number(raw);
      }));
    } else if (v.pre) {
      const [i, f] = v.pre.split('.');
      const value = f === 'name' ? t.value.trim() : Number(t.value);
      if (!value || Number(value) < 0) { d.toast('Escribe un valor válido.'); d.render(); return; }
      void editLib(() => { const x = lib.presets[Number(i)]; if (x) (x as unknown as Record<string, unknown>)[f] = value; });
    }
  });

  d.root.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b) return;
    const v = b.dataset;
    if (v.stdel) guard(() => changeStock((l) => { l.splice(Number(v.stdel), 1); }));
    else if (v.predel) void editLib(() => { lib.presets.splice(Number(v.predel), 1); });
    else if (v.free) { const id = pending[Number(v.free)].partId; guard(() => d.commit(() => { const p = d.project().parts.find((x) => x.id === id); if (p) p.grain = 'libre'; })); }
    else if (v.split) {
      const [i, j] = v.split.split('.').map(Number);
      const m = pending[i], o = m.options[j];
      if (!confirm(`¿Dividir "${m.name}" en ${o.segments.length} piezas de ${o.segments.map((x) => fmtMm(x)).join(' + ')} mm? Las uniones quedan a tope, sin tapacanto. (Se puede deshacer con Ctrl+Z)`)) return;
      guard(() => {
        const p = d.project();
        splitPart({ ...p, parts: structuredClone(p.parts) }, m.partId, o.along, o.segments); // si no se puede, avisa antes de tocar el proyecto
        return d.commit(() => { splitPart(d.project(), m.partId, o.along, o.segments); });
      });
    } else if (v.cact) guard(() => action(v.cact!));
  });

  async function action(act: string) {
    const target = scope || undefined;
    const current = () => cutSettingsFor(d.project(), target);
    if (act === 'apply') { const p = structuredClone(findProfile(lib, chosen)); await d.commit(() => applyProfile(d.project(), p, target)); d.toast(`Perfil "${p.name}" aplicado`); }
    else if (act === 'reset') await d.commit(() => clearCutSettings(d.project(), target));
    else if (act === 'new') {
      const name = await d.askName('Nombre del perfil de corte', 'Taller ');
      if (name) await editLib(() => { chosen = createProfile(lib, name, current()).name; return `Perfil "${chosen}" guardado`; });
    } else if (act === 'update') {
      if (confirm(`¿Reemplazar el perfil "${chosen}" con los ajustes que ves ahora?`)) await editLib(() => { updateProfile(lib, chosen, current()); return `Perfil "${chosen}" actualizado`; });
    } else if (act === 'dup') await editLib(() => { chosen = duplicateProfile(lib, chosen).name; });
    else if (act === 'ren') {
      const name = await d.askName('Nuevo nombre del perfil', chosen);
      if (name) await editLib(() => { chosen = renameProfile(lib, chosen, name).name; });
    } else if (act === 'del') {
      if (confirm(`¿Borrar el perfil "${chosen}"? Los proyectos donde se aplicó no cambian.`)) await editLib(() => { deleteProfile(lib, chosen); chosen = ''; });
    } else if (act === 'offcut') { const id = newId(); await changeStock((l) => { l.push({ id, w: 800, h: 400, qty: 1, offcut: true }); }); }
    else if (act === 'preadd') await editLib(() => { lib.presets.push({ id: newId(), name: 'Medida nueva', w: 2440, h: 1830 }); });
  }

  // --- propiedades de la pieza ---
  /** Espesor de cada canto en el lado donde está (mismos nombres que los rebajes: Largo A = v mínimo...). */
  function byCanto(part: Part): Required<EdgeBand> {
    const s = bandSides(part, partBands(part, cutSettingsFor(d.project(), part.material).edgeThickness));
    return { l1: s.v0, l2: s.v1, a1: s.u0, a2: s.u1 };
  }
  d.inspector.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    const k = t.dataset.pc;
    const part = d.selectedPart();
    if (!k || !part) return;
    const id = part.id;
    const get = () => d.project().parts.find((p) => p.id === id);
    if (k === 'grain') return guard(() => d.commit(() => { const p = get(); if (!p) return; if (t.value) p.grain = t.value as Part['grain']; else delete p.grain; }));
    const v: number | EdgeBand | null = k === 'all' ? (t.value.trim() === '' ? null : Number(t.value))
      : { ...byCanto(part), [k]: Number(t.value) || 0 };
    guard(() => { setPartBand(structuredClone(part), v); return d.commit(() => { const p = get(); if (p) setPartBand(p, v); }); });
  });

  /** Campos de tapacanto por espesor y veta para el panel de propiedades. */
  function partFields(part: Part): string {
    const p = d.project();
    if (isSolid(part) || p.materials.find((m) => m.id === part.material)?.purchased) return '';
    const s = cutSettingsFor(p, part.material);
    const c = cutSize(part, s);
    const all = typeof part.edgeBand === 'number' ? part.edgeBand : '';
    const per = typeof part.edgeBand === 'object';
    const bands = byCanto(part);
    const canto = (k: 'l1' | 'l2' | 'a1' | 'a2', label: string) => `<div><label>${label}</label><input type="number" step="any" min="0" list="edgeThk" data-pc="${k}" value="${bands[k]}" /></div>`;
    return `<h4>Corte</h4>
      <div class="note">Medida de corte: <b>${fmtMm(c.cutLength)} × ${fmtMm(c.cutWidth)} mm</b>${s.discountEdge ? ' (tapacanto descontado)' : ' (sin descontar tapacanto)'}.</div>
      <div class="grid g2"><div><label>Veta</label><select data-pc="grain">${opts([['', 'Heredar del material'], ['largo', 'A lo largo de la pieza'], ['ancho', 'A lo ancho de la pieza'], ['libre', 'Libre (se puede girar)']], part.grain ?? '')}</select></div>
        <div><label>Espesor de tapacanto (mm)</label><input type="number" step="any" min="0" list="edgeThk" data-pc="all" value="${all}" placeholder="${per ? 'por canto' : `${fmtMm(s.edgeThickness)} (ajustes)`}" /></div></div>
      <div class="grid g4">${canto('l1', 'Largo A')}${canto('l2', 'Largo B')}${canto('a1', 'Corto A')}${canto('a2', 'Corto B')}</div>
      <div class="note">Espesor de cada canto; 0 = sin canto.</div>`;
  }

  // lista de espesores habituales para los campos de tapacanto
  const list = document.createElement('datalist');
  list.id = 'edgeThk';
  list.innerHTML = EDGE_THICKNESSES.map((t) => `<option value="${t}"></option>`).join('');
  document.body.append(list);

  return {
    /** Lee los perfiles guardados (al abrir la app y al entrar en la pestaña, por si el agente los cambió). */
    refresh: () => { void refreshLib(); },
    get ready() { return libOk; },
    panels: () => { keepFocus(); return settingsBox() + stockBox(); },
    misfitBox,
    lossBox,
    partFields,
    /** Medida de la plancha en su título, si no es la de la ficha. */
    sheetTitle: (s: Sheet) => (s.stock ? ` · ${fmtMm(s.material.sheetW)} × ${fmtMm(s.material.sheetH)} mm` : ''),
    /** Refilado y sobrantes útiles sobre el dibujo de la plancha (se dibuja debajo de las piezas). */
    sheetSvg: (s: Sheet) => {
      const { sheetW: W, sheetH: H } = s.material, u = s.usable;
      const trim = u.w < W || u.h < H ? `<path d="M0,0H${W}V${H}H0Z M${u.x},${u.y}h${u.w}v${u.h}h${-u.w}Z" fill="#9ca3af" fill-opacity="0.35" fill-rule="evenodd" />` : '';
      const off = s.offcuts.filter((o) => o.useful).map((o) => { const fs = Math.min(50, o.w / 12, o.h / 3); return `<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" fill="#bbf7d0" fill-opacity="0.6" /><text x="${o.x + o.w / 2}" y="${o.y + o.h / 2 + fs / 3}" font-size="${fs}" text-anchor="middle" fill="#166534">sobrante ${fmtMm(o.w, 0, 1)} × ${fmtMm(o.h, 0, 1)}</text>`; }).join('');
      return trim + off;
    },
    /** Medida de corte de una pieza, solo si difiere de la terminada. */
    cutText: (part: Part) => cutText(d.project(), part),
  };
}
