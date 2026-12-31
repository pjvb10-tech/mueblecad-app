import { unpackScene, type PhotoDoc } from './photoScene';
import { trace, TraceError, type TraceProgress, type TraceResult } from './photoTracer';

/** Página del proceso que calcula las imágenes realistas (foto.html, electron/foto.cjs): recibe la escena, avisa el avance y devuelve el PNG. */

export interface PhotoJob { doc: PhotoDoc; width: number; height: number; samples: number; power: number }
export type PhotoMsg = { tipo: 'lista' } | { tipo: 'avance'; p: TraceProgress } | { tipo: 'vista'; jpeg: Uint8Array } | { tipo: 'fin'; png: Uint8Array; result: TraceResult } | { tipo: 'error'; mensaje: string; reintentar: boolean; cancelada: boolean };
interface Bridge { avisar(m: PhotoMsg): void; alTrabajo(cb: (j: PhotoJob) => void): void; alDetener(cb: () => void): void }

const bridge = (window as unknown as { muebleFoto: Bridge }).muebleFoto;
let stop: AbortController | null = null;

const bytes = async (c: HTMLCanvasElement, type: string, quality?: number) => {
  const b = await new Promise<Blob | null>((r) => c.toBlob(r, type, quality));
  if (!b) throw new Error('No se pudo crear la imagen. Prueba con un tamaño menor.');
  return new Uint8Array(await b.arrayBuffer());
};

bridge.alDetener(() => stop?.abort());
bridge.alTrabajo(async (j) => {
  const mine = (stop = new AbortController()), canvas = document.createElement('canvas');
  canvas.width = j.width; canvas.height = j.height;
  let seen = 0, sending = false, ps: Awaited<ReturnType<typeof unpackScene>> | null = null;
  try {
    ps = await unpackScene(j.doc);
    const result = await trace(ps, {
      canvas, width: j.width, height: j.height, samples: j.samples, power: j.power, signal: mine.signal,
      onProgress: (p) => {
        bridge.avisar({ tipo: 'avance', p });
        if (p.phase !== 'calcular' || sending || performance.now() - seen < 1200) return;
        seen = performance.now();
        sending = true;
        const k = Math.min(1, 1200 / j.width), small = document.createElement('canvas');
        small.width = Math.round(j.width * k); small.height = Math.round(j.height * k);
        small.getContext('2d')!.drawImage(canvas, 0, 0, small.width, small.height);
        void bytes(small, 'image/jpeg', 0.85).then((jpeg) => bridge.avisar({ tipo: 'vista', jpeg }), () => {}).finally(() => { sending = false; });
      },
    });
    bridge.avisar({ tipo: 'fin', png: await bytes(canvas, 'image/png'), result });
  } catch (e) {
    bridge.avisar({ tipo: 'error', mensaje: (e as Error).message, reintentar: e instanceof TraceError && e.reintentar, cancelada: (e as Error).name === 'AbortError' });
  } finally { ps?.dispose(); }
});
bridge.avisar({ tipo: 'lista' });
