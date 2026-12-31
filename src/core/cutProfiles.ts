import type { CutSettings, Project } from './types';
import { cutSettingsFor, defaultCutSettings, mergeCutSettings, setCutSettings, validateCutSettings } from './cutSettings';

/**
 * Perfiles de corte con nombre («Taller X») y medidas de plancha de referencia. Son del usuario, no del proyecto: se guardan en
 * <datos>/perfiles-corte.json (como las plantillas de muebles) y los comparten la app y el agente MCP.
 */
export interface CutProfile { name: string; settings: CutSettings; note?: string }
export interface SheetPreset { id: string; name: string; w: number; h: number }
export interface CutLibrary { version: 1; profiles: CutProfile[]; presets: SheetPreset[] }

export const PRESETS_NOTE = 'Valores de referencia: confirma la medida real con la tienda o el taller antes de cortar.';

/** Medidas de referencia (lado largo primero, por donde suele correr la veta). Se pueden editar. */
export function defaultPresets(): SheetPreset[] {
  return [
    { id: 'mel-2500', name: 'Melamina 1830 × 2500', w: 2500, h: 1830 },
    { id: 'mel-2440', name: 'Melamina 1830 × 2440', w: 2440, h: 1830 },
    { id: 'mel-1520', name: 'Melamina 1520 × 2440', w: 2440, h: 1520 },
    { id: 'ter-1220', name: 'Terciado 1220 × 2440', w: 2440, h: 1220 },
    { id: 'mdf-1830', name: 'MDF 1830 × 2440', w: 2440, h: 1830 },
    { id: 'mdf-1520', name: 'MDF 1520 × 2440', w: 2440, h: 1520 },
  ];
}

export function defaultLibrary(): CutLibrary {
  const example = mergeCutSettings(defaultCutSettings(), { kerf: 3, trim: { left: 10, right: 10, top: 10, bottom: 10 }, discountEdge: true });
  return { version: 1, profiles: [{ name: 'Referencia (confirmar con el taller)', settings: example, note: 'Ejemplo: sierra de 3 mm, refilado de 10 mm por lado y descuento de tapacanto de 0,45 mm.' }], presets: defaultPresets() };
}

const cleanName = (name: unknown) => (typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, 60) : '');
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Lee la biblioteca guardada tolerando datos viejos o dañados: lo que no es válido se descarta. `null` (nunca guardada) = la de ejemplo. */
export function parseLibrary(raw: unknown): CutLibrary {
  const r = raw as Partial<CutLibrary> | null;
  if (!r || typeof r !== 'object') return defaultLibrary();
  const out: CutLibrary = { version: 1, profiles: [], presets: [] };
  for (const p of Array.isArray(r.profiles) ? r.profiles : []) {
    const name = cleanName(p?.name);
    if (!name || out.profiles.some((x) => same(x.name, name)) || validateCutSettings(p.settings)) continue;
    out.profiles.push({ name, settings: mergeCutSettings(defaultCutSettings(), p.settings), ...(typeof p.note === 'string' && p.note ? { note: p.note.slice(0, 300) } : {}) });
  }
  if (Array.isArray(r.presets)) out.presets = r.presets.filter((p) => p && cleanName(p.name) && p.w > 0 && p.h > 0).map((p, i) => ({ id: String(p.id || `p${i}`), name: cleanName(p.name), w: Number(p.w), h: Number(p.h) }));
  else out.presets = defaultPresets();
  return out;
}

export const findProfile = (lib: CutLibrary, name: string): CutProfile => {
  const p = lib.profiles.find((x) => same(x.name, cleanName(name)));
  if (!p) throw new Error(`No existe el perfil de corte "${name}". Disponibles: ${lib.profiles.map((x) => x.name).join(', ') || '(ninguno)'}.`);
  return p;
};
const freeName = (lib: CutLibrary, name: string, except?: CutProfile): string => {
  const n = cleanName(name);
  if (!n) throw new Error('El perfil necesita un nombre.');
  if (lib.profiles.some((x) => x !== except && same(x.name, n))) throw new Error(`Ya existe un perfil llamado "${n}".`);
  return n;
};

export function createProfile(lib: CutLibrary, name: string, settings: CutSettings, note?: string): CutProfile {
  const err = validateCutSettings(settings);
  if (err) throw new Error(err);
  const p: CutProfile = { name: freeName(lib, name), settings: structuredClone(settings), ...(note ? { note } : {}) };
  lib.profiles.push(p);
  return p;
}
export function updateProfile(lib: CutLibrary, name: string, settings: CutSettings, note?: string): CutProfile {
  const err = validateCutSettings(settings);
  if (err) throw new Error(err);
  const p = findProfile(lib, name);
  p.settings = structuredClone(settings);
  if (note !== undefined) p.note = note;
  return p;
}
export function duplicateProfile(lib: CutLibrary, name: string, newName?: string): CutProfile {
  const p = findProfile(lib, name);
  let n = newName ?? `${p.name} copia`;
  if (newName === undefined) for (let i = 2; lib.profiles.some((x) => same(x.name, n)); i++) n = `${p.name} copia ${i}`;
  return createProfile(lib, n, p.settings, p.note);
}
export function renameProfile(lib: CutLibrary, name: string, newName: string): CutProfile {
  const p = findProfile(lib, name);
  p.name = freeName(lib, newName, p);
  return p;
}
export function deleteProfile(lib: CutLibrary, name: string): void {
  const p = findProfile(lib, name);
  lib.profiles = lib.profiles.filter((x) => x !== p);
}

/** Copia los valores del perfil al proyecto (o a un material). Cambiar o borrar el perfil después no altera los proyectos donde se aplicó. */
export function applyProfile(project: Project, profile: CutProfile, materialId?: string): void {
  setCutSettings(project, structuredClone(profile.settings), materialId);
  if (materialId === undefined) (project.cut ??= {}).profile = profile.name;
}

/** ¿El proyecto sigue igual al perfil aplicado, o se le cambió algo después? */
export function profileModified(project: Project, lib: CutLibrary): boolean {
  const p = lib.profiles.find((x) => x.name === project.cut?.profile);
  const flat = (s: CutSettings) => JSON.stringify(Object.keys(defaultCutSettings()).map((k) => { const v = s[k as keyof CutSettings]; return typeof v === 'object' ? Object.entries(v).sort() : v; }));
  return !!p && flat(p.settings) !== flat(cutSettingsFor(project));
}
