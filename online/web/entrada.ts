import { $, api, el, ponerCsrf } from './dom';

const NS = 'http://www.w3.org/2000/svg';
/** Logotipo «G» de Google, con sus colores y proporciones oficiales, incrustado para no cargar nada de fuera. */
function logoGoogle() {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 48 48'); s.setAttribute('width', '18'); s.setAttribute('height', '18'); s.setAttribute('aria-hidden', 'true');
  for (const [fill, d] of [
    ['#EA4335', 'M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z'],
    ['#4285F4', 'M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z'],
    ['#FBBC05', 'M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z'],
    ['#34A853', 'M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z'],
  ]) { const p = document.createElementNS(NS, 'path'); p.setAttribute('fill', fill); p.setAttribute('d', d); s.append(p); }
  return s;
}

export function botonGoogle(texto: string, ir: () => Promise<{ url: string }>, alFallar: (m: string) => void, disponible = true) {
  const b = el('button', 'google', logoGoogle(), el('span', '', texto));
  b.type = 'button';
  b.disabled = !disponible;
  b.onclick = async () => {
    b.disabled = true;
    try { location.href = (await ir()).url; } catch (e) { b.disabled = false; alFallar((e as Error).message); }
  };
  return b;
}

/** Qué pasa al continuar sin tener cuenta. Vacío si el registro está abierto. */
export const avisoSolicitud = (solicitud?: boolean) => (solicitud ? [el('p', 'tenue', 'Si aún no tienes cuenta, al continuar se enviará una solicitud con tu correo de Google a quien administra el sitio. Podrás entrar cuando la apruebe.')] : []);

/** Formulario de entrada dentro de `caja`. `volver` es a dónde regresar después de pasar por Google; con la clave se llama a `listo`. */
export async function pintarEntrada(caja: HTMLElement, o: { volver: string; aviso?: string; listo: () => unknown }) {
  ponerCsrf('');
  const { google, solicitud } = await api('GET', 'entrada').catch(() => ({ google: false }));
  const aviso = o.aviso ? [el('p', 'aviso', o.aviso)] : [], mal = el('p', 'error');
  aviso[0]?.setAttribute('role', 'status'); mal.setAttribute('role', 'alert');
  const clave = el('input'); clave.type = 'password'; clave.autocomplete = 'current-password'; clave.required = true; clave.id = 'clave';
  const l = el('label', '', 'Clave de acceso'); l.htmlFor = 'clave';
  const f = el('form', '', l, clave, el('button', google ? '' : 'primario', 'Entrar con clave'));
  f.onsubmit = async (e) => {
    e.preventDefault();
    mal.textContent = '';
    try { await api('POST', 'entrar', JSON.stringify({ clave: clave.value })); clave.value = ''; await o.listo(); } catch (x) { mal.textContent = (x as Error).message; }
  };
  const conClave = el('details', '', el('summary', '', 'Tengo una clave de acceso'), f);
  conClave.open = !google;
  caja.replaceChildren(...aviso,
    botonGoogle('Continuar con Google', () => api('POST', 'google/iniciar', JSON.stringify({ volver: o.volver })), (m) => { mal.textContent = m; }, google),
    ...(google ? [] : [el('p', 'tenue centrado', 'Aún no configurado')]), mal, ...(google ? avisoSolicitud(solicitud) : []), conClave);
  caja.hidden = false;
  if (!google) $('clave').focus();
}
