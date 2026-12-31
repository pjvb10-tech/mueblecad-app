import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { PGlite } from '@electric-sql/pglite';
import { construir } from './construir';
import { envolverPglite } from './servidor/bd';
import { crearSesion, nuevaClave } from './servidor/dueno';
import { servir } from './servidor/local';
import { opcionesDeEntorno } from './servidor/opciones';
import { migrar } from './servidor/migrar';

/**
 * Versión en línea en este equipo, sin Vercel ni Neon: npm run online:local -- [opciones]
 *   --datos <carpeta>      base de datos (por omisión, ~/.mueblecad-online)
 *   --puerto <n>           5180 por omisión
 *   --nueva-clave          cambia la clave del dueño y cierra sus sesiones
 *   --subir <archivo.mcad> sube el proyecto (o reemplaza el del mismo nombre) y crea un enlace
 *   --texturas <carpeta>   carpeta con catalogo.json y las imágenes, para completar el proyecto subido
 *   --notas <archivo.json> notas del proyecto subido: [{ "texto", "hab", "muro", "porDefinir" }]
 */
const { values: op } = parseArgs({ options: { datos: { type: 'string' }, puerto: { type: 'string' }, 'nueva-clave': { type: 'boolean' }, subir: { type: 'string' }, texturas: { type: 'string' }, notas: { type: 'string' } } });
const datos = path.resolve(op.datos ?? path.join(os.homedir(), '.mueblecad-online'));
fs.mkdirSync(datos, { recursive: true });

console.log('Preparando…');
await construir();
const bd = envolverPglite(await PGlite.create(path.join(datos, 'pg')));
await migrar(bd);
const DUENO = 'dueño';
let [dueno] = await bd.q('select id from usuarios where nombre = $1', [DUENO]);
const clave = !dueno || op['nueva-clave'] ? await nuevaClave(bd.q, DUENO) : null;
dueno ??= (await bd.q('select id from usuarios where nombre = $1', [DUENO]))[0];
const { url, cerrar } = await servir(path.resolve(import.meta.dirname, '..', '.vercel', 'output'), bd, Number(op.puerto ?? 5180), opcionesDeEntorno());

console.log(`\nPanel:  ${url}/`);
console.log(clave ? `Clave:  ${clave}\n        Guárdala: no se vuelve a mostrar (si la pierdes, usa --nueva-clave).` : 'Clave:  la que ya tienes (si la perdiste, usa --nueva-clave).');

/** Sube por la misma API que usa el panel. Los archivos del usuario solo se leen. */
async function subir(archivo: string) {
  const cookie = `__Host-mcad=${await crearSesion(bd.q, dueno.id, 1)}`;
  const { csrf } = await (await fetch(`${url}/api/sesion`, { headers: { cookie } })).json() as { csrf: string };
  const pedir = async (metodo: string, ruta: string, body?: BodyInit) => {
    const r = await fetch(url + ruta, { method: metodo, headers: { cookie, origin: url, 'x-csrf': csrf }, body });
    const j = await r.json() as any;
    if (!r.ok) throw new Error(j.error);
    return j;
  };
  const texto = fs.readFileSync(archivo), leido = JSON.parse(texto.toString('utf8').replace(/^\uFEFF/, ''));
  const nombre = (leido.project ?? leido).name;
  const previo = (await pedir('GET', '/api/proyectos')).proyectos.find((p: any) => p.nombre === nombre);
  let { proyecto: p } = previo ? await pedir('PUT', `/api/proyectos/${previo.id}`, gzipSync(texto)) : await pedir('POST', '/api/proyectos', gzipSync(texto));
  const base = `/api/proyectos/${p.id}`;
  if (op.texturas) {
    const cat = path.join(op.texturas, 'catalogo.json');
    if (p.faltan.sinCatalogo.length && fs.existsSync(cat)) ({ proyecto: p } = await pedir('PUT', `${base}/catalogo`, fs.readFileSync(cat)));
    for (const a of p.faltan.archivos as string[]) {
      const f = path.join(op.texturas, a);
      if (fs.existsSync(f)) ({ proyecto: p } = await pedir('PUT', `${base}/texturas/${encodeURIComponent(a)}`, fs.readFileSync(f)));
    }
  }
  if (op.notas) ({ proyecto: p } = await pedir('PUT', `${base}/notas`, JSON.stringify({ notas: JSON.parse(fs.readFileSync(op.notas, 'utf8')) })));
  const faltan = [...p.faltan.sinCatalogo, ...p.faltan.archivos];
  if (faltan.length) console.log(`Faltan texturas: ${faltan.join(', ')}`);
  const { token } = await pedir('POST', `${base}/enlaces`, JSON.stringify({ etiqueta: 'Prueba local', dias: 30 }));
  console.log(`\n«${nombre}» ${previo ? 'reemplazado' : 'subido'}. Enlace de solo lectura (30 días):\n        ${url}/ver#${token}`);
}
try { if (op.subir) await subir(op.subir); } catch (e) { console.error(`No se pudo subir: ${(e as Error).message}`); }
console.log('\nCtrl+C para detener.');

let saliendo = false;
for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => {
  if (saliendo) return;
  saliendo = true;
  void cerrar().then(() => bd.cerrar()).finally(() => process.exit(0));
});
