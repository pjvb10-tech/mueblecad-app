import { edgeMeters } from './edges';
import { hingeCount, hingeFor, slideFor, slideLength } from './fittings';
import { groupOf } from './furniture';
import { nest, type NestingResult } from './nesting';
import { isSolid } from './solids';
import { defaultHardware, type HardwareItem, type Project, type StockSheet } from './types';
import { fmtMm } from './units';

export interface BudgetLine {
  label: string;
  qty: number;
  unit: string;
  unitPrice: number;
  total: number;
}

export interface Budget {
  lines: BudgetLine[];
  total: number;
}

export interface SheetGroup { material: string; label: string; qty: number; price: number; stock?: StockSheet }

/** Planchas usadas agrupadas por material y medida, con su precio. Los retazos cuestan 0 salvo que tengan precio propio. */
export function sheetGroups(project: Project, result: NestingResult): SheetGroup[] {
  const out: SheetGroup[] = [];
  for (const m of project.materials) {
    for (const s of result.sheets) {
      if (s.material.id !== m.id) continue;
      const hit = out.find((g) => g.material === m.id && g.stock?.id === s.stock?.id);
      if (hit) { hit.qty++; continue; }
      const k = s.stock;
      const label = k ? `${m.name} · ${k.offcut ? 'retazo ' : ''}${fmtMm(k.w)} × ${fmtMm(k.h)}` : m.name;
      out.push({ material: m.id, label, qty: 1, price: s.material.price ?? 0, ...(k ? { stock: k } : {}) });
    }
  }
  return out;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function budget(project: Project, result: NestingResult = nest(project)): Budget {
  const lines: BudgetLine[] = [];
  for (const g of sheetGroups(project, result)) {
    lines.push({ label: g.label, qty: g.qty, unit: 'plancha', unitPrice: g.price, total: round2(g.qty * g.price) });
  }
  const meters = round2(project.parts.reduce((s, p) => s + edgeMeters(p), 0));
  if (meters > 0) {
    const unitPrice = project.edgePrice ?? 0;
    lines.push({ label: 'Tapacanto', qty: meters, unit: 'm', unitPrice, total: round2(meters * unitPrice) });
  }
  for (const h of project.hardware ?? []) {
    if (h.qty > 0) lines.push({ label: h.name, qty: h.qty, unit: 'u', unitPrice: h.price, total: round2(h.qty * h.price) });
  }
  return { lines, total: round2(lines.reduce((s, l) => s + l.total, 0)) };
}

/** Cantidades de herrajes deducidas del diseño: bisagras y manijas por puerta, soportes por repisa, correderas por cajón. */
export function hardwareCounts(project: Project): Record<'hinge' | 'handle' | 'shelfpin' | 'slide', number> {
  const { rules, models } = countHardware(project), c = { ...rules };
  for (const [k, m] of models) if (k.startsWith('hinge:')) c.hinge += m.qty; else if (k.startsWith('slide:')) c.slide += m.qty;
  return c;
}

/** `rules`: lo que no tiene modelo elegido. `models`: por modelo (la corredera, además por largo), con el nombre que se muestra. */
function countHardware(project: Project) {
  const rules = { hinge: 0, handle: 0, shelfpin: 0, slide: 0 };
  const models = new Map<string, { name: string; qty: number }>();
  const add = (key: string, name: string, qty: number) => { const m = models.get(key); if (m) m.qty += qty; else models.set(key, { name, qty }); };
  for (const p of project.parts) {
    const name = p.name.toLowerCase(), group = groupOf(p), spec = project.cabinets?.[group];
    if (isSolid(p)) { // las formas sólidas no son puertas, cajones ni repisas
      if (spec?.base?.kind === 'patas' && /\bpata \d+$/.test(name)) add(`leg:${p.size[1]}`, `Pata de ${fmtMm(p.size[1])} mm`, 1);
      continue;
    }
    const height = Math.max(...p.size);
    if (name.includes('puerta')) {
      const h = hingeFor(project, spec);
      if (h) add(`hinge:${h.id}`, h.name, hingeCount(h, height)); else rules.hinge += height > 1600 ? 4 : height > 900 ? 3 : 2;
      rules.handle += 1;
    } else if (name.includes('cajón') && name.includes('frente')) {
      const s = slideFor(project, spec);
      if (s) {
        // el largo sale de la caja dibujada, no de lo que cabría: es lo que se va a cortar
        const side = project.parts.find((q) => groupOf(q) === group && q.name === p.name.replace(/frente/i, 'lado izq'));
        const len = side && slideLength(s, Math.max(...side.size));
        add(`slide:${s.id}:${len ?? '?'}`, `${s.name}${len ? ` de ${fmtMm(len)} mm` : ''} (par)`, 1);
      } else rules.slide += 1;
      rules.handle += 1;
    } else if (name.includes('entrepaño')) {
      rules.shelfpin += 4;
    }
  }
  return { rules, models };
}

/** Recalcula las cantidades de los herrajes con regla o modelo y conserva los manuales. Un modelo que ya no se usa queda en 0 si tenía precio. */
export function applyAutoHardware(project: Project): HardwareItem[] {
  const { rules, models } = countHardware(project);
  const items = project.hardware?.length ? project.hardware : defaultHardware();
  project.hardware = items.flatMap((h): HardwareItem[] => {
    if (h.model !== undefined) {
      const m = models.get(h.model);
      models.delete(h.model);
      return m ? [{ ...h, ...m }] : h.price > 0 ? [{ ...h, qty: 0 }] : [];
    }
    return [h.rule ? { ...h, qty: rules[h.rule] } : h];
  });
  for (const [model, m] of models) project.hardware.push({ id: model, name: m.name, price: 0, qty: m.qty, model });
  return project.hardware;
}
