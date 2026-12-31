/**
 * Consulta periódica para mostrar los cambios sin recargar. Pregunta con la huella (ETag) de lo que ya se tiene: sin cambios, el servidor responde
 * 304 vacío; si cambió, el contenido nuevo viene en esa misma respuesta.
 *
 * El ritmo cuida los planes gratuitos. A Neon no lo despierta la cantidad de consultas sino que haya alguna cada menos de 5 minutos: espaciarlas
 * ahorra peticiones, pero lo que lo deja dormir es parar. Por eso se consulta solo con la página a la vista y se detiene tras un rato sin cambios
 * ni interacción. Sin DOM ni reloj propio: se prueba con uno simulado.
 */
export interface Ritmo {
  /** Espera entre consultas según el tiempo que lleva sin cambios: [hasta, espera], en ms y en orden. */
  tramos: [number, number][];
  /** Sin cambios ni interacción durante este tiempo, se detiene. */
  pausa: number;
}
export const RITMO_VISOR: Ritmo = { tramos: [[60_000, 2500], [180_000, 6000], [Infinity, 15_000]], pausa: 600_000 };
export const RITMO_PANEL: Ritmo = { tramos: [[60_000, 5000], [Infinity, 20_000]], pausa: 300_000 };
/** Tras un error: se duplica desde 5 s hasta 1 minuto. */
const ERROR_MIN = 5000, ERROR_MAX = 60_000;
/** Ni al volver muchas veces a la pestaña se consulta más seguido que esto. */
const MINIMO = 1000;
/** Una petición colgada no puede dejar el visor mudo. */
const PACIENCIA = 25_000;

/** `vivo`: consultando · `error`: reintentando · `pausa`: detenido, se reanuda al tocar · `oculta`: la página no se ve · `fin`: ya no hay acceso (`motivo` = código HTTP). */
export type Estado = 'vivo' | 'error' | 'pausa' | 'oculta' | 'fin';

export interface Reloj { ahora(): number; en(ms: number, f: () => void): unknown; quitar(id: unknown): void }
export const DEL_SISTEMA: Reloj = { ahora: () => performance.now(), en: (ms, f) => setTimeout(f, ms), quitar: (id) => clearTimeout(id as ReturnType<typeof setTimeout>) };

export interface Opciones<T> {
  pedir: (huella: string, senal: AbortSignal) => Promise<Response>;
  /** Llega solo lo nuevo y en orden. */
  aplicar: (datos: T, r: Response) => void;
  alEstado?: (e: Estado, motivo?: number) => void;
  ritmo?: Ritmo;
  reloj?: Reloj;
}

export class EnVivo<T> {
  estado: Estado = 'oculta';
  private ritmo: Ritmo; private reloj: Reloj;
  private espera: unknown = null;
  /** Cada consulta tiene su turno: una respuesta de un turno anterior se descarta, llegue cuando llegue. */
  private turno = 0;
  private corte: AbortController | null = null;
  private ultimaConsulta = -Infinity; private ultimoCambio = 0; private ultimaMano = 0;
  private errores = 0;

  constructor(private huella: string, private o: Opciones<T>) { this.ritmo = o.ritmo ?? RITMO_VISOR; this.reloj = o.reloj ?? DEL_SISTEMA; }

