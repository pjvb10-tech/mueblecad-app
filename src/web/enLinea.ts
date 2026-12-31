import './enLinea.css';
/**
 * Copias en la página: dentro de «Proyectos» muestra qué proyectos del PC están en línea, cómo van y lo que necesita una decisión.
 * Todo el trabajo lo hace server/sincronizar.cjs; aquí solo se muestra su estado y se le pasan las acciones.
 */
type Estado = 'al-dia' | 'pendiente' | 'subiendo' | 'bajando' | 'conflicto' | 'falta-pc' | 'falta-pagina' | 'problema';
interface Lado { piezas: number; nombre: string; actualizado?: string }
interface Copia { id: string; archivo: string | null; nombre: string; estado: Estado; detalle?: string; enlaces: number; comentarios: number; notas: number; conflicto?: { pc: Lado; pagina: Lado; version: string } }
interface Vista {
  disponible: boolean; sitio: string; conexion: 'no' | 'conectando' | 'revocada' | 'abriendo' | 'si' | 'sin-conexion'; cuenta: string | null; usados: number | null; maximo: number | null; ultima: string | null;
  proyectos: Copia[]; soloPagina: { id: string; nombre: string; actualizado: string; enlaces: number }[];
}
const CHIP: Record<Estado, string> = { 'al-dia': 'En línea · al día', pendiente: 'En línea · por subir', subiendo: 'Subiendo…', bajando: 'Bajando…', conflicto: 'Dos versiones', 'falta-pc': 'Falta en el PC', 'falta-pagina': 'Ya no está en la página', problema: 'No se pudo sincronizar' };
const ATENDER: Estado[] = ['conflicto', 'falta-pc', 'falta-pagina', 'problema'];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, clase = '', ...hijos: (Node | string)[]) {
  const e = document.createElement(tag);
  if (clase) e.className = clase;
  e.append(...hijos);
  return e;
}
const cuantos = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;

