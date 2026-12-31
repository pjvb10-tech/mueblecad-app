import { dialogClosed } from './dialogClose';
import { download } from './exporters';
import type { PhotoJob, PhotoMsg } from './photoChild';
import { buildPhotoScene, packScene, texturesReady, type Light, type PhotoOpts, type Walls } from './photoScene';
import type { TraceProgress, TraceResult } from './photoTracer';
import type { Viewer } from './viewer';

/** Diálogo «Imagen realista»: calcula en este equipo una foto de lo que muestra el visor y la guarda como PNG. No cambia ni guarda nada del proyecto. */

const QUALITY: Record<string, { label: string; samples: number }> = {
  borrador: { label: 'Borrador (para probar la luz)', samples: 40 },
  buena: { label: 'Buena', samples: 250 },
  alta: { label: 'Alta (menos grano, tarda más)', samples: 1000 },
};
const STYLE = `
  #photoDlg { width: min(1100px, 96vw); max-width: none; } #photoDlg .ph { display: grid; grid-template-columns: 1fr 250px; gap: 14px; }
  #photoDlg .phview { background: #e5e8ed; border-radius: 8px; display: grid; place-items: center; min-height: 320px; overflow: hidden; }
  #photoDlg canvas { max-width: 100%; max-height: 66vh; display: block; } #photoDlg .phopts { display: grid; gap: 9px; align-content: start; }
  #photoDlg .phopts label { display: grid; gap: 3px; } #photoDlg .phopts label.check { display: flex; align-items: center; gap: 6px; } #photoDlg .phopts label.check input { width: auto; }
  #photoDlg input[type=range] { width: 100%; padding: 0; } #photoDlg input[type=color] { padding: 2px; height: 32px; } #photoDlg progress { width: 100%; }
  #photoDlg .phmsg { min-height: 2.6em; font-size: 13px; color: var(--muted); margin: 6px 0 0; } #photoDlg .phmsg.err { color: var(--danger); }
  #photoDlg .actions { flex-wrap: wrap; } @media (max-width: 760px) { #photoDlg .ph { grid-template-columns: 1fr; } }
`;
interface PhotoBridge { calcular(j: PhotoJob): Promise<void>; detener(discard: boolean): Promise<void>; alAvisar(cb: (m: PhotoMsg) => void): void }
export const clock = (s: number) => (s < 60 ? `${Math.max(1, Math.round(s))} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`);

