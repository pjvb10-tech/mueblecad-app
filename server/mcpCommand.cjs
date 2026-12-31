// Arma los comandos y archivos de configuración para conectar cada agente con esta instalación de MuebleCAD (diálogo «Conectar agente»).
// `launch` = { command, args, env }: cómo se lanza el servidor MCP (el propio .exe con ELECTRON_RUN_AS_NODE=1, o node + tsx desde el código).
// Los formatos salen de la documentación oficial de cada cliente; las direcciones están en docs/mcp.md.
const os = require('node:os');
const path = require('node:path');

/** Marca que la app sustituye por el token real al copiar: el token nunca viaja en /api/mcp-info ni se muestra entero. */
const TOKEN_MARK = '{{TOKEN}}';

const q = (s, win) => (win ? `"${String(s).replace(/"/g, '\\"')}"` : `'${String(s).replace(/'/g, `'\\''`)}'`);
const pretty = (v) => JSON.stringify(v, null, 2);
/** Cadena básica de TOML: mismos escapes que JSON para rutas y texto normal. */
const toml = (s) => JSON.stringify(String(s));

/** `cli mcp add` con las variables antes del nombre y el comando después de `--` (orden que documenta Claude Code). */
function mcpCommands(launch, platform = process.platform) {
  const win = platform === 'win32';
  const envFlags = Object.entries(launch.env).map(([k, v]) => `--env ${q(`${k}=${v}`, win)}`).join(' ');
  const claudeCode = `claude mcp add ${envFlags} --transport stdio mueblecad -- ${[launch.command, ...launch.args].map((s) => q(s, win)).join(' ')}`;
  return { claudeCode, json: pretty({ mcpServers: { mueblecad: { command: launch.command, args: launch.args, env: launch.env } } }) };
}

/**
 * Una entrada por cliente: { id, label, intro, blocks: [{ title, mode: 'stdio'|'http', file?, text, note? }], check }.
 * `url` = dirección del MCP por HTTP (null si esta instalación no lo ofrece: se omiten esos bloques).
 */
function clientConfigs(launch, url, platform = process.platform, home = os.homedir(), appData = process.env.APPDATA) {
  const win = platform === 'win32';
  const p = win ? path.win32 : path.posix;
  const { command, args, env } = launch;
  const { claudeCode, json } = mcpCommands(launch, platform);
  const headers = { Authorization: `Bearer ${TOKEN_MARK}` };
  const servers = (entry) => pretty({ mcpServers: { mueblecad: entry } });
  const merge = 'Si el archivo ya tiene contenido, no lo reemplaces: agrega solo la entrada "mueblecad" dentro de "mcpServers", separada con una coma de las que ya estén.';
  /** Cómo crear el archivo cuando el cliente todavía no lo tiene, para quien nunca ha editado uno (el Bloc de notas agrega «.txt» si no se le indica otra cosa). */
  const create = (...parts) => {
    const file = parts.at(-1), dir = p.join(...parts.slice(0, -1));
    return win
      ? `Si el archivo aún no existe, créalo: en el Explorador de archivos abre ${home} y crea dentro la carpeta ${dir} si falta. Pega la configuración en el Bloc de notas y usa «Guardar como» en esa carpeta, con el tipo «Todos los archivos» y el nombre ${file} (no debe terminar en .txt).`
      : `Si el archivo aún no existe, créalo: dentro de ${home}, crea la carpeta ${dir} si falta y guarda en ella la configuración como texto sin formato, con el nombre ${file}.`;
  };
  const desktopFile = win ? p.join(appData || p.join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json')
    : platform === 'darwin' ? p.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
      : p.join(home, '.config', 'Claude', 'claude_desktop_config.json');

  const list = [
    {
      id: 'claude-code', label: 'Claude Code', intro: 'Pega el comando en una terminal, en la carpeta desde la que usas Claude Code.',
      blocks: [
        { title: 'Comando', mode: 'stdio', text: claudeCode },
        { title: 'Comando', mode: 'http', text: `claude mcp add --transport http mueblecad ${url} --header ${q(`Authorization: Bearer ${TOKEN_MARK}`, win)}` },
      ],
      check: 'Abre una sesión nueva y escribe /mcp, o ejecuta «claude mcp list»: mueblecad debe aparecer conectado.',
    },
    {
      id: 'claude-desktop', label: 'Claude Desktop', intro: 'En Claude Desktop: Settings › Developer › Edit Config abre el archivo. Pega la configuración, guarda, cierra Claude Desktop por completo y vuelve a abrirlo.',
      blocks: [{ title: 'Configuración', mode: 'stdio', file: desktopFile, text: json, note: merge }],
      check: 'En el menú «+» del chat, Connectors › Manage connectors debe listar mueblecad con sus herramientas.',
    },
    {
      // Solo stdio: su HTTP usa «serverUrl», y no está confirmado que acepte una dirección http://127.0.0.1.
      id: 'antigravity', label: 'Antigravity (Gemini)', intro: 'Para usar los modelos Gemini, también con una cuenta personal de Google. La app Antigravity y su CLI usan este archivo. Pega la configuración, guarda, cierra Antigravity por completo y vuelve a abrirlo.',
      blocks: [
        { title: 'Configuración', mode: 'stdio', file: p.join(home, '.gemini', 'config', 'mcp_config.json'), text: servers({ command, args, env }),
          note: `${merge} ${create('.gemini', 'config', 'mcp_config.json')} En la app, el botón «Copy Config File Path» (Plugins › Installed › MCP Servers) copia la ruta del archivo. No uses «Add MCP Server»: pide una dirección https://.` },
      ],
      check: 'En la app, abre Plugins › Installed › MCP Servers: debe aparecer mueblecad. Si no ves esa sección, cambia Settings › General › Interface Layout a «Software Engineering». En su CLI, escribe /mcp o ejecuta «agy mcp list».',
    },
    {
      id: 'gemini-cli', label: 'Gemini CLI', intro: 'Si tu cuenta de Google es personal gratuita o de Google One, usa la pestaña Antigravity (Gemini): Google reemplazó Gemini CLI por Antigravity CLI para esas cuentas el 18-06-2026. Con otro tipo de cuenta, agrega la configuración al archivo de ajustes de Gemini CLI y abre una sesión nueva.',
      blocks: [
        { title: 'Configuración', mode: 'stdio', file: p.join(home, '.gemini', 'settings.json'), text: servers({ command, args, env }), note: `${merge} ${create('.gemini', 'settings.json')}` },
        { title: 'Configuración', mode: 'http', file: p.join(home, '.gemini', 'settings.json'), text: servers({ httpUrl: url, headers }), note: `${merge} ${create('.gemini', 'settings.json')}` },
      ],
      check: 'Escribe /mcp dentro de Gemini CLI, o ejecuta «gemini mcp list»: mueblecad debe aparecer conectado. Por programa (stdio), solo figura conectado en carpetas de confianza: usa «gemini trust» en la tuya.',
    },
    {
      id: 'codex', label: 'Codex / ChatGPT de escritorio', intro: 'Codex CLI, su extensión y la app de escritorio de ChatGPT comparten este archivo: basta con configurarlo una vez. Después, cierra por completo el programa que uses y vuelve a abrirlo.',
      blocks: [
        { title: 'Configuración', mode: 'stdio', file: p.join(home, '.codex', 'config.toml'), note: `Agrégalo al final del archivo, sin borrar lo que ya tenga. ${create('.codex', 'config.toml')}`,
          text: `[mcp_servers.mueblecad]\ncommand = ${toml(command)}\nargs = [${args.map(toml).join(', ')}]\n\n[mcp_servers.mueblecad.env]\n${Object.entries(env).map(([k, v]) => `${k} = ${toml(v)}`).join('\n')}` },
        { title: 'Configuración', mode: 'http', file: p.join(home, '.codex', 'config.toml'), note: `Agrégalo al final del archivo, sin borrar lo que ya tenga. ${create('.codex', 'config.toml')}`,
          text: `[mcp_servers.mueblecad]\nurl = ${toml(url)}\nhttp_headers = { "Authorization" = "Bearer ${TOKEN_MARK}" }` },
      ],
      check: 'En la app de escritorio de ChatGPT, abre Settings › MCP servers: debe aparecer mueblecad. Úsalo en un chat local, en este equipo: en los chats en la nube puede no estar disponible. En Codex CLI, ejecuta «codex mcp list» o escribe /mcp.',
    },
    {
      id: 'vscode', label: 'VS Code', intro: 'Para GitHub Copilot en VS Code. El formato antiguo («servers» en .vscode/mcp.json) está en retirada: VS Code anuncia que lo elimina en febrero de 2027.',
      blocks: [
        { title: 'Configuración', mode: 'stdio', file: p.join(home, '.copilot', 'mcp-config.json'), text: servers({ type: 'stdio', command, args, env, tools: ['*'] }), note: `${merge} ${create('.copilot', 'mcp-config.json')}` },
        { title: 'Configuración', mode: 'http', file: p.join(home, '.copilot', 'mcp-config.json'), text: servers({ type: 'http', url, headers, tools: ['*'] }), note: `${merge} ${create('.copilot', 'mcp-config.json')}` },
      ],
      check: 'Ejecuta «Chat: Open Customizations» y elige MCP Servers. Después pide algo que use una herramienta: que aparezca en la lista no confirma que funcione.',
    },
    {
      id: 'otro', label: 'Otro cliente', intro: 'Datos para cualquier cliente compatible con MCP. Usa los nombres de campo que indique su documentación.',
      blocks: [
        { title: 'Programa, argumentos y variables', mode: 'stdio', text: pretty({ command, args, env }) },
        { title: 'Dirección (Streamable HTTP) y cabecera', mode: 'http', text: `${url}\nAuthorization: Bearer ${TOKEN_MARK}` },
      ],
      check: 'El cliente debe listar las herramientas de mueblecad (por ejemplo, get_project).',
    },
  ];
  return url ? list : list.map((c) => ({ ...c, blocks: c.blocks.filter((b) => b.mode === 'stdio') }));
}

module.exports = { mcpCommands, clientConfigs, TOKEN_MARK };
