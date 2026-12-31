import './checkList.css';
import { checkSummary, type DesignCheck, type Finding } from '../core/designCheck';

const NAMES = { error: 'Corregir', aviso: 'Revisar', dato: 'Por definir' } as const;
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = '') => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };

export const findingKey = (f: Finding) => JSON.stringify([f.code, f.furniture, f.title]);

/** Dibuja la revisión agrupada por mueble. `pick` se llama al tocar un hallazgo; `current` = el señalado (findingKey). */
export function renderCheck(el: HTMLElement, c: DesignCheck, o: { pick: (f: Finding) => void; current?: string | null; title?: (group: string) => string }) {
  const out: HTMLElement[] = [make('p', c.findings.length ? checkSummary(c) : 'Sin problemas a la vista. Igual verifica las medidas en obra antes de cortar.', 'resumen')];
  let list: HTMLElement | null = null, last: string | undefined;
  for (const f of c.findings) {
    if (!list || f.furniture !== last) {
      last = f.furniture;
      out.push(make('h3', f.furniture ? (o.title?.(f.furniture) ?? f.furniture) : 'Varios muebles'));
      out.push(list = make('ul'));
    }
    const li = make('li'), b = make('button');
    li.dataset.g = f.severity; li.dataset.k = findingKey(f);
    if (o.current === li.dataset.k) li.setAttribute('aria-current', 'true');
    b.type = 'button'; b.onclick = () => o.pick(f);
    b.append(make('span', NAMES[f.severity], 'grado'), make('b', f.title.charAt(0).toUpperCase() + f.title.slice(1)), make('small', f.detail), make('small', `Qué hacer: ${f.fix}`));
    li.append(b); list.append(li);
  }
  if (c.limits.length) out.push(make('p', `No se revisa: ${c.limits.join(' ')}`, 'limites'));
  el.classList.add('revision');
  el.replaceChildren(...out);
}