export function setupPhoto(ctx: { viewer: Viewer; name(): string; after: HTMLElement }): void {
  const open = document.createElement('button');
  open.id = 'photo';
  open.textContent = 'Imagen realista';
  open.title = 'Calcula una imagen con luz y sombras reales de lo que se ve ahora. Se hace en este equipo y no cambia el proyecto';
  ctx.after.after(open);

  let dlg: HTMLDialogElement | null = null, job: AbortController | null = null, discard = false, ready = false;
  // en la aplicación calcula un proceso aparte (electron/fotos.cjs); en el navegador, esta misma página
  const bridge = (window as unknown as { muebleApp?: { foto?: PhotoBridge } }).muebleApp?.foto;
  let hear: (m: PhotoMsg) => void = () => {};
  bridge?.alAvisar((m) => hear(m));
  const paint = async (bytes: Uint8Array, type: string, w: number, h: number) => {
    const img = await createImageBitmap(new Blob([bytes as BlobPart], { type }));
    $<HTMLCanvasElement>('canvas').getContext('2d')!.drawImage(img, 0, 0, w, h);
    img.close();
  };
  const remote = (job: PhotoJob, signal: AbortSignal, onProgress: (p: TraceProgress) => void) => new Promise<TraceResult>((resolve, reject) => {
    let over = false;
    hear = (m) => {
      if (over) return;
      if (m.tipo === 'avance') onProgress(m.p);
      else if (m.tipo === 'vista') void paint(m.jpeg, 'image/jpeg', job.width, job.height).catch(() => {});
      else if (m.tipo === 'fin') { over = true; paint(m.png, 'image/png', job.width, job.height).then(() => resolve(m.result), reject); }
      else if (m.tipo === 'error') { over = true; reject(m.cancelada ? new DOMException('cancelado', 'AbortError') : new Error(m.mensaje)); }
    };
    signal.addEventListener('abort', () => void bridge!.detener(discard));
    bridge!.calcular(job).catch((e: Error) => { over = true; reject(e); });
  });
  const $ = <T extends HTMLElement>(q: string) => dlg!.querySelector(q) as T;
  const value = (k: string) => $<HTMLInputElement | HTMLSelectElement>(`[name=${k}]`).value;
  const say = (t: string, err = false) => { $('.phmsg').textContent = t; $('.phmsg').classList.toggle('err', err); };

  function create() {
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.append(style);
    dlg = document.createElement('dialog');
    dlg.id = 'photoDlg';
    dlg.setAttribute('aria-labelledby', 'photoTitle');
    const sel = (name: string, label: string, opts: [string, string][], on: string) => `<label>${label}<select name="${name}">${opts.map(([v, t]) => `<option value="${v}"${v === on ? ' selected' : ''}>${t}</option>`).join('')}</select></label>`;
    dlg.innerHTML = `<h3 id="photoTitle">Imagen realista</h3><div class="ph"><div class="phview"><canvas width="960" height="600" role="img" aria-label="Imagen calculada"></canvas></div>
      <div class="phopts">
        ${sel('quality', 'Calidad', Object.entries(QUALITY).map(([k, q]) => [k, q.label]), 'borrador')}
        ${sel('width', 'Tamaño', [['960', 'Pequeña (960 px)'], ['1600', 'Mediana (1600 px)'], ['2400', 'Grande (2400 px)'], ['3840', 'Muy grande (3840 px)']], '960')}
        ${sel('light', 'Luz', [['estudio', 'Estudio (sombras suaves)'], ['dia', 'Sol de día'], ['tarde', 'Sol de tarde']], 'estudio')}
        <label>De dónde viene la luz<input type="range" name="angle" min="-180" max="180" step="5" value="-40" /></label>
        <label>Intensidad<input type="range" name="power" min="0.3" max="2.5" step="0.1" value="1" /></label>
        ${sel('walls', 'Muros', [['despejar', 'Quitar los que tapan'], ['todos', 'Mostrar todos'], ['ninguno', 'Sin muros']], 'despejar')}
        <label>Fondo<input type="color" name="background" value="#e9ecef" /></label>
        <label class="check"><input type="checkbox" name="floor" checked /> Suelo alrededor</label>
      </div></div>
      <progress max="1" value="0" hidden aria-label="Avance"></progress><p class="phmsg" role="status"></p>
      <div class="actions"><button type="button" class="phclose">Cerrar</button><button type="button" class="phsave" disabled>Guardar PNG</button><button type="button" class="phgo primary">Calcular</button></div>`;
    document.body.append(dlg);
    $('.phclose').onclick = () => dlg!.close();
    $('.phgo').onclick = () => { if (job) job.abort(); else void run(); };
    $('.phsave').onclick = () => $<HTMLCanvasElement>('canvas').toBlob((b) => {
      if (!b) return say('No se pudo guardar la imagen. Prueba con un tamaño menor.', true);
      const name = `${ctx.name().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 80) || 'MuebleCAD'}-realista.png`;
      download(name, b, 'image/png');
      say(`Guardada como ${name}.`);
    }, 'image/png');
  }

  async function run(): Promise<TraceResult | null> {
    const stop = (job = new AbortController()), fields = Array.from(dlg!.querySelectorAll<HTMLInputElement>('.phopts input, .phopts select')), bar = $<HTMLProgressElement>('progress');
    discard = ready = false;
    $<HTMLButtonElement>('.phsave').disabled = true;
    $('.phgo').textContent = 'Detener';
    for (const f of fields) f.disabled = true;
    bar.hidden = false;
    bar.removeAttribute('value');
    say('Preparando la escena…');
    ctx.viewer.hold = true;
    let ps: ReturnType<typeof buildPhotoScene> | null = null, result: TraceResult | null = null;
    try {
      const view = ctx.viewer.viewSize(), w = Number(value('width')), h = Math.max(200, Math.round((w * view.h) / view.w)), canvas = $<HTMLCanvasElement>('canvas');
      const o: PhotoOpts = { light: value('light') as Light, angle: Number(value('angle')), walls: value('walls') as Walls, background: value('background'), floor: $<HTMLInputElement>('[name=floor]').checked };
      ps = buildPhotoScene(ctx.viewer.photoStage(), o, w / h);
      await texturesReady(ps.scene);
      canvas.width = w; canvas.height = h;
      const samples = QUALITY[value('quality')].samples, power = Number(value('power'));
      const onProgress = (p: TraceProgress) => {
        if (p.phase === 'compilar') say('Preparando la tarjeta gráfica. La primera imagen puede tardar un minuto en empezar; las siguientes, menos.');
        if (p.phase !== 'calcular') return;
        bar.value = p.done / p.samples;
        say(`Calculando: ${Math.floor((100 * p.done) / p.samples)} %${p.secondsLeft === undefined ? '' : ` · quedan unos ${clock(p.secondsLeft)}`}. Puedes detener cuando te guste cómo se ve.`);
      };
      if (bridge) result = await remote({ doc: await packScene(ps), width: w, height: h, samples, power }, stop.signal, onProgress);
      else { const { trace } = await import('./photoTracer'); result = await trace(ps, { canvas, width: w, height: h, samples, power, signal: stop.signal, onProgress }); }
      ready = true;
      say(`${result.samples < samples ? 'Detenida' : 'Lista'} en ${clock((result.prepareMs + result.traceMs) / 1000)} (${w} × ${h} px).`);
      dlg!.dataset.result = JSON.stringify(result);
    } catch (e) {
      const cancelled = (e as Error).name === 'AbortError';
      say(cancelled ? 'Detenida antes de tener una imagen.' : (e as Error).message, !cancelled);
      if (!cancelled) console.error(e);
    } finally {
      ps?.dispose();
      job = null;
      bar.hidden = true;
      for (const f of fields) f.disabled = false;
      $('.phgo').textContent = 'Calcular';
      $<HTMLButtonElement>('.phsave').disabled = !ready;
      ctx.viewer.hold = dlg!.open;
      if (discard) say('');
    }
    return result;
  }

  open.onclick = () => {
    if (!dlg) create();
    if (dlg!.open) return;
    if (!ready) say('Se calcula lo que ves en el visor, con las puertas y cajones como los dejaste.');
    dlg!.showModal();
    void dialogClosed(dlg!).then(() => { discard = true; job?.abort(); if (!job) ctx.viewer.hold = false; });
  };
}
