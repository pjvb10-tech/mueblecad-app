/** Actualizaciones del programa instalado (electron/actualizar.cjs): avisa, y solo descarga o instala cuando la persona lo pide. En el navegador no existe. */

export interface UpdateState {
  fase: 'desactivada' | 'quieta' | 'buscando' | 'al-dia' | 'disponible' | 'descargando' | 'lista' | 'instalando' | 'error';
  version: string; nueva?: string; fecha?: string; notas?: string; bytes?: number; avance?: number; mensaje?: string;
}
interface Bridge {
  estado(): Promise<UpdateState & { automaticas: boolean }>; buscar(): Promise<UpdateState>; descargar(): Promise<UpdateState>; agentes(): Promise<number>;
  instalar(): Promise<UpdateState>; automaticas(on: boolean): Promise<boolean>; alCambiar(cb: (s: UpdateState) => void): void;
}

const mb = (n = 0) => `${Math.round(n / 1048576)} MB`;
/** Lo que se lee en cada momento y la acción que se ofrece. */
export function describe(s: UpdateState, agents = 0): { text: string; action: { label: string; do: 'buscar' | 'descargar' | 'instalar' } | null } {
  const v = `versión ${s.nueva}${s.fecha ? ` (${s.fecha.split('-').reverse().join('-')})` : ''}`;
  switch (s.fase) {
    case 'buscando': return { text: 'Buscando actualizaciones…', action: null };
    case 'al-dia': return { text: `Tienes la última versión (${s.version}).`, action: { label: 'Buscar otra vez', do: 'buscar' } };
    case 'disponible': return { text: `Hay una actualización: ${v}. Son ${mb(s.bytes)}. Puedes seguir trabajando mientras se descarga.`, action: { label: 'Descargar', do: 'descargar' } };
    case 'descargando': return { text: `Descargando la ${v}: ${Math.round((s.avance ?? 0) * 100)} %.`, action: null };
    case 'lista': return {
      text: `La ${v} está descargada y comprobada. MuebleCAD se cerrará, se instalará y volverá a abrirse. Tus proyectos no cambian. Si trabajas con un archivo .mcad propio, pulsa «Guardar» antes.${
        agents > 0 ? ` Hay ${agents === 1 ? 'un agente conectado que perderá' : `${agents} agentes conectados que perderán`} la conexión: espera a que terminen y después reinícialos.` : agents < 0 ? ' Si hay un agente trabajando, espera a que termine: perderá la conexión.' : ''}`,
      action: { label: 'Instalar y volver a abrir', do: 'instalar' },
    };
    case 'instalando': return { text: 'Guardando lo pendiente. MuebleCAD se cerrará y volverá a abrirse en un momento…', action: null };
    case 'error': return { text: s.mensaje ?? 'No se pudo actualizar.', action: { label: 'Reintentar', do: s.nueva ? 'descargar' : 'buscar' } };
    case 'desactivada': return { text: `Tienes la versión ${s.version}. Esta copia no se actualiza sola: las versiones nuevas se instalan a mano.`, action: null };
    default: return { text: `Tienes la versión ${s.version}.`, action: { label: 'Buscar actualizaciones', do: 'buscar' } };
  }
}

/** `settled`: espera a que termine de guardarse lo último que cambió la persona. */
export function setupUpdates(ctx: { settled(): Promise<void> }): void {
  const bridge = (window as unknown as { muebleApp?: { actualizaciones?: Bridge } }).muebleApp?.actualizaciones;
  if (!bridge) return;
  let state: UpdateState | null = null, agents = 0, dlg: HTMLDialogElement | null = null;
  const open = document.createElement('button');
  open.id = 'updates';
  open.title = 'Versión del programa y actualizaciones';
  open.hidden = true;
  document.querySelector('header')?.append(open);

  const paint = () => {
    if (!state) return;
    const news = !!state.nueva && state.fase !== 'error';
    open.hidden = false;
    open.textContent = news ? `Actualizar a ${state.nueva}` : `v${state.version}`;
    open.classList.toggle('primary', news);
    if (!dlg) return;
    const d = describe(state, agents), go = dlg.querySelector<HTMLButtonElement>('.upgo')!, bar = dlg.querySelector('progress')!, notes = dlg.querySelector<HTMLElement>('.upnotes')!;
    dlg.querySelector('.upmsg')!.textContent = d.text;
    go.hidden = !d.action;
    go.textContent = d.action?.label ?? '';
    go.onclick = () => { if (d.action) void act(d.action.do); };
    bar.hidden = state.fase !== 'descargando';
    bar.value = state.avance ?? 0;
    notes.hidden = !state.notas || !news;
    notes.textContent = state.notas ?? '';
    dlg.querySelector<HTMLElement>('.upauto')!.hidden = state.fase === 'desactivada';
  };
  const set = (s: UpdateState) => {
    const ready = s.fase === 'lista' && state?.fase !== 'lista';
    state = s;
    paint();
    if (ready) void bridge.agentes().then((n) => { agents = n; paint(); });
  };
  async function act(what: 'buscar' | 'descargar' | 'instalar') {
    dlg!.querySelector<HTMLButtonElement>('.upgo')!.disabled = true;
    try {
      if (what === 'instalar') {
        const before = agents;
        agents = await bridge!.agentes();
        if (agents !== before) return paint(); // cambió desde que se avisó: que lo lea antes de confirmar
        await ctx.settled();
      }
      set(await bridge![what]());
    } finally { dlg!.querySelector<HTMLButtonElement>('.upgo')!.disabled = false; }
  }

  open.onclick = async () => {
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'updatesDlg';
      dlg.setAttribute('aria-labelledby', 'updatesTitle');
      dlg.dataset.live = '1'; // no pausa los cambios en vivo del proyecto
      dlg.innerHTML = `<form method="dialog"><h3 id="updatesTitle">Actualizaciones</h3><p class="upmsg" role="status"></p><progress max="1" value="0" hidden style="width:100%" aria-label="Avance de la descarga"></progress>
        <pre class="upnotes" hidden style="white-space:pre-wrap;font:inherit;max-height:30vh;overflow:auto;background:#f3f5f8;padding:10px;border-radius:8px"></pre>
        <label class="upauto" style="display:flex;gap:8px;align-items:center"><input type="checkbox" style="width:auto" /> Buscar actualizaciones al abrir MuebleCAD (consulta GitHub)</label>
        <div class="actions"><button value="cancel">Cerrar</button><button type="button" class="upgo primary"></button></div></form>`;
      document.body.append(dlg);
      const auto = dlg.querySelector<HTMLInputElement>('.upauto input')!;
      auto.checked = (await bridge.estado()).automaticas;
      auto.onchange = async () => { auto.checked = await bridge.automaticas(auto.checked); };
    }
    paint();
    if (!dlg.open) dlg.showModal();
  };
  bridge.alCambiar(set);
  void bridge.estado().then(set);
}
