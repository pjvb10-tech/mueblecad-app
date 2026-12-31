import * as THREE from 'three';
import { WebGLPathTracer } from 'three-gpu-pathtracer';
import type { PhotoScene } from './photoScene';

/**
 * Cálculo de la imagen realista en la GPU (three-gpu-pathtracer), en su propio lienzo y contexto. En la aplicación corre en un proceso aparte
 * (photoChild.ts, electron/foto.cjs); en el navegador, en la misma página. Avanza por mosaicos y espera a que la GPU
 * termine cada uno: así la ventana responde y Windows no reinicia el controlador por una tarea demasiado larga. Con temporizadores y no
 * fotogramas, para que siga con la ventana tapada. Este módulo y la biblioteca se cargan solo al pedir la primera imagen.
 */

export interface TraceOpts { canvas: HTMLCanvasElement; width: number; height: number; samples: number; /** Multiplica la exposición, que se calcula sola. */ power: number; signal: AbortSignal; onProgress(p: TraceProgress): void }
export interface TraceProgress { phase: 'preparar' | 'compilar' | 'calcular'; done: number; samples: number; secondsLeft?: number }
export interface TraceResult { gpu: string; prepareMs: number; traceMs: number; samples: number; tileMsMax: number; exposure: number }
/** `reintentar`: el problema es del motor gráfico; con otro podría funcionar. */
export class TraceError extends Error { constructor(message: string, readonly reintentar: boolean) { super(message); this.name = 'TraceError'; } }

const wait = (ms = 0) => new Promise<void>((r) => setTimeout(r, ms));
/** Cede el turno a la ventana. Tapada o minimizada, sus temporizadores se frenan a uno por segundo; los mensajes no. */
const breathe = () => (document.hidden ? new Promise<void>((r) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); }) : wait());
/** Duración que se busca por mosaico: corta para que la ventana responda, y muy por debajo de los 2 s en que Windows da la GPU por colgada. */
const TILE_MS = 90;
const SOFTWARE = /swiftshader|llvmpipe|software|basic render/i;

