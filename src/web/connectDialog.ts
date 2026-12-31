/** Diálogo «Conectar agente»: conexión local por HTTP (encender, puerto, token) y la configuración de cada cliente MCP con las rutas de esta instalación. */
interface Block { title: string; mode: 'stdio' | 'http'; file?: string; text: string; note?: string }
interface ClientConfig { id: string; label: string; intro: string; blocks: Block[]; check: string }
interface Info { clients: ClientConfig[]; dataDir: string }
interface HttpStatus {
  state: 'off' | 'starting' | 'on' | 'error'; error: string | null; suggestion: number | null; port: number; url: string;
  autoStart: boolean; hasToken: boolean; connected: number; clients: { name: string; version: string; connected: boolean }[];
}

const TOKEN_MARK = '{{TOKEN}}';
const WEB = 'web';
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
}

async function call<T>(url: string, body?: object): Promise<T> {
  const r = await fetch(url, body ? { method: 'POST', headers: { 'content-type': 'application/json', 'x-mueblecad': '1' }, body: JSON.stringify(body) } : {});
  const data = await r.json();
  if (!r.ok) throw new Error(data.error ?? 'No se pudo completar la acción.');
  return data as T;
}
/** El token solo se pide en el momento de copiar: no queda escrito en la página. */
const fetchToken = async () => (await call<{ token: string | null }>('/api/mcp-http/token', {})).token ?? '';

/** Botón que copia un texto y lo confirma en el propio botón. */
function copyButton(label: string, get: () => string | Promise<string>) {
  const b = el('button', { type: 'button', textContent: label });
  b.onclick = async () => {
    try { await navigator.clipboard.writeText(await get()); b.textContent = 'Copiado'; } catch { b.textContent = 'No se pudo copiar'; }
    setTimeout(() => { b.textContent = label; }, 2500);
  };
  return b;
}

