import type { Project } from '../../src/core/types';
import { aplicarParche, copiar, diferencia, firma, fusionar, vacio, type Parche } from '../parche';
import { DEL_SISTEMA, type Reloj } from './envivo';

/**
 * Lo que se está editando y su guardado. La pantalla cambia al instante; los cambios seguidos se juntan y se mandan como una sola diferencia
 * contra la última revisión conocida. Si otro guardó entretanto, se juntan los dos trabajos, y lo que chocó lo decide la persona.
 * Sin DOM, con reloj y servidor intercambiables: se prueba solo.
 */
export type Guardado = 'guardado' | 'pendiente' | 'guardando' | 'desconectado' | 'conflicto' | 'rechazado' | 'sesion' | 'fin';
export interface Leido { proyecto: Project; revision: number; huella: string }
export interface Respuesta { estado: number; revision?: number; huella?: string; error?: string }
export interface Servicio {
  leer(): Promise<Leido>;
  /** Lanza si no hay conexión. `ultimo`: la página se está yendo. */
  guardar(d: { revision: number; cambios: Parche }, ultimo: boolean): Promise<Respuesta>;
}
interface Paso { texto: string; atras: Parche; adelante: Parche }

/** Espera tras el último cambio, tope desde el primero sin guardar, y reintentos. */
export const ESPERA = 1200, TOPE = 8000, REINTENTO = 5000, REINTENTO_MAX = 60_000;
const PASOS = 100;
/** El orden en que quedaron las piezas no cambia lo que son. */
const normal = (p: Parche) => firma({ ...p, nuevas: p.nuevas && [...p.nuevas].sort((a, b) => (a.id < b.id ? -1 : 1)), quitadas: p.quitadas && [...p.quitadas].sort() });

export class Edicion {
  estado: Guardado = 'guardado';
  /** Explicación del último rechazo o lista de lo que chocó. */
  detalle = '';
  private base: Project; private revision: number; private huella: string;
  /** Nunca se modifica: cada cambio lo reemplaza. */
  proyecto: Project;
  private hechos: Paso[] = []; private rehacibles: Paso[] = [];
  private otro: Leido | null = null;
  private envio: Promise<void> | null = null;
  private espera: unknown = null; private desde = 0; private fallos = 0;
  private reloj: Reloj;

  constructor(l: Leido, private s: Servicio, private o: { /** `ajeno`: entró lo que guardó otro. */ alCambiar: (ajeno: boolean) => void; alEstado: () => void; alGuardar: (huella: string) => void; reloj?: Reloj }) {
    this.base = this.proyecto = l.proyecto; this.revision = l.revision; this.huella = l.huella;
    this.reloj = o.reloj ?? DEL_SISTEMA;
  }

  get pendiente() { return this.proyecto !== this.base; }
  get puedeDeshacer() { return this.hechos.at(-1)?.texto ?? null; }
  get puedeRehacer() { return this.rehacibles.at(-1)?.texto ?? null; }

  /** Hace un cambio sobre una copia. Si `f` lanza, no pasa nada. */
  hacer<T>(texto: string, f: (p: Project) => T): T {
    const p = copiar(this.proyecto), r = f(p), adelante = diferencia(this.proyecto, p);
    if (vacio(adelante)) return r;
    this.hechos.push({ texto, adelante, atras: diferencia(p, this.proyecto) });
    if (this.hechos.length > PASOS) this.hechos.shift();
    this.rehacibles = [];
    this.poner(p);
    return r;
  }
  /** Devuelve qué se deshizo; lanza si otro cambió después lo mismo. */
  deshacer(): string { return this.mover(this.hechos, this.rehacibles, 'atras', 'adelante', 'deshacer'); }
  rehacer(): string { return this.mover(this.rehacibles, this.hechos, 'adelante', 'atras', 'rehacer'); }
  private mover(de: Paso[], a: Paso[], ida: 'atras' | 'adelante', vuelta: 'atras' | 'adelante', verbo: string): string {
    const x = de.pop();
    if (!x) return '';
    const p = copiar(this.proyecto);
    let bien = false;
    try { aplicarParche(p, structuredClone(x[ida])); bien = normal(diferencia(p, this.proyecto)) === normal(x[vuelta]); } catch { /* ya no están esas piezas */ }
    if (!bien) throw new Error(`No se puede ${verbo} «${x.texto}»: eso cambió después desde otro lado.`);
    a.push(x);
    this.poner(p);
    return x.texto;
  }
  private poner(p: Project) {
    if (!this.pendiente) this.desde = this.reloj.ahora();
    this.proyecto = p;
    if (this.estado !== 'conflicto' && this.estado !== 'fin') {
      if (!this.envio) this.marcar('pendiente');
      this.programar(Math.max(0, Math.min(ESPERA, this.desde + TOPE - this.reloj.ahora())));
    }
    this.o.alCambiar(false);
  }

