import type { BoxScan } from '../core/formats/boxes';
import type { FormatId, FormatKind } from '../core/formats/detect';
import type { DrawingReadOptions, DrawingReadResult, Export2D, Export3D, Export3DOptions, OutFile } from '../core/formats/engine';
import type { ImportMeshOptions, ImportMeshResult } from '../core/meshImport';
import type { Drawing, Material, Part, Project } from '../core/types';

/** Acceso a los lectores de formatos desde la ventana. El worker se crea al primer uso y se cierra al terminar (así devuelve la memoria). */

export interface ModelInfo { objects: number; triangles: number; box: [number, number, number]; toMm?: number; up?: 'x' | 'y' | 'z'; avisos: string[]; colors: number; sets: number; tooBig: boolean }
export interface OpenResult { format: FormatId; kind: FormatKind; label: string; model?: ModelInfo }
export interface FormatApi {
  open(data: Uint8Array, name: string): Promise<OpenResult>;
  parts(opts: ImportMeshOptions, materials: Material[]): Promise<{ result: ImportMeshResult; boxes: number }>;
  drawing(opts: DrawingReadOptions): Promise<DrawingReadResult>;
  dwgToDxf(data: Uint8Array): Promise<string>;
  scan(parts: Part[], materials: Material[]): Promise<BoxScan>;
  export3d(project: Project, format: Export3D, base: string, opts: Export3DOptions): Promise<{ files: OutFile[]; warnings: string[]; count: number }>;
  exportDrawing(d: Drawing | Drawing[], format: Export2D, base: string, version?: string): Promise<OutFile>;
}
export class Cancelled extends Error { constructor() { super('Cancelado.'); } }

export interface FormatSession extends FormatApi { close(): void }

export function openFormats(): FormatSession {
  const worker = new Worker(new URL('./formatsWorker.ts', import.meta.url), { type: 'module' });
  const pending = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>();
  let n = 0, dead: Error | null = null;
  const stop = (e: Error): void => { dead ??= e; worker.terminate(); for (const p of pending.values()) p.fail(e); pending.clear(); };
  worker.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; value?: unknown; error?: string }>) => {
    const p = pending.get(ev.data.id);
    pending.delete(ev.data.id);
    if (ev.data.ok) p?.ok(ev.data.value); else p?.fail(new Error(ev.data.error));
  };
  worker.onerror = (ev) => stop(new Error(`No se pudo cargar el lector de formatos${ev.message ? `: ${ev.message}` : ''}.`));
  const call = (op: keyof FormatApi) => (...args: unknown[]): Promise<never> => new Promise((ok, fail) => {
    if (dead) { fail(dead); return; }
    const id = ++n;
    pending.set(id, { ok: ok as (v: unknown) => void, fail });
    worker.postMessage({ id, op, args });
  });
  return { open: call('open'), parts: call('parts'), drawing: call('drawing'), dwgToDxf: call('dwgToDxf'), scan: call('scan'), export3d: call('export3d'), exportDrawing: call('exportDrawing'), close: () => stop(new Cancelled()) };
}

/** Ejecuta un trabajo con un worker propio y una ventana de espera con «Cancelar». */
export async function withFormats<T>(label: string, job: (s: FormatSession) => Promise<T>): Promise<T> {
  const s = openFormats(), done = busy(label, () => s.close());
  try { return await job(s); } finally { done(); s.close(); }
}

/** Ventana de espera (aparece solo si el trabajo tarda). Devuelve la función que la cierra. */
export function busy(label: string, cancel: () => void): () => void {
  const dlg = document.createElement('dialog');
  dlg.dataset.live = '1';
  const p = document.createElement('p'), b = document.createElement('button'), bar = document.createElement('progress');
  p.textContent = label; p.setAttribute('role', 'status'); bar.style.width = '100%'; b.textContent = 'Cancelar'; b.type = 'button'; b.style.marginTop = '12px';
  b.onclick = cancel;
  dlg.append(p, bar, b);
  dlg.oncancel = (e) => { e.preventDefault(); cancel(); };
  document.body.append(dlg);
  const t = setTimeout(() => dlg.showModal(), 250);
  return () => { clearTimeout(t); if (dlg.isConnected) { dlg.close(); dlg.remove(); } };
}