export function setupConnectDialog() {
  const dlg = $<HTMLDialogElement>('dlgConnect');
  let info: Info | null = null;
  let http: HttpStatus | null = null;
  let tab = 'claude-code';
  let busy = false;

  function paintHttp() {
    const box = $('mcpHttpBox');
    box.hidden = !http;
    $('connect').classList.toggle('mcp-on', http?.state === 'on');
    if (!http) return;
    const on = http.state === 'on';
    const names = http.clients.filter((c) => c.connected).map((c) => c.name);
    $('mcpState').textContent = {
      off: 'Desactivada', starting: 'Activando…', error: 'No se pudo activar',
      on: !names.length ? 'Activa, sin clientes conectados' : `Activa, ${names.length} ${names.length === 1 ? 'cliente conectado' : 'clientes conectados'}: ${[...new Set(names)].join(', ')}`,
    }[http.state];
    $('mcpState').dataset.state = http.state;
    const toggle = $<HTMLButtonElement>('mcpToggle');
    toggle.textContent = on ? 'Desactivar' : 'Activar';
    toggle.classList.toggle('primary', !on);
    toggle.disabled = busy || http.state === 'starting';
    $('mcpUrl').textContent = http.url;
    const port = $<HTMLInputElement>('mcpPort');
    if (document.activeElement !== port) port.value = String(http.port);
    $<HTMLButtonElement>('mcpPortSave').disabled = busy;
    $<HTMLInputElement>('mcpAuto').checked = http.autoStart;
    $('mcpTokenRow').hidden = !http.hasToken;
    const err = $('mcpError');
    err.hidden = !http.error;
    err.replaceChildren(http.error ?? '');
    if (http.suggestion) {
      const p = http.suggestion;
      err.append(' ', el('button', { type: 'button', textContent: `Usar el puerto ${p}`, onclick: () => void act({ action: 'config', port: p }, { action: 'start' }) }));
    }
  }

  function paintBlock(b: Block) {
    const needsHttp = b.mode === 'http' && !http?.hasToken;
    const copy = copyButton('Copiar', async () => (b.mode === 'http' ? b.text.replaceAll(TOKEN_MARK, await fetchToken()) : b.text));
    copy.disabled = needsHttp;
    const out = el('div', { className: 'mcp-block' }, el('h4', { textContent: b.mode === 'stdio' ? 'Por programa (recomendada)' : 'Por la conexión local (HTTP)' }));
    if (b.file) out.append(el('p', { className: 'note' }, 'Archivo: ', el('code', { textContent: b.file })));
    out.append(el('pre', { textContent: b.text.replaceAll(TOKEN_MARK, '••••••••') }));
    if (b.note) out.append(el('p', { className: 'note', textContent: b.note }));
    if (b.mode === 'http') out.append(el('p', { className: 'note', textContent: needsHttp ? 'Activa primero la conexión local, más abajo: al hacerlo se crea el token.' : 'Al copiar se incluye el token real. Funciona mientras MuebleCAD esté abierto con la conexión activa.' }));
    out.append(copy);
    return out;
  }

  function webTab() {
    const link = (href: string, text: string) => el('a', { href, target: '_blank', rel: 'noreferrer', textContent: text });
    return [
      el('p', {}, el('b', { textContent: 'Gemini y ChatGPT en el navegador no pueden usar esta conexión. ' }),
        'Corren en los servidores de Google y de OpenAI, y desde allí «127.0.0.1» no es tu computador. Para usar esos modelos con MuebleCAD, elige la pestaña Antigravity (Gemini) o la de Codex / ChatGPT de escritorio: esos programas se instalan y sí corren en tu equipo.'),
      el('p', { textContent: 'Conectarlos exigiría un túnel HTTPS que abra tu equipo a internet. No lo recomendamos: expondría unas herramientas que modifican y borran tus proyectos. MuebleCAD no crea túneles.' }),
      el('p', { textContent: 'Además, MuebleCAD se protege con un token en una cabecera, y la documentación de estos servicios no ofrece dónde ponerlo:' }),
      el('ul', {},
        el('li', {}, 'Gemini web pide una dirección HTTPS pública y describe el acceso con OAuth. Las apps propias están limitadas a mayores de 18 en Estados Unidos, en inglés y con cuenta personal. ', link('https://support.google.com/gemini/answer/17209137', 'Ayuda de Google')),
        el('li', {}, 'ChatGPT web admite OAuth o ninguna autenticación, y no puede presentar claves propias. Según su ayuda, las conexiones MCP propias completas son para planes Business, Enterprise y Edu. ', link('https://developers.openai.com/plugins/build/auth', 'Autenticación'), ' · ', link('https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt', 'Planes')),
      ),
    ];
  }

  function paintTabs() {
    if (!info) return;
    const tabs = [...info.clients.map((c) => [c.id, c.label]), [WEB, 'Gemini web / ChatGPT web']];
    $('mcpTabs').replaceChildren(...tabs.map(([id, label]) => {
      const b = el('button', { type: 'button', textContent: label, className: id === tab ? 'active' : '', onclick: () => { tab = id; paintTabs(); } });
      b.setAttribute('aria-pressed', String(id === tab));
      return b;
    }));
    const c = info.clients.find((x) => x.id === tab);
    $('mcpPanel').replaceChildren(...(c ? [
      el('p', { textContent: c.intro }), ...c.blocks.map(paintBlock),
      el('h4', { textContent: 'Comprobar la conexión' }), el('p', { textContent: c.check }),
    ] : webTab()));
  }

  async function refreshHttp() {
    try { http = await call<HttpStatus>('/api/mcp-http'); } catch { http = null; }
    paintHttp();
  }
  async function refreshAll() {
    await refreshHttp();
    if (!dlg.open) return;
    try {
      info = await call<Info>('/api/mcp-info');
      $('mcpData').textContent = info.dataDir;
      paintTabs();
    } catch { $('mcpPanel').textContent = 'No se pudo leer la configuración. Cierra MuebleCAD y vuelve a abrirlo.'; }
  }
  async function act(...steps: object[]) {
    if (busy) return;
    busy = true;
    paintHttp();
    let failed = '';
    try { for (const s of steps) http = await call<HttpStatus>('/api/mcp-http', s); } catch (e) { failed = (e as Error).message; }
    busy = false;
    await refreshAll();
    if (failed) { $('mcpError').hidden = false; $('mcpError').textContent = failed; }
  }

  $('connect').onclick = () => { dlg.showModal(); void refreshAll(); };
  $('mcpToggle').onclick = () => void act({ action: http?.state === 'on' ? 'stop' : 'start' });
  const savePort = () => void act({ action: 'config', port: Number($<HTMLInputElement>('mcpPort').value) });
  $('mcpPortSave').onclick = savePort;
  // Enter en el puerto lo guarda en vez de cerrar el diálogo
  $('mcpPort').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); savePort(); } };
  $('mcpAuto').onchange = () => void act({ action: 'config', autoStart: $<HTMLInputElement>('mcpAuto').checked });
  $('mcpTokenRow').append(
    copyButton('Copiar token', fetchToken),
    el('button', { type: 'button', textContent: 'Regenerar token', onclick: () => {
      if (confirm('¿Crear un token nuevo? El actual deja de funcionar y tendrás que volver a copiar la configuración en los clientes que usan la conexión local.')) void act({ action: 'regenerate' });
    } }),
  );
  $('mcpUrlRow').append(copyButton('Copiar', () => http?.url ?? ''));

  void refreshHttp();
  /** El servidor avisa (SSE) cuando la conexión se enciende, se apaga o cambian los clientes. */
  return { onServerEvent: () => void refreshHttp() };
}
