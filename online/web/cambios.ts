import type { Publico } from '../publico';
import type { Part } from '../../src/core/types';

/** Qué cambió entre dos versiones recibidas. Se calcula aquí con lo que el visitante ya ve: el servidor no cuenta nada más. Sin DOM: se prueba solo. */
export interface Cambios { nuevas: Part[]; cambiadas: Part[]; quitadas: Part[]; /** Otras partes visibles que cambiaron, en palabras. */ otras: string[] }

/** Las mallas importadas se comparan por su resumen, no por sus miles de vértices. */
const firma = (p: Part) => JSON.stringify(p.mesh ? { ...p, mesh: { ...p.mesh, positions: '', indices: '' } } : p);

export function comparar(antes: Publico, ahora: Publico): Cambios {
  const viejas = new Map(antes.piezas.map((p) => [p.id, p])), ids = new Set(ahora.piezas.map((p) => p.id));
  const igual = (...claves: (keyof Publico)[]) => claves.every((k) => JSON.stringify(antes[k]) === JSON.stringify(ahora[k]));
  return {
    nuevas: ahora.piezas.filter((p) => !viejas.has(p.id)),
    cambiadas: ahora.piezas.filter((p) => viejas.has(p.id) && firma(viejas.get(p.id)!) !== firma(p)),
    quitadas: antes.piezas.filter((p) => !ids.has(p.id)),
    // la lista de materiales trae solo los que se usan: que entre o salga uno con sus piezas no es un cambio aparte
    otras: [
      igual('nombre') ? '' : 'el nombre', igual('plano', 'espacio') ? '' : 'el espacio', igual('acabados', 'catalogo') ? '' : 'los acabados',
      ahora.materiales.some((m) => { const v = antes.materiales.find((x) => x.id === m.id); return v && JSON.stringify(v) !== JSON.stringify(m); }) ? 'los materiales' : '', igual('notas') ? '' : 'las notas',
    ].filter(Boolean),
  };
}
export const hayCambios = (c: Cambios) => !!(c.nuevas.length || c.cambiadas.length || c.quitadas.length || c.otras.length);

const unir = (l: string[]) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} y ${l.at(-1)}`);
/** Aviso breve. `agente`: el servidor confirmó, y solo a quien es dueño, que el cambio lo hizo su agente. */
export function resumir(c: Cambios, agente: boolean): string {
  let conNombre = false; // «3 piezas» la primera vez; después basta el número
  const n = (l: Part[]) => { const t = l.length.toLocaleString('es'); if (conNombre) return t; conNombre = true; return `${t} ${l.length === 1 ? 'pieza' : 'piezas'}`; };
  const acciones = ([[c.nuevas, 'agregó', 'agregaron'], [c.cambiadas, 'modificó', 'modificaron'], [c.quitadas, 'quitó', 'quitaron']] as const)
    .filter(([l]) => l.length).map(([l, uno, varios]) => (agente ? `${uno} ${n(l)}` : `se ${l.length === 1 ? uno : varios} ${n(l)}`));
  const todas = [...c.nuevas, ...c.cambiadas, ...c.quitadas], muebles = new Set(todas.map((p) => p.group));
  if (acciones.length && muebles.size === 1 && todas[0].group) acciones[acciones.length - 1] += ` en «${todas[0].group}»`;
  if (c.otras.length) acciones.push(agente ? `cambió ${unir(c.otras)}` : `${c.otras.length > 1 || /^los|^las/.test(c.otras[0]) ? 'cambiaron' : 'cambió'} ${unir(c.otras)}`);
  if (!acciones.length) return agente ? 'Tu agente hizo un cambio que no se ve aquí' : '';
  const frase = unir(acciones);
  return agente ? `Tu agente ${frase}` : frase[0].toUpperCase() + frase.slice(1);
}