function gpuName(gl: WebGL2RenderingContext): string {
  const x = gl.getExtension('WEBGL_debug_renderer_info');
  return String(gl.getParameter(x ? x.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
}

/** Traza hasta `samples` pasadas o hasta que se detenga (lo calculado queda en el lienzo). Siempre suelta la GPU al terminar. */
export async function trace(ps: PhotoScene, o: TraceOpts): Promise<TraceResult> {
  const lost = { yes: false }, onLost = (e: Event) => { e.preventDefault(); lost.yes = true; };
  const noGpu = 'Este equipo no puede calcular imágenes realistas: hace falta una tarjeta gráfica con WebGL 2 y su controlador al día. Puedes usar «Exportar vista».';
  const full = 'La tarjeta gráfica no alcanzó para esta imagen. Prueba con un tamaño menor, o mira un solo mueble con «Abrir y desarmar», y repite.';
  // se dibuja en un lienzo propio y se copia al visible: al soltar la GPU, la imagen queda
  const work = document.createElement('canvas');
  work.width = o.width; work.height = o.height;
  work.addEventListener('webglcontextlost', onLost);
  let renderer: THREE.WebGLRenderer;
  try { renderer = new THREE.WebGLRenderer({ canvas: work, antialias: false, alpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' }); } catch { throw new TraceError(noGpu, true); }
  const gl = renderer.getContext() as WebGL2RenderingContext, t0 = performance.now();
  let shaderError = '';
  renderer.debug.onShaderError = (g, program) => { shaderError = g.getProgramInfoLog(program) || 'sin detalle'; };
  const check = () => {
    if (lost.yes || gl.isContextLost() || gl.getError() === gl.OUT_OF_MEMORY) throw new TraceError(full, true);
    if (shaderError) { console.error('Imagen realista:', shaderError); throw new TraceError(noGpu, true); }
  };
  try {
    const gpu = gpuName(gl);
    if (SOFTWARE.test(gpu) || !gl.getExtension('EXT_color_buffer_float') || !gl.getExtension('OES_texture_float_linear')) throw new TraceError(noGpu, true);
    if (Math.max(o.width, o.height) > renderer.capabilities.maxTextureSize) throw new TraceError(full, false);
    renderer.setPixelRatio(1);
    renderer.setSize(o.width, o.height, false);
    renderer.toneMapping = THREE.NeutralToneMapping; // conserva los colores de los materiales mejor que las curvas de cine
    o.onProgress({ phase: 'preparar', done: 0, samples: 0 });
    await wait(30); // que se vea el aviso antes del trabajo que bloquea
    o.signal.throwIfAborted();

    const tracer = new WebGLPathTracer(renderer);
    Object.assign(tracer, { renderDelay: 0, minSamples: 0, fadeDuration: 0, rasterizeScene: false, renderToCanvas: false, bounces: 6, transmissiveBounces: 8, filterGlossyFactor: 0.5 });
    const maps = new Set<unknown>();
    ps.scene.traverse((x) => { const m = (x as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined; if (m?.map) maps.add(m.map.source); });
    tracer.textureSize.setScalar(maps.size <= 8 ? 2048 : maps.size <= 40 ? 1024 : 512);
    const grid = (px: number) => tracer.tiles.set(Math.max(1, Math.ceil(o.width / px)), Math.max(1, Math.ceil(o.height / px)));
    let side = 192;
    grid(side);
    tracer.setScene(ps.scene, ps.camera);
    check();
    /** Espera a que la GPU termine lo pedido, sin bloquear la ventana. */
    const settle = async () => {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!sync) return check();
      gl.flush();
      for (;;) {
        const s = gl.clientWaitSync(sync, 0, 0);
        if (s === gl.ALREADY_SIGNALED || s === gl.CONDITION_SATISFIED) break;
        if (s === gl.WAIT_FAILED || lost.yes) break;
        await breathe();
      }
      gl.deleteSync(sync);
      check();
    };
    /** Mira la primera pasada: comprueba que la GPU dibujó de verdad y ajusta la exposición. */
    const firstLook = () => {
      const bg = ps.scene.background as THREE.Color, px = new Float32Array(4), ray = new THREE.Raycaster(), lum: number[] = [], n = 7;
      let hits = 0, blank = 0;
      for (let i = 1; i <= n; i++) for (let j = 1; j <= n; j++) {
        ray.setFromCamera(new THREE.Vector2((2 * i) / (n + 1) - 1, (2 * j) / (n + 1) - 1), ps.camera);
        if (!ray.intersectObject(ps.scene, true).length) continue;
        renderer.readRenderTargetPixels(tracer.target, Math.floor((o.width * i) / (n + 1)), Math.floor((o.height * j) / (n + 1)), 1, 1, px);
        hits++;
        const same = Math.abs(px[0] - bg.r) + Math.abs(px[1] - bg.g) + Math.abs(px[2] - bg.b) < 1e-3;
        if (px[3] < 0.5 || same || !Number.isFinite(px[0] + px[1] + px[2])) blank++;
        else lum.push(0.2126 * px[0] + 0.7152 * px[1] + 0.0722 * px[2]);
      }
      if (hits >= 3 && blank > hits * 0.7) throw new TraceError('El controlador de la tarjeta gráfica no pudo calcular la imagen. Actualízalo y vuelve a intentarlo.', true);
      lum.sort((a, b) => a - b);
      const mid = lum.length ? lum[Math.floor(lum.length * 0.6)] : 0.5;
      return Math.min(5, Math.max(0.08, 0.5 / Math.max(0.01, mid))) * o.power;
    };
    const g2 = o.canvas.getContext('2d');
    const show = () => {
      tracer.renderToCanvas = tracer.pausePathTracing = true;
      tracer.renderSample();
      tracer.renderToCanvas = tracer.pausePathTracing = false;
      g2?.drawImage(work, 0, 0);
    };
    // la primera llamada compila el programa de la GPU (en segundo plano): puede tardar bastante la primera vez
    tracer.renderSample();
    o.onProgress({ phase: 'compilar', done: 0, samples: 0 });
    while (tracer.isCompiling) { await wait(20); if (lost.yes) check(); if (o.signal.aborted) throw new DOMException('cancelado', 'AbortError'); }
    check();

    let looked = false;
    let started = 0, prepareMs = 0, shown = 0, tileMsMax = 0, tiles = 0, spent = 0;
    while (Math.floor(tracer.samples + 1e-6) < o.samples && !o.signal.aborted) {
      const t = performance.now();
      tracer.renderSample();
      await settle();
      const now = performance.now(), took = now - t;
      if (!started) { started = now; prepareMs = now - t0; continue; } // el primer mosaico incluye preparativos del controlador
      tileMsMax = Math.max(tileMsMax, took);
      tiles++; spent += took;
      if (!looked && tracer.samples > 1 - 1e-6) {
        looked = true;
        renderer.toneMappingExposure = firstLook();
        // el fondo es el color elegido, no algo iluminado: se compensa la exposición. Se empieza de nuevo, sin recompilar
        ps.scene.backgroundIntensity = 1 / renderer.toneMappingExposure;
        tracer.updateEnvironment();
        started = performance.now();
        tiles = spent = 0;
        continue;
      }
      const whole = Math.abs(tracer.samples - Math.round(tracer.samples)) < 1e-6;
      if (whole && tiles >= 4) { // entre pasadas se puede cambiar el tamaño de los mosaicos sin dejar huecos
        const next = Math.round(Math.min(1024, Math.max(48, side * Math.min(2, Math.max(0.4, Math.sqrt(TILE_MS / (spent / tiles)))))));
        if (Math.abs(next - side) > side * 0.15) { side = next; grid(side); }
        tiles = spent = 0;
      }
      if (now - shown > 400 && looked) {
        shown = now;
        show();
        const done = tracer.samples, rate = (now - started) / Math.max(0.01, done);
        o.onProgress({ phase: 'calcular', done, samples: o.samples, secondsLeft: done >= 0.5 ? ((o.samples - done) * rate) / 1000 : undefined });
      }
      await breathe();
    }
    const samples = Math.floor(tracer.samples + 1e-6);
    if (samples < 1 || !looked) throw new DOMException('cancelado', 'AbortError');
    show();
    check();
    return { gpu, prepareMs, traceMs: performance.now() - started, samples, tileMsMax, exposure: renderer.toneMappingExposure };
  } finally {
    // la biblioteca (0.0.23) falla en su propio dispose(); perder el contexto libera de una vez todo lo que creó
    work.removeEventListener('webglcontextlost', onLost);
    renderer.dispose();
    renderer.forceContextLoss();
    work.width = work.height = 1;
  }
}