  /** La página está a la vista: al abrirla, al volver a ella y al reanudar. */
  ver() {
    if (this.estado !== 'oculta' && this.estado !== 'pausa') return;
    this.ultimoCambio = this.ultimaMano = this.reloj.ahora();
    this.errores = 0;
    this.poner('vivo');
    this.programar(0);
  }
  /** La página dejó de verse. */
  ocultar() { if (this.estado !== 'fin') { this.soltar(); this.poner('oculta'); } }
  /** La persona tocó la página: aplaza la pausa, y si ya estaba en pausa o esperando tras un error, consulta de nuevo. */
  tocar() {
    this.ultimaMano = this.reloj.ahora();
    if (this.estado === 'pausa') this.ver();
    else if (this.estado === 'error' && !this.corte && this.ultimaMano - this.ultimaConsulta >= ERROR_MIN) this.programar(0);
  }
  /** Lo que se tiene acaba de cambiar por otra vía: la respuesta que venga en camino ya es vieja. */
  descartar() { if (this.corte) { this.soltar(); this.programar(0); } }
  /** Ya se tiene lo que el servidor guardó con esta huella (lo mandó esta misma página): no hace falta traerlo. */
  tengo(huella: string) { this.huella = huella; this.ultimoCambio = this.reloj.ahora(); this.descartar(); }
  /** Termina para siempre (se cerró la sesión de la página). */
  terminar(motivo?: number) { this.soltar(); this.poner('fin', motivo); }

  private poner(e: Estado, motivo?: number) { if (e !== this.estado) { this.estado = e; this.o.alEstado?.(e, motivo); } }
  private soltar() { this.turno++; this.reloj.quitar(this.espera); this.corte?.abort(); this.corte = null; }
  private programar(ms: number) {
    this.reloj.quitar(this.espera);
    this.espera = this.reloj.en(Math.max(ms, this.ultimaConsulta + MINIMO - this.reloj.ahora(), 0), () => void this.consultar());
  }

  private async consultar() {
    const inicio = this.reloj.ahora();
    if (inicio - Math.max(this.ultimoCambio, this.ultimaMano) >= this.ritmo.pausa) { this.soltar(); this.poner('pausa'); return; }
    const turno = ++this.turno, corte = this.corte = new AbortController(), limite = this.reloj.en(PACIENCIA, () => corte.abort());
    this.ultimaConsulta = inicio;
    let espera = 0;
    try {
      const r = await this.o.pedir(this.huella, corte.signal);
      if (turno !== this.turno) return;
      if ([401, 403, 404].includes(r.status)) { this.terminar(r.status); return; }
      if (r.status !== 200 && r.status !== 304) {
        const pide = Number(r.headers.get('retry-after'));
        throw Object.assign(new Error(), { pide: pide > 0 ? pide * 1000 : 0 });
      }
      const huella = r.headers.get('etag') ?? '';
      if (r.status === 200 && (!huella || huella !== this.huella)) {
        const datos = await r.json() as T;
        if (turno !== this.turno) return;
        this.o.aplicar(datos, r);
        this.huella = huella; // después: si no se pudo aplicar, se vuelve a pedir
        this.ultimoCambio = this.reloj.ahora();
        // un proyecto pesado o un teléfono lento marcan su propio ritmo
        espera = 3 * (this.reloj.ahora() - inicio);
      }
      this.errores = 0;
      this.poner('vivo');
      const quieto = this.reloj.ahora() - this.ultimoCambio;
      espera = Math.max(espera, this.ritmo.tramos.find(([hasta]) => quieto < hasta)![1]);
    } catch (e) {
      if (turno !== this.turno) return;
      espera = Math.max(Math.min(ERROR_MAX, ERROR_MIN * 2 ** this.errores++), (e as { pide?: number }).pide ?? 0);
      this.poner('error');
    } finally {
      this.reloj.quitar(limite);
      if (turno === this.turno) this.corte = null;
    }
    this.programar(espera);
  }
}

/** Conecta la consulta con la página: visibilidad, vuelta de la conexión y cualquier gesto de la persona. Devuelve cómo terminarla. */
export function atender<T>(v: EnVivo<T>): () => void {
  const mirar = () => (document.visibilityState === 'visible' ? v.ver() : v.ocultar()), fin = new AbortController(), o = { passive: true, capture: true, signal: fin.signal };
  document.addEventListener('visibilitychange', mirar, o);
  for (const t of ['online', 'pointerdown', 'keydown', 'wheel', 'touchmove']) window.addEventListener(t, () => v.tocar(), o);
  mirar();
  return () => { fin.abort(); v.terminar(); };
}