/** `cambio(archivo)`: una acción creó o quitó archivos del PC; la lista de proyectos debe leerse de nuevo. */
export function setupEnLinea(o: { toast: (t: string, ms?: number) => void; refrescar: () => Promise<void> }) {
  const lista = document.getElementById('plist')!, abrir = document.getElementById('projects')!, dlg = document.getElementById('dlgProjects') as HTMLDialogElement;
  const caja = el('section');
  caja.id = 'enLinea'; caja.hidden = true; caja.setAttribute('aria-label', 'Proyectos en línea');
  lista.before(caja);
  let v: Vista | null = null, error = '', haciendo = '';

  async function pedir(cuerpo?: object): Promise<Vista> {
    const r = await fetch('/api/en-linea', cuerpo ? { method: 'POST', headers: { 'content-type': 'application/json', 'x-mueblecad': '1' }, body: JSON.stringify(cuerpo) } : { cache: 'no-store' });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error ?? 'No se pudo completar la acción.');
    return d as Vista;
  }
  async function hacer(que: string, accion: string, mas: object = {}, listo = '') {
    if (haciendo && accion !== 'cancelar') return;
    haciendo = que; error = ''; pintar();
    try { v = await pedir({ accion, ...mas }); if (listo) o.toast(listo, 5000); } catch (e) { error = (e as Error).message; v = await pedir().catch(() => v); } finally { haciendo = ''; }
    await o.refrescar();
  }
  const boton = (texto: string, f: () => unknown, clase = '') => { const b = el('button', clase, texto); b.type = 'button'; b.disabled = !!haciendo; b.onclick = () => void f(); return b; };

  function quitar(c: Copia) {
    const corta = [c.enlaces ? (c.enlaces === 1 ? 'Dejará de funcionar 1 enlace que compartiste.' : `Dejarán de funcionar ${c.enlaces} enlaces que compartiste.`) : '',
      c.comentarios ? `También ${c.comentarios === 1 ? 'se borra 1 comentario, que no se guarda' : `se borran ${c.comentarios} comentarios, que no se guardan`} en el PC.` : ''].filter(Boolean).map((t) => `\n\n${t}`).join('');
    const queda = c.estado === 'falta-pc' ? 'En este PC ya no está: solo quedará una copia en la carpeta respaldos.' : 'El proyecto sigue en tu PC, con la última versión.';
    if (confirm(`¿Quitar «${c.nombre}» de la página?\n\n${queda} En la página se borran su copia y su historial.${corta}`)) void hacer('Quitando de la página…', 'quitar', { id: c.id, enlaces: c.enlaces, comentarios: c.comentarios }, `«${c.nombre}» ya no está en la página.`);
  }
  function caso(c: Copia) {
    const n = c.archivo ?? c.nombre, x = c.conflicto;
    if (c.estado === 'conflicto' && x) {
      const cuando = x.pagina.actualizado ? `, guardada el ${new Date(x.pagina.actualizado).toLocaleString('es', { dateStyle: 'medium', timeStyle: 'short' })}` : '';
      const elegir = (opcion: string, listo: string) => hacer('Guardando tu elección…', 'resolver', { id: c.id, opcion, version: x.version }, listo);
      return el('div', 'caso', el('b', '', `«${n}» cambió en el PC y en la página`),
        el('p', '', `En el PC: ${cuantos(x.pc.piezas, 'pieza', 'piezas')}. En la página: ${cuantos(x.pagina.piezas, 'pieza', 'piezas')}${cuando}. Las dos están guardadas; la que no elijas queda en respaldos.`),
        el('div', 'linea', boton('Usar la del PC', () => elegir('pc', 'La página quedó como en el PC.')), boton('Usar la de la página', () => elegir('pagina', 'El PC quedó como en la página.')),
          boton('Conservar las dos', () => elegir('ambas', 'La del PC quedó aparte, como otro proyecto.'), 'primary')));
    }
    if (c.estado === 'falta-pc') return el('div', 'caso', el('b', '', `«${n}» ya no está en este PC`), el('p', '', 'Su copia sigue en la página. No se borra sin que lo decidas.'),
      el('div', 'linea', boton('Traer de nuevo al PC', () => hacer('Trayendo…', 'reponer', { id: c.id })), boton('Dejarlo solo en la página', () => hacer('…', 'separar', { id: c.id })), boton('Quitarlo también de la página', () => quitar(c), 'danger')));
    if (c.estado === 'falta-pagina') return el('div', 'caso', el('b', '', `«${n}» ya no está en la página`), el('p', '', 'Tu PC conserva el proyecto completo.'),
      el('div', 'linea', boton('Dejarlo solo en el PC', () => hacer('…', 'separar', { id: c.id }), 'primary'), boton('Subirlo otra vez', () => hacer('Subiendo…', 'reponer', { id: c.id }))));
    return null;
  }

  function pintar() {
    abrir.classList.toggle('atender', !!v?.disponible && (v.conexion === 'revocada' || v.proyectos.some((c) => ATENDER.includes(c.estado))));
    caja.hidden = !v?.disponible;
    if (!v?.disponible || !dlg.open) return;
    const conectado = !['no', 'conectando', 'revocada'].includes(v.conexion), partes: Node[] = [];
    if (!conectado) {
      const texto = el('div', '', el('b', '', 'Ver y compartir tus proyectos en línea'), el('p', 'note', v.conexion === 'revocada'
        ? 'Este PC se desconectó de tu cuenta. Tus proyectos están intactos; conéctalo de nuevo para seguir sincronizando.'
        : 'Conecta este PC con tu cuenta de MuebleCAD en línea. Los proyectos siguen aquí, y eliges de cuáles quieres una copia en la página para verla en el teléfono o compartirla.'));
      partes.push(el('div', 'linea', texto, v.conexion === 'conectando' ? boton('Cancelar', () => pedir({ accion: 'cancelar' })) : boton(v.conexion === 'revocada' ? 'Conectar de nuevo' : 'Conectar', () => hacer('', 'conectar', {}, 'Este PC quedó conectado.'), 'primary')));
      if (v.conexion === 'conectando') { (partes[0].lastChild as HTMLButtonElement).disabled = false; partes.push(el('p', '', 'Termina de conectar en tu navegador. Esta ventana se actualiza sola.')); }
    } else {
      const estado = v.conexion === 'sin-conexion' ? 'Sin conexión: puedes seguir trabajando y se pondrá al día solo.' : v.conexion === 'abriendo' ? 'Poniéndose al día…' : `Última consulta a la página: ${v.ultima ? new Date(v.ultima).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' }) : '—'}`;
      partes.push(el('div', 'linea', el('div', '', el('b', '', v.maximo === null ? 'En línea' : `${v.usados} de ${v.maximo} en línea`), el('span', 'muted', `${v.cuenta ? ` · ${v.cuenta}` : ''}`), el('p', 'note', estado)),
        boton('Actualizar', () => hacer('Actualizando…', 'sincronizar')),
        boton('Desconectar', () => { if (confirm('¿Desconectar este PC de tu cuenta?\n\nNo se borra nada: tus proyectos quedan en el PC y sus copias siguen en la página, pero dejan de actualizarse entre sí.')) void hacer('Desconectando…', 'desconectar'); })));
      for (const c of v.proyectos) { const x = caso(c); if (x) partes.push(x); }
      if (v.soloPagina.length) {
        const d = el('details', 'solo', el('summary', '', `Solo en la página (${v.soloPagina.length})`), ...v.soloPagina.map((p) => el('div', 'linea', el('span', '', p.nombre), boton('Traer al PC', () => hacer('Trayendo al PC…', 'traer', { id: p.id }, `«${p.nombre}» ya está en tu PC.`)))));
        d.open = (caja.querySelector('details')?.open) ?? v.proyectos.length === 0;
        partes.push(d);
      }
    }
    const aviso = el('p', error ? 'mal' : 'muted', error || haciendo);
    aviso.setAttribute('role', error ? 'alert' : 'status');
    if (error || haciendo) partes.push(aviso);
    caja.replaceChildren(...partes);
    // cada proyecto de la lista, con su estado
    lista.querySelectorAll('.enlinea').forEach((x) => x.remove());
    if (!conectado) return;
    for (const fila of Array.from(lista.querySelectorAll<HTMLElement>('.it'))) {
      const nombre = fila.querySelector('b')?.textContent, c = v.proyectos.find((x) => x.archivo !== null && x.archivo.toLowerCase() === nombre?.toLowerCase()), fecha = fila.querySelector('span');
      if (!nombre || !fecha) continue;
      const sinRed = v.conexion === 'sin-conexion' && c && ['al-dia', 'pendiente', 'subiendo', 'bajando'].includes(c.estado);
      const chip = el('span', 'chip enlinea', !c ? 'Solo en el PC' : sinRed ? 'Sin conexión' : CHIP[c.estado]);
      if (c) chip.dataset.estado = sinRed ? 'sin-conexion' : c.estado;
      const b = !c ? boton('Poner en línea', () => hacer(`Subiendo «${nombre}»…`, 'poner', { archivo: nombre }, `«${nombre}» ya está en la página.`), 'enlinea')
        : ['falta-pagina', 'conflicto'].includes(c.estado) ? null : boton('Quitar de la página', () => quitar(c), 'enlinea');
      fecha.after(chip, ...(b ? [b] : []));
      const detalle = [c?.detalle, c?.notas ? cuantos(c.notas, 'nota en la página', 'notas en la página') : ''].filter(Boolean).join(' · ');
      if (detalle) fila.append(el('span', 'detalle enlinea', detalle));
    }
  }
  const leer = async () => { try { v = await pedir(); } catch { /* la API local se está cerrando */ } pintar(); };

  // avisar que hay alguien delante: sin nadie, no se consulta la página
  let ultimo = 0;
  const presente = (siempre = false) => {
    if (!v?.disponible || (!siempre && Date.now() - ultimo < 60_000 && Date.now() >= ultimo)) return;
    ultimo = Date.now();
    void fetch('/api/en-linea', { method: 'POST', headers: { 'x-mueblecad': '1' }, body: JSON.stringify({ accion: 'presente', visible: document.visibilityState === 'visible' }) }).catch(() => {});
  };
  document.addEventListener('visibilitychange', () => presente(true));
  window.addEventListener('focus', () => presente(true));
  for (const g of ['pointerdown', 'keydown'] as const) window.addEventListener(g, () => presente(), { passive: true, capture: true });

  let previos = '';
  return {
    /** Con el diálogo abierto y la lista recién dibujada. */
    show: leer,
    onServerEvent: async () => {
      await leer();
      const ahora = JSON.stringify(v?.proyectos.map((c) => c.archivo));
      if (ahora !== previos && dlg.open && !haciendo) { previos = ahora; await o.refrescar(); }
      previos = ahora;
    },
    start: leer,
  };
}