  private marcar(e: Guardado, detalle = '') { if (e !== this.estado || detalle !== this.detalle) { this.estado = e; this.detalle = detalle; this.o.alEstado(); } }
  private programar(ms: number) { this.reloj.quitar(this.espera); this.espera = this.reloj.en(ms, () => void this.guardar()); }

  /** Guarda ahora lo que falte. `ultimo`: la página se va y no habrá quien reciba la respuesta. */
  guardar(ultimo = false): Promise<void> {
    if (this.estado === 'conflicto' || this.estado === 'fin') return Promise.resolve();
    return this.envio ??= this.enviar(ultimo).finally(() => {
      this.envio = null;
      // lo que se cambió mientras viajaba sale en el siguiente envío
      if (this.pendiente && this.estado === 'guardando') { this.marcar('pendiente'); this.desde = this.reloj.ahora(); this.programar(ESPERA); }
    });
  }
  private async enviar(ultimo: boolean): Promise<void> {
    this.reloj.quitar(this.espera);
    const foto = this.proyecto, cambios = diferencia(this.base, foto);
    if (vacio(cambios)) { this.base = foto; this.marcar('guardado'); return; }
    this.marcar('guardando');
    let r: Respuesta;
    try { r = await this.s.guardar({ revision: this.revision, cambios }, ultimo); } catch { this.reintentar(); return; }
    if (r.estado >= 200 && r.estado < 300) {
      this.base = foto; this.revision = r.revision!; this.huella = r.huella ?? '';
      this.fallos = 0;
      if (this.huella) this.o.alGuardar(this.huella);
      if (!this.pendiente) this.marcar('guardado');
    } else if (r.estado === 409) { if (!await this.traer()) this.reintentar(); }
    else if (r.estado === 401 || r.estado === 403) this.marcar('sesion');
    else if (r.estado === 404) this.marcar('fin', 'Este proyecto ya no está en tu cuenta.');
    else if (r.estado === 429 || r.estado >= 500) this.reintentar();
    else this.marcar('rechazado', r.error ?? 'No se pudo guardar este cambio.');
  }
  private reintentar() { this.marcar('desconectado'); this.programar(Math.min(REINTENTO_MAX, REINTENTO * 2 ** this.fallos++)); }

  /** El proyecto guardado cambió. Devuelve si hay algo que mostrar, o sea, si lo cambió otro. */
  async llegar(huella: string): Promise<boolean> {
    await this.envio;
    if (this.estado === 'fin' || (huella && huella === this.huella)) return false;
    return this.traer();
  }
  /** Lee lo guardado y lo junta con lo que falta guardar. Falso si no se pudo leer. */
  private async traer(): Promise<boolean> {
    let l: Leido;
    try { l = await this.s.leer(); } catch { return false; }
    // un cambio propio cuya respuesta se perdió llega aquí como si fuera ajeno: al ser igual, no choca
    if (l.revision === this.revision && !this.otro) return true;
    this.otro = l;
    this.juntar();
    return true;
  }
  private juntar(elegir?: 'mio' | 'otro') {
    const l = this.otro!, f = fusionar(this.base, this.proyecto, l.proyecto, elegir === 'mio');
    if (f.choques.length && !elegir) { this.marcar('conflicto', f.choques.join(', ')); return; }
    this.otro = null;
    this.base = l.proyecto; this.revision = l.revision; this.huella = l.huella;
    this.proyecto = vacio(diferencia(this.base, f.proyecto)) ? this.base : f.proyecto;
    this.fallos = 0;
    this.desde = this.reloj.ahora();
    if (this.pendiente) { this.marcar('pendiente'); this.programar(ESPERA); } else this.marcar('guardado');
    this.o.alCambiar(true);
  }
  /** Resuelve el choque: con lo propio encima de lo que guardó el otro, o quedándose con lo del otro en lo que chocó. */
  resolver(con: 'mio' | 'otro') { if (this.otro) this.juntar(con); }
  /** Suelta lo que el servidor no aceptó y vuelve a lo último guardado. */
  descartar() {
    if (this.envio || this.estado === 'conflicto') return;
    this.proyecto = this.base; this.hechos = []; this.rehacibles = [];
    this.marcar('guardado');
    this.o.alCambiar(false);
  }
}
