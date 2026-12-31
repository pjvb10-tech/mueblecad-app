import type { Comentario, Conversacion } from '../servidor/comentarios';

export const quien = (c: Pick<Comentario, 'papel' | 'nombre' | 'mio'>) => (c.papel === 'agente' ? `Tu agente${c.nombre ? ` (${c.nombre})` : ''}` : c.papel === 'dueno' ? (c.mio ? 'Tú' : 'Dueño del proyecto') : c.nombre || 'Alguien');

/** Cuántos mensajes nuevos de otras personas hay entre dos versiones, y el nombre si son de una sola. */
export function novedades(antes: Conversacion, ahora: Conversacion): { n: number; de: string } {
  const todos = (c: Conversacion) => c.hilos.flatMap((h): Comentario[] => [h, ...h.respuestas]), vistos = new Set(todos(antes).map((c) => c.id));
  const l = todos(ahora).filter((c) => !vistos.has(c.id) && !c.mio && c.texto), nombres = new Set(l.map(quien));
  return { n: l.length, de: nombres.size === 1 ? [...nombres][0] : '' };
}
