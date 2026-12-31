import './lookPanel.css';
import type { Part, Vec3 } from '../core/types';
import { groupOf } from '../core/furniture';
import { fmtMm } from '../core/units';
import type { Viewer } from './viewer';

/**
 * Panel «Abrir y desarmar»: abrir cajones y puertas, ver por dentro, despiece y un solo mueble. Lo usan la aplicación y el visor en línea.
 * Solo cambia cómo se dibuja (Viewer.setLook); al cerrarlo todo vuelve a su lugar.
 */
export interface LookHost {
  viewer: Viewer;
  el: HTMLElement;
  parts: () => Part[];
  /** Nombre del mueble para mostrar. */
  title?: (group: string) => string;
  /** Cambió la pieza señalada: hay que volver a pintar la selección. */
  repaint: () => void;
  /** Encuadrar lo que se ve; `dir` = desde dónde mirar el mueble elegido, si se sabe. */
  frame: (dir: Vec3 | null) => void;
  onToggle: (open: boolean) => void;
}
export type LookPanel = ReturnType<typeof setupLook>;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function setupLook(o: LookHost) {
  const { viewer, el } = o, title = o.title ?? ((g: string) => g);
  let open = false, piece: string | null = null, signature = '';
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = '') => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };
  const button = (text: string, f: () => void) => { const b = make('button', text); b.type = 'button'; b.onclick = f; return b; };
  const field = (text: string, input: HTMLElement) => { const l = make('label'); l.append(make('span', text), input); return l; };

  const close = button('×', () => show(false)); close.setAttribute('aria-label', 'Cerrar y volver a armar');
  const head = make('div', '', 'cab'); head.append(make('h2', 'Abrir y desarmar'), close);
  const only = make('select'); only.name = 'mirarMueble'; only.onchange = () => solo(only.value || null);
  const all = button('Abrir todo', () => setAll(true)), none = button('Cerrar todo', () => setAll(false)), row = make('div', '', 'fila'); row.append(all, none);
  const inside = make('input'); inside.type = 'checkbox'; inside.name = 'mirarDentro'; inside.onchange = () => { viewer.setLook({ inside: inside.checked }); };
  const insideLabel = make('label'); insideLabel.append(inside, 'Ver por dentro (frentes transparentes)');
  const range = make('input'); range.type = 'range'; range.name = 'mirarDespiece'; range.min = '0'; range.max = '100'; range.value = '0';
  range.oninput = () => { range.setAttribute('aria-valuetext', `${range.value} %`); viewer.setLook({ explode: Number(range.value) / 100 }); say(); };
  range.onchange = () => o.frame(dirOf(viewer.getLook().only)); // al soltar, que las piezas separadas quepan en la pantalla
  const info = make('p', '', 'dato'); info.setAttribute('role', 'status');
  const list = make('details'), items = make('div'); list.append(make('summary'), items);
  el.replaceChildren(head, field('Mueble', only), row, insideLabel, field('Despiece', range), info, list);
  el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'Abrir y desarmar'); el.hidden = true;

  /** Cajones y puertas a la vista: los del mueble elegido, o todos los que no están en una capa apagada. */
  const mine = () => { const g = viewer.getLook().only, seen = new Set(o.parts().map((p) => p.id)); return viewer.openables().filter((x) => (g === null || x.group === g) && x.ids.some((id) => seen.has(id))); };
  const isOpen = (key: string) => (viewer.getLook().open.get(key) ?? 0) > 0;
  /** Mirar el mueble elegido de frente y algo de lado. */
  function dirOf(group: string | null): Vec3 | null {
    const d = group === null ? null : viewer.openables().find((x) => x.group === group)?.dir;
    return d ? [d[0] + d[2] * 0.55, 0.6, d[2] - d[0] * 0.55] : null;
  }
  function say() {
    const p = piece && o.parts().find((x) => x.id === piece);
    if (p) {
      const g = groupOf(p), name = p.name.startsWith(g) ? p.name.slice(g.length).trim() || p.name : p.name;
      info.replaceChildren(make('b', cap(name)), ` · ${[...p.size].sort((a, b) => b - a).map((v) => fmtMm(v)).join(' × ')} mm`);
    } else info.textContent = viewer.getLook().explode > 0 ? 'Toca una pieza para ver su nombre y medidas.' : mine().length ? 'Toca un cajón o una puerta para abrirlo; toca otra pieza para ver sus medidas.' : 'Toca una pieza para ver su nombre y medidas.';
  }
  function point(id: string | null) { if (piece === id) return; piece = id; o.repaint(); }

  function toggle(key: string, on = !isOpen(key)) {
    const m = new Map(viewer.getLook().open);
    if (on) m.set(key, 1); else m.delete(key);
    viewer.setLook({ open: m });
    paint();
  }
  function setAll(on: boolean) {
    const m = new Map(viewer.getLook().open);
    for (const x of mine()) if (on) m.set(x.key, x.staggered); else m.delete(x.key);
    viewer.setLook({ open: m });
    paint();
  }
  function solo(group: string | null, frame = true) {
    if (piece) { piece = null; }
    viewer.setLook({ only: group });
    o.repaint();
    only.value = group ?? '';
    paint();
    if (frame) o.frame(dirOf(group));
  }

  /** Pone al día la lista y los botones. Solo se rehace si cambiaron los muebles, para no quitarle el foco a quien usa el teclado. */
  function paint() {
    const look = viewer.getLook(), groups = [...new Set(o.parts().map(groupOf))].sort((a, b) => title(a).localeCompare(title(b), 'es', { numeric: true }));
    if (look.only !== null && !groups.includes(look.only)) viewer.setLook({ only: null });
    if (piece && !o.parts().some((p) => p.id === piece)) piece = null;
    const l = mine(), sig = JSON.stringify([groups, l.map((x) => x.key)]);
    if (sig !== signature) {
      signature = sig;
      const focus = (document.activeElement as HTMLElement | null)?.dataset?.key;
      only.replaceChildren(new Option('Todos los muebles', ''), ...groups.map((g) => new Option(title(g), g)));
      items.replaceChildren(...[...new Set(l.map((x) => x.group))].flatMap((g) => {
        const box = make('div', '', 'lista');
        box.append(...l.filter((x) => x.group === g).map((x) => { const b = button(cap(x.label), () => toggle(x.key)); b.dataset.key = x.key; b.setAttribute('aria-label', `${cap(x.label)} de ${title(g)}`); return b; }));
        return [make('h3', title(g)), box];
      }));
      list.querySelector('summary')!.textContent = `Cajones y puertas (${l.length})`;
      if (focus) Array.from(items.querySelectorAll<HTMLElement>('button')).find((b) => b.dataset.key === focus)?.focus({ preventScroll: true });
    }
    only.value = viewer.getLook().only ?? '';
    items.querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.setAttribute('aria-pressed', String(isOpen(b.dataset.key!))));
    list.hidden = row.hidden = !l.length;
    all.disabled = l.every((x) => isOpen(x.key)); none.disabled = !l.some((x) => isOpen(x.key));
    say();
  }

  function show(v: boolean, group: string | null = null) {
    if (v === open && !v) return;
    const was = open;
    open = v; viewer.looking = v; el.hidden = !v;
    if (!v) {
      piece = null; inside.checked = false; range.value = '0'; range.removeAttribute('aria-valuetext'); list.open = false;
      viewer.setLook({ open: new Map(), inside: false, explode: 0, only: null });
    }
    if (v !== was) { o.onToggle(v); o.repaint(); }
    if (v) { paint(); if (group !== null) solo(group); }
  }

  return {
    show, solo,
    isOpen: () => open,
    /** Pieza señalada, para resaltarla. */
    piece: () => (open ? piece : null),
    /** Tras un cambio del proyecto (con el visor ya actualizado). */
    refresh() { if (open) paint(); },
    /** Toque en una pieza: abre o cierra su cajón o puerta; con el despiece puesto, o en otra pieza, muestra sus datos. */
    tap(id: string) {
      const x = viewer.getLook().explode > 0 ? undefined : viewer.openables().find((q) => q.ids.includes(id));
      if (x) { point(null); toggle(x.key); } else { point(piece === id ? null : id); say(); }
    },
  };
}
