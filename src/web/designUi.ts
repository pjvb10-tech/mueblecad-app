import type { CabinetBase, CabinetSpec, HingeModel, Project, SlideModel } from '../core/types';
import { checkDesign, type Finding } from '../core/designCheck';
import { CONFIRM, hingeFor, hingeLibrary, minGapOf, patchFittings, slideFor, slideLibrary } from '../core/fittings';
import { rebuildCabinet } from '../core/furniture';
import { validateCabinetOptions } from '../core/validate';
import { findingKey, renderCheck } from './checkList';

interface Deps {
  project: () => Project;
  commit: (change: () => void) => Promise<void>;
  toast: (text: string, ms?: number) => void;
  /** Señala las piezas de un hallazgo en el 3D. */
  pick: (f: Finding) => void;
  /** Antes de abrir la revisión, cierra lo que ocupa el mismo lugar. */
  onOpen: () => void;
}
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const opts = (list: [string, string][], value: string) => list.map(([v, t]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(t)}</option>`).join('');
const number = (v: string): number | undefined => { const n = parseFloat(v.replace(',', '.')); return Number.isFinite(n) ? n : undefined; };
type Kind = 'slide' | 'hinge';

const SLIDE_FIELDS: [keyof SlideModel & string, string][] = [['side', 'Por lado (mm)'], ['top', 'Arriba (mm)'], ['bottom', 'Abajo (mm)'], ['rear', 'Atrás (mm)'], ['load', 'Carga (kg)']];
const HINGE_FIELDS: [keyof HingeModel & string, string][] = [['overlay', 'Recubrimiento (mm)'], ['angle', 'Apertura (°)'], ['between', 'Entre puertas (mm)'], ['margin', 'Arriba y abajo (mm)']];

const listText = (l: number[]) => l.join(', ');
const parseList = (v: string): number[] => v.split(/[;,\s]+/).filter(Boolean).map((x) => { const n = Number(x); if (!Number.isFinite(n)) throw new Error(`«${x}» no es un largo.`); return n; }).sort((a, b) => a - b);
const countsText = (c: HingeModel['counts']) => c.map((r) => (r.upTo === undefined ? `${r.qty}` : `${r.upTo}:${r.qty}`)).join(', ');
const parseCounts = (v: string): HingeModel['counts'] => v.split(/[;,]+/).map((x) => x.trim()).filter(Boolean).map((x) => { const [a, b] = x.split(':').map((q) => Number(q.trim())); if (!Number.isFinite(a) || (x.includes(':') && !Number.isFinite(b))) throw new Error(`«${x}» no se entiende: escribe por ejemplo 900:2, 1600:3, 4.`); return x.includes(':') ? { upTo: a, qty: b } : { qty: a }; });

/** Revisión del diseño, biblioteca de correderas y bisagras, y base, holguras y herrajes de cada mueble generado. */
export function setupDesign(d: Deps) {
  // ---------------------------------------------------------------- revisión
  const btn = $('checkBtn'), panel = $('checkPanel');
  let open = false, current: string | null = null, timer: number | undefined;
  panel.innerHTML = '<div class="fp-head"><b>Revisar diseño</b><button type="button" id="checkClose" aria-label="Cerrar la revisión">×</button></div><div class="note">No cambia nada ni impide cortar: señala lo que conviene mirar antes.</div><div id="checkBody"></div>';
  function paint() {
    const c = checkDesign(d.project()), n = c.errors + c.warnings;
    btn.textContent = n ? `Revisar diseño (${n})` : 'Revisar diseño';
    btn.classList.toggle('bad', c.errors > 0);
    if (!open) return;
    const top = panel.scrollTop, focused = (document.activeElement?.closest('#checkBody li') as HTMLElement | null)?.dataset.k;
    renderCheck($('checkBody'), c, { current, pick: (f) => { current = findingKey(f); d.pick(f); } });
    panel.scrollTop = top;
    if (focused) Array.from(panel.querySelectorAll<HTMLElement>('li')).find((li) => li.dataset.k === focused)?.querySelector('button')?.focus({ preventScroll: true });
  }
  function show(v: boolean) {
    if (v === open) return;
    if (v) d.onOpen();
    open = v; current = null;
    panel.hidden = !v; btn.classList.toggle('on', v); btn.setAttribute('aria-expanded', String(v));
    if (v) paint();
  }
  btn.onclick = () => show(!open);
  $('checkClose').onclick = () => { show(false); btn.focus(); };
  /** Con cada cambio, un momento después: así arrastrar o escribir no espera a la revisión. */
  const refresh = () => { clearTimeout(timer); timer = window.setTimeout(paint, 300); };

  // ---------------------------------------------------------------- biblioteca
  const dlg = $<HTMLDialogElement>('dlgFittings');
  const editing: Record<Kind, string> = { slide: '', hinge: '' };
  const lib = (k: Kind): (SlideModel | HingeModel)[] => (k === 'slide' ? slideLibrary(d.project()) : hingeLibrary(d.project()));
  const own = (k: Kind, id: string) => !!(k === 'slide' ? d.project().fittings?.slides : d.project().fittings?.hinges)?.some((m) => m.id === id);
  const title = (m: { id: string; name: string }, k: Kind) => `${m.name}${own(k, m.id) ? '' : ' · incluida'}`;

  function block(k: Kind): string {
    const p = d.project(), all = lib(k), chosen = p.fittings?.[k] ?? '';
    if (!all.some((m) => m.id === editing[k])) editing[k] = chosen && all.some((m) => m.id === chosen) ? chosen : all[0].id;
    const m = all.find((x) => x.id === editing[k])!;
    const val = (key: string) => (m as unknown as Record<string, number | undefined>)[key];
    const nums = (k === 'slide' ? SLIDE_FIELDS : HINGE_FIELDS).map(([f, t]) => `<label>${t} <input type="number" step="any" min="0" data-f="${f}" value="${val(f) ?? ''}" ${f === 'load' ? 'placeholder="sin dato"' : ''} /></label>`).join('');
    return `<fieldset data-kind="${k}"><legend>${k === 'slide' ? 'Correderas de cajón' : 'Bisagras de puerta'}</legend>
      <div class="form"><label class="wide">En este proyecto se usa <select data-use>${opts([['', 'Sin elegir (medidas de siempre)'], ...all.map((x): [string, string] => [x.id, x.name])], chosen)}</select></label></div>
      <h4>Modelos y sus medidas</h4>
      <div class="form"><label class="wide">Modelo <select data-edit>${opts(all.map((x): [string, string] => [x.id, title(x, k)]), m.id)}</select></label>
        <label class="wide">Nombre <input data-f="name" maxlength="80" value="${esc(m.name)}" /></label>
        ${k === 'slide' ? `<label>Tipo <select data-f="type">${opts([['lateral', 'Lateral'], ['oculta', 'Oculta, bajo el cajón'], ['otra', 'Otra']], (m as SlideModel).type)}</select></label>` : ''}${nums}
        ${k === 'slide' ? `<label class="wide">Largos que se venden (mm; vacío = cualquiera) <input data-f="lengths" value="${esc(listText((m as SlideModel).lengths))}" /></label>` : `<label class="wide">Cuántas por puerta (alto hasta : cantidad) <input data-f="counts" value="${esc(countsText((m as HingeModel).counts))}" /></label>`}
        <label class="wide">Nota <input data-f="note" maxlength="300" value="${esc(m.note ?? '')}" /></label></div>
      <div class="row"><button type="button" data-act="save">Guardar cambios</button><button type="button" data-act="new">Guardar como modelo nuevo</button>${own(k, m.id) ? '<button type="button" data-act="del" class="danger">Quitar modelo propio</button>' : ''}</div></fieldset>`;
  }
  const affected = () => Object.keys(d.project().cabinets ?? {}).filter((g) => {
    const p = d.project(), c = p.cabinets![g];
    return ((c.drawers ?? 0) > 0 ? !!slideFor(p, c) : !!c.doorMaterial && !!hingeFor(p, c)) && p.parts.some((x) => x.group === g);
  });
  function paintDialog() {
    const p = d.project(), gap = minGapOf(p), n = affected().length, scroll = $('fitBody').scrollTop;
    $('fitBody').innerHTML = `<p class="note">${CONFIRM} Todos los valores se pueden cambiar. Un mueble puede usar otro modelo desde su ficha.</p>${block('slide')}${block('hinge')}
      <fieldset data-kind="gap"><legend>Holguras que exige la revisión</legend><div class="form"><label>Al cielo (mm) <input type="number" min="0" step="any" data-gap="ceiling" value="${gap.ceiling}" /></label><label>Entre dos muros (mm) <input type="number" min="0" step="any" data-gap="wall" value="${gap.wall}" /></label></div></fieldset>
      <div class="warn" ${n ? '' : 'hidden'}>Cambiar un modelo no toca los muebles ya dibujados. Al regenerarlos toman sus holguras y se pierden las ediciones manuales de sus piezas.<div class="row"><button type="button" data-act="regen">Regenerar ${n} ${n === 1 ? 'mueble' : 'muebles'} con estos herrajes</button></div></div>`;
    $('fitBody').scrollTop = scroll;
  }
  const attempt = async (change: () => void, done?: string) => {
    // se prueba antes en una copia: si algo no es válido no queda nada a medias ni en el historial
    try { const real = d.project(), copy = structuredClone(real); trial = copy; try { change(); } finally { trial = null; } } catch (e) { d.toast((e as Error).message, 7000); return; }
    await d.commit(change); paintDialog(); if (done) d.toast(done);
  };
  let trial: Project | null = null;
  const target = () => trial ?? d.project();

  function read(box: HTMLElement, k: Kind): Record<string, unknown> {
    const v = (f: string) => box.querySelector<HTMLInputElement>(`[data-f="${f}"]`)!.value.trim(), out: Record<string, unknown> = { name: v('name'), note: v('note') };
    if (!out.name) throw new Error('Escribe un nombre para el modelo.');
    for (const [f, t] of k === 'slide' ? SLIDE_FIELDS : HINGE_FIELDS) { const n = number(v(f)); if (n === undefined && f !== 'load') throw new Error(`Falta el valor de «${t}».`); out[f] = n; }
    if (k === 'slide') { out.type = v('type'); out.lengths = parseList(v('lengths')); } else out.counts = parseCounts(v('counts'));
    return out;
  }
  $('fitBody').addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement, k = t.closest<HTMLElement>('[data-kind]')?.dataset.kind as Kind;
    if ('use' in t.dataset) { const v = t.value; if (v) editing[k] = v; void attempt(() => patchFittings(target(), { [k]: v })); }
    else if ('edit' in t.dataset) { editing[k] = t.value; paintDialog(); }
    else if (t.dataset.gap) { const g = t.dataset.gap, n = number(t.value); if (n !== undefined) void attempt(() => patchFittings(target(), { minGap: { [g]: n } })); }
  });
  $('fitBody').addEventListener('click', (e) => {
    const act = (e.target as HTMLElement).dataset.act, box = (e.target as HTMLElement).closest<HTMLElement>('[data-kind]'), k = box?.dataset.kind as Kind;
    if (!act) return;
    if (act === 'regen') {
      const l = affected();
      if (!confirm(`¿Regenerar ${l.length} ${l.length === 1 ? 'mueble' : 'muebles'}? Se pierden las ediciones manuales de sus piezas. (Se puede deshacer con Ctrl+Z)`)) return;
      void attempt(() => { const p = target(); for (const g of l) { try { rebuildCabinet(p, g, {}); } catch (x) { throw new Error(`«${g}»: ${(x as Error).message}`); } } }, 'Muebles regenerados.');
      return;
    }
    try {
      const save = k === 'slide' ? 'saveSlide' : 'saveHinge', id = editing[k];
      if (act === 'del') { void attempt(() => patchFittings(target(), { [k === 'slide' ? 'removeSlide' : 'removeHinge']: id })); return; }
      const m = read(box!, k);
      if (act === 'save') void attempt(() => { const p = target(); patchFittings(p, { [save]: { id, ...m } }); drop(p, k, id, m); }, 'Modelo guardado.');
      else {
        const base = String(m.name).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 30) || 'modelo', ids = new Set(lib(k).map((x) => x.id));
        let next = base, i = 1;
        while (ids.has(next)) next = `${base}-${++i}`;
        if (lib(k).some((x) => x.name === m.name)) throw new Error('Cambia el nombre para distinguirlo del modelo actual.');
        editing[k] = next;
        void attempt(() => { const p = target(); patchFittings(p, { [save]: { id: next, ...m } }); drop(p, k, next, m); }, 'Modelo creado. Elígelo arriba para usarlo en el proyecto.');
      }
    } catch (x) { d.toast((x as Error).message, 6000); }
  });
  /** Vaciar la carga la borra (patchFittings solo cambia lo que recibe). */
  function drop(p: Project, k: Kind, id: string, m: Record<string, unknown>) { if (k === 'slide' && m.load === undefined) { const s = p.fittings?.slides?.find((x) => x.id === id); if (s) delete s.load; } }
  const library = () => { paintDialog(); dlg.showModal(); };
  $('fitClose').onclick = () => dlg.close();

  // ---------------------------------------------------------------- ficha del mueble generado
  const f = (key: string, text: string, v: number | string | undefined, ph = '') => `<div><label>${text}</label><input data-x="${key}" type="number" step="any" min="0" value="${v ?? ''}" placeholder="${esc(ph)}" /></div>`;
  const s = (key: string, text: string, list: [string, string][], v: string, wide = false) => `<div class="${wide ? 'wide' : ''}"><label>${text}</label><select data-x="${key}">${opts(list, v)}</select></div>`;

  function specFields(spec: CabinetSpec): string {
    const p = d.project(), b = spec.base, c = spec.clearance ?? {}, drawers = (spec.drawers ?? 0) > 0 && spec.kind !== 'corner';
    const pick = (k: Kind) => {
      const o = (k === 'slide' ? spec.slideOptions : spec.hingeOptions) as Record<string, number | undefined> | undefined, m = (k === 'slide' ? slideFor : hingeFor)(p, { ...spec, slideOptions: undefined, hingeOptions: undefined }) as unknown as Record<string, number> | null;
      const general = p.fittings?.[k], name = general ? lib(k).find((x) => x.id === general)?.name ?? general : 'sin elegir';
      return `<div class="grid">${s(k, k === 'slide' ? 'Corredera' : 'Bisagra', [['*', `La del proyecto (${name})`], ['', 'Medidas de siempre'], ...lib(k).map((x): [string, string] => [x.id, x.name])], spec[k] ?? '*', true)}
        ${(k === 'slide' ? SLIDE_FIELDS.filter(([x]) => x !== 'load') : HINGE_FIELDS).map(([key, t]) => f(`${k}.${key}`, t, o?.[key], m ? String(m[key]) : '')).join('')}</div><div class="note">Deja vacías las medidas que quieras tomar del modelo.</div>`;
    };
    const mats = p.materials.filter((m) => !m.purchased && m.thickness >= 9).map((m): [string, string] => [m.id, m.name]);
    return `<h4>Base</h4><div class="grid">${s('base.kind', 'Tipo', [['', 'Sin base'], ['zocalo', 'Zócalo'], ['patas', 'Patas']], b?.kind ?? '')}${f('base.height', 'Alto de la base', b?.height, '100')}${f('base.setback', 'Retranqueo', b?.setback, '50')}
        ${s('base.front', 'Tablero frontal', [['', 'Según el tipo'], ['1', 'Con frontal'], ['0', 'Sin frontal']], b?.front === undefined ? '' : b.front ? '1' : '0')}${s('base.returns', 'Laterales del zócalo', [['ambos', 'Los dos'], ['izq', 'Izquierdo'], ['der', 'Derecho'], ['ninguno', 'Ninguno']], b?.returns ?? 'ambos')}${s('base.back', 'Tablero trasero', [['1', 'Con trasero'], ['0', 'Sin trasero']], b?.back === false ? '0' : '1')}
        ${f('base.legSize', 'Diámetro de patas', b?.legSize, '50')}${s('base.material', 'Material', [['', 'El del mueble'], ...mats], b?.material ?? '')}</div><div class="note">El alto del mueble incluye la base. Al agregarla, la caja conserva su medida.</div>
      <h4>Holguras a muros y cielo (mm)</h4><div class="grid">${f('clear.left', 'Izquierda', c.left, '0')}${f('clear.right', 'Derecha', c.right, '0')}${f('clear.top', 'Arriba', c.top, '0')}${f('clear.back', 'Atrás', c.back, '0')}</div><div class="note">Se descuentan de las medidas del mueble: escribe arriba las del hueco.</div>
      ${drawers ? `<h4>Cajones</h4>${pick('slide')}` : spec.doorMaterial ? `<h4>Puertas</h4>${pick('hinge')}` : ''}<div class="row"><button data-act="fittings">Correderas y bisagras…</button></div>`;
  }

  /** Completa los cambios de «Aplicar medidas» con la base, las holguras y los herrajes escritos en la ficha. Lanza si algo no es válido. */
  function readSpec(root: HTMLElement, spec: CabinetSpec, patch: Partial<CabinetSpec>): Partial<CabinetSpec> {
    const el = (k: string) => root.querySelector<HTMLInputElement>(`[data-x="${k}"]`), v = (k: string) => el(k)?.value ?? '', n = (k: string) => number(v(k));
    if (!el('base.kind')) return patch;
    const strip = <T extends object>(o: T): T | undefined => { const e = Object.entries(o).filter(([, x]) => x !== undefined); return e.length ? Object.fromEntries(e) as T : undefined; };
    const kind = v('base.kind') as CabinetBase['kind'] | '';
    patch.base = kind ? strip({ kind, height: n('base.height') ?? 100, setback: n('base.setback'), front: v('base.front') === '' ? undefined : v('base.front') === '1', returns: v('base.returns') === 'ambos' ? undefined : v('base.returns') as CabinetBase['returns'], back: v('base.back') === '0' ? false : undefined, legSize: n('base.legSize'), material: v('base.material') || undefined, legMaterial: spec.base?.legMaterial }) : undefined;
    // sin tocar «Alto», la caja conserva su medida al poner o cambiar la base
    if (patch.height === spec.height) delete patch.height;
    patch.clearance = strip({ left: n('clear.left') || undefined, right: n('clear.right') || undefined, top: n('clear.top') || undefined, back: n('clear.back') || undefined });
    for (const k of ['slide', 'hinge'] as const) {
      if (!el(k)) continue;
      patch[k] = v(k) === '*' ? undefined : v(k);
      const old = (k === 'slide' ? spec.slideOptions : spec.hingeOptions) ?? {}, now = Object.fromEntries((k === 'slide' ? SLIDE_FIELDS.filter(([x]) => x !== 'load') : HINGE_FIELDS).map(([x]) => [x, n(`${k}.${x}`)]));
      (patch as Record<string, unknown>)[`${k}Options`] = strip({ ...old, ...now });
    }
    const merged = { ...spec, ...patch };
    if (patch.height === undefined) merged.height = spec.height + (merged.base?.height ?? 0) - (spec.base?.height ?? 0);
    const err = validateCabinetOptions(d.project(), merged);
    if (err) throw new Error(err);
    return patch;
  }
  return { refresh, show, isOpen: () => open, library, specFields, readSpec };
}
