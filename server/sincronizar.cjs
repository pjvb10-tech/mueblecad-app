// Mantiene iguales los proyectos del PC marcados «En línea» y sus copias en la página (docs/sincronizacion.md).
//
// El PC manda sobre todos los proyectos; en la página hay una copia de algunos. De cada pareja se anota la última versión en que coincidieron
// (`base`): la revisión de la página y la huella del contenido. Comparando con ella se sabe qué lado cambió, sin mirar la hora de nadie:
//   cambió solo el PC → se sube · cambió solo la página → se baja (con respaldo) · cambiaron los dos → se guardan ambas y decide la persona.
// Cada paso que puede cortarse a la mitad se anota antes de darlo, para reconocer al volver qué alcanzó a quedar hecho.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const { conCandado, escribirSeguro } = require('./candado.cjs');
const { canonico, catalogoUsado, huella, sha, texturasDe } = require('./huella.cjs');
const tx = require('./texturas.cjs');

/** Versión del formato .mcad que entiende este programa (src/core/mcad.ts; una prueba comprueba que coincidan). */
const MCAD_VERSION = 1;
/** Tiempos en ms. Neon se duerme a los 5 minutos sin consultas: pasada la actividad se consulta cada 15, y sin nadie delante, nunca. */
const RITMO = {
  vigilar: 2000, quieto: 20_000, maximo: 180_000, // subir cuando el archivo lleve `quieto` sin cambiar, o a lo más cada `maximo`
  cerca: 10_000, medio: 30_000, lejos: 900_000, tramo1: 120_000, tramo2: 600_000, // según cuánto hace del último cambio
  sinGestos: 1_800_000, volver: 30_000, errores: [15_000, 30_000, 60_000, 120_000, 300_000], cierre: 5000,
};
const RESPALDOS = 10;
const IMAGEN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,75}\.(png|jpe?g|webp)$/i, UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** Lo que llega de la página se usa como nombre de archivo: solo una imagen, sin carpetas. */
const esImagen = (n) => typeof n === 'string' && IMAGEN.test(n) && !n.includes('..');

const copia = (v) => JSON.parse(JSON.stringify(v));
const mismasTexturas = (a, b) => canonico(a) === canonico(b);
/** ¿La misma imagen tiene contenido distinto en los dos lados? */
const chocan = (a, b) => Object.keys(a).some((k) => b[k] && b[k] !== a[k]);
const comunes = (a, b) => Object.fromEntries(Object.entries(a).filter(([k, v]) => b[k] === v));
const mapa = (lista) => Object.fromEntries((lista ?? []).map((t) => [t.archivo, t.hash]));

class CambioEnMedio extends Error { constructor() { super('El proyecto cambió mientras se sincronizaba.'); } }

/** `carpeta`: datos de MuebleCAD · `nombreSeguro`: nombre del proyecto → nombre de archivo · `avisar()`: cambió algo que la ventana muestra. */
module.exports = function crearSincronizador({ carpeta, cuenta, nombreSeguro, avisar = () => {}, ritmo = {}, ahora = () => performance.now() }) {
  const R = { ...RITMO, ...ritmo };
  const ACTIVO = path.join(carpeta, 'project.json'), LIB = path.join(carpeta, 'projects'), TEX = path.join(carpeta, 'texturas'), CATALOGO = path.join(TEX, 'catalogo.json');
  const DIR = path.join(carpeta, 'en-linea'), ESTADO = path.join(DIR, 'estado.json'), RESP = path.join(carpeta, 'respaldos', 'en-linea');

  // --- lo anotado -------------------------------------------------------------------------------------

  /** cuentas[<sitio>|<id de la cuenta>] = lista de enlaces { id, archivo, origen, base, enviando, recibiendo, alias, conflicto, quitando }. */
  let anotado = { version: 1, cuentas: {} };
  try { const e = JSON.parse(fs.readFileSync(ESTADO, 'utf8')); if (e?.cuentas && typeof e.cuentas === 'object') anotado = e; } catch (e) {
    // dañado: se aparta. Los proyectos siguen intactos y se vuelven a vincular al traerlos o ponerlos en línea
    if (e.code !== 'ENOENT') try { fs.renameSync(ESTADO, `${ESTADO}.dañado-${Date.now()}`); } catch { /* se reescribe */ }
  }
  const clave = () => (cuenta.cuenta ? `${cuenta.origen}|${cuenta.cuenta.id}` : null);
  const enlaces = () => { const k = clave(); return k ? (anotado.cuentas[k] ??= []) : []; };
  const anotar = () => { fs.mkdirSync(DIR, { recursive: true }); escribirSeguro(ESTADO, JSON.stringify(anotado, null, 1)); };
  const soltar = (e) => { const l = enlaces(), i = l.indexOf(e); if (i >= 0) l.splice(i, 1); vistas.delete(e.id); borrarSiEsta(archivoConflicto(e.id)); anotar(); };
  const borrarSiEsta = (f) => { try { fs.unlinkSync(f); } catch { /* no estaba */ } };
  const archivoConflicto = (id) => path.join(DIR, 'conflictos', `${id}.json`);
  const archivoNotas = (archivo) => path.join(DIR, 'notas', `${archivo}.json`);

  // --- proyectos del PC ---------------------------------------------------------------------------------

  const llave = (n) => (process.platform === 'linux' ? n : n.toLowerCase()); // en Windows y Mac, «Casa» y «casa» son el mismo archivo
  const mismo = (a, b) => a !== null && b !== null && llave(a) === llave(b);
  const libre = (n) => path.join(LIB, `${n}.json`);
  const firma = (f) => { try { const s = fs.statSync(f); return `${s.mtimeMs}:${s.size}`; } catch { return null; } };

  const leidos = new Map(); // archivo → { firma, project }
  function leerProyecto(file) {
    const f = firma(file), ya = leidos.get(file);
    if (!f) { leidos.delete(file); return null; }
    if (ya?.firma === f) return ya.project;
    let project;
    try { project = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw new Error('No se pudo leer el archivo de este proyecto en el PC. No se cambió nada en ningún lado.');
    }
    if (!project || typeof project.name !== 'string' || !Array.isArray(project.parts) || !Array.isArray(project.materials)) throw new Error('El archivo de este proyecto en el PC está dañado. No se cambió nada en ningún lado.');
    leidos.set(file, { firma: f, project });
    if (leidos.size > 40) leidos.delete(leidos.keys().next().value);
    return project;
  }
  const activo = () => { try { const p = leerProyecto(ACTIVO); return p && nombreSeguro(p.name); } catch { return null; } };
  /** El proyecto abierto vive en project.json (ahí escribe el agente); los demás, en la biblioteca. */
  const archivoDe = (nombre) => (mismo(activo(), nombre) ? ACTIVO : libre(nombre));
  const existe = (nombre) => mismo(activo(), nombre) || fs.existsSync(libre(nombre));

  const leerCatalogo = () => { try { const c = JSON.parse(fs.readFileSync(CATALOGO, 'utf8')); return Array.isArray(c) ? c : Array.isArray(c.items) ? c.items : []; } catch { return []; } };
  const huellasImagen = new Map();
  function huellaImagen(nombre) {
    const file = path.join(TEX, nombre), f = firma(file), ya = huellasImagen.get(nombre);
    if (!f) return null;
    if (ya?.firma !== f) huellasImagen.set(nombre, { firma: f, hash: sha(fs.readFileSync(file)) });
    return huellasImagen.get(nombre).hash;
  }

  const conNombre = (project, de, a) => (project.name === de ? { ...project, name: a } : project);
  /** Con `alias`, el proyecto se llama distinto en cada lado porque en el PC ya había otro con ese nombre. */
  const comoEnPagina = (e, p) => (e.alias ? conNombre(p, e.alias.pc, e.alias.pagina) : p);
  const comoEnPc = (e, p) => (e.alias ? conNombre(p, e.alias.pagina, e.alias.pc) : p);

  /** Estado actual en el PC, o null si el archivo ya no está. Lanza si no se puede leer. */
  function leerLocal(e, nombre = e.archivo) {
    if (nombre === null) return null;
    if (!fs.existsSync(LIB)) throw new Error('No se encuentra la carpeta de proyectos en el PC.');
    const file = archivoDe(nombre), project = leerProyecto(file);
    if (!project) return null;
    const suyo = comoEnPagina(e, project), catalogo = catalogoUsado(suyo, leerCatalogo().flatMap((c) => tx.normalizarItem(c) ?? []));
    const nombres = [...new Set([...catalogo.flatMap((c) => c.archivo ?? []), ...texturasDe(suyo).imagenes])].filter(esImagen);
    const tex = {};
    for (const n of nombres) { const h = huellaImagen(n); if (h) tex[n] = h; }
    return { file, project, suyo, catalogo, tex, hp: huella(suyo, catalogo) };
  }
  /** Marca barata de «algo pudo cambiar»: fechas y tamaños de los archivos, sin leerlos. */
  const marca = (e) => (e.archivo === null ? '' : [e.archivo, firma(archivoDe(e.archivo)), firma(CATALOGO)].join('|'));

  /** Deja una copia en respaldos/en-linea (las últimas de cada proyecto). */
  function respaldar(nombre, project, por) {
    fs.mkdirSync(RESP, { recursive: true });
    const base = `${nombre} · `, sello = new Date().toISOString().replace(/[:.]/g, '-');
    escribirSeguro(path.join(RESP, `${base}${sello} · ${por}.json`), JSON.stringify(project, null, 2));
    const viejos = fs.readdirSync(RESP).filter((f) => f.startsWith(base)).map((f) => ({ f, t: fs.statSync(path.join(RESP, f)).mtimeMs })).sort((a, b) => b.t - a.t);
    for (const { f } of viejos.slice(RESPALDOS)) borrarSiEsta(path.join(RESP, f));
  }
  function nombreLibre(nombre, sufijo) {
    const corto = nombre.slice(0, 60).trim();
    for (let i = 1; ; i++) { const n = `${corto} (${sufijo}${i > 1 ? ` ${i}` : ''})`; if (!existe(nombreSeguro(n)) && !enlaces().some((e) => mismo(e.archivo, nombreSeguro(n)))) return n; }
  }

  // --- la página ------------------------------------------------------------------------------------------

  let remoto = null, etag = null; // última lista conocida de la página
  async function consultar() {
    const r = await cuenta.pedir('GET', '/estado', { cabeceras: etag ? { 'if-none-match': etag } : {} });
    if (r.status !== 304) {
      const d = await r.json(), nuevo = r.headers.get('etag');
      d.proyectos = d.proyectos.filter((p) => UUID.test(p.id));
      cuenta.anotarCuenta(d.cuenta);
      const versiones = (l) => l.map((p) => `${p.id}:${p.revision}`).join();
      if (remoto && versiones(d.proyectos) !== versiones(remoto.proyectos)) ultimoCambio = ahora();
      remoto = d; etag = nuevo;
    }
    return remoto;
  }
  const enPagina = (id) => remoto?.proyectos.find((p) => p.id === id);
  /** Tras guardar, la lista conocida se corrige a mano: así un mismo ciclo no toma lo propio por ajeno. */
  function anotarRevision(id, revision, nombre) {
    const p = enPagina(id);
    if (p) { p.revision = revision; p.nombre = nombre; } else remoto?.proyectos.push({ id, nombre, revision, enlaces: 0, comentarios: 0, actualizado: new Date().toISOString() });
    etag = null;
  }
  async function bajar(id) {
    const d = await (await cuenta.pedir('GET', `/proyectos/${id}`, { ms: 120_000 })).json();
    if (d.formato !== 'mcad' || d.version > MCAD_VERSION) throw new Error('Este proyecto se guardó con una versión más nueva de MuebleCAD. Actualiza el programa para sincronizarlo.');
    if (typeof d.project?.name !== 'string' || !Array.isArray(d.project.parts) || !Array.isArray(d.project.materials) || !Number.isInteger(d.revision)) throw new Error('La página entregó un proyecto que no se pudo leer.');
    return { ...d, tex: mapa(d.texturas) };
  }

  // --- subir ------------------------------------------------------------------------------------------------

  async function subir(e, l) {
    const nueva = !e.base, notas = nueva ? leerNotas(e.archivo) : undefined;
    const cuerpo = gzipSync(JSON.stringify({ formato: 'mcad', version: MCAD_VERSION, project: l.suyo, catalogo: l.catalogo, notas }));
    e.enviando = l.hp;
    anotar();
    let d;
    try { d = await (await cuenta.pedir('PUT', `/proyectos/${e.id}`, { cuerpo, cabeceras: { 'x-revision': String(e.base?.revision ?? 0) }, ms: 120_000 })).json(); } catch (x) {
      if (x instanceof cuenta.ErrorPagina && x.estado === 409 && x.datos.revision) throw new CambioEnMedio();
      if (x instanceof cuenta.ErrorPagina) { e.enviando = null; anotar(); }
      throw x;
    }
    const allá = mapa(d.texturas);
    // las imágenes van después: hasta entonces solo se anotan como iguales las que ya estaban
    e.base = { revision: d.revision, hp: l.hp, tex: comunes(l.tex, allá), rhp: d.huella, rtex: allá, items: huellasItems(l.catalogo) };
    e.enviando = null;
    anotar();
    anotarRevision(e.id, d.revision, l.suyo.name);
    alDiaEnBiblioteca(e, l);
    const avisos = [];
    for (const [nombre, hash] of Object.entries(l.tex)) {
      if (allá[nombre] === hash) continue;
      const datos = fs.readFileSync(path.join(TEX, nombre));
      if (sha(datos) !== hash) throw new CambioEnMedio();
      if (datos.length > (remoto?.imagen ?? 4 * 1024 * 1024)) avisos.push(nombre);
      else {
        try {
          const t = await (await cuenta.pedir('PUT', `/proyectos/${e.id}/texturas/${encodeURIComponent(nombre)}`, { cuerpo: datos, cabeceras: { 'x-revision': String(e.base.revision) }, ms: 120_000 })).json();
          e.base.revision = t.revision;
          e.base.rtex[nombre] = hash;
          anotarRevision(e.id, t.revision, l.suyo.name);
        } catch (x) {
          if (!(x instanceof cuenta.ErrorPagina)) throw x;
          if (x.estado === 409) throw new CambioEnMedio();
          avisos.push(nombre);
        }
      }
      e.base.tex[nombre] = hash; // subida, o descartada con aviso: no se insiste mientras no cambie
      anotar();
    }
    e.aviso = avisos.length ? `No se pudieron subir estas imágenes: ${avisos.join(', ')}. El máximo es 4 MB cada una.` : undefined;
    anotar();
    ultimoCambio = ahora();
  }
  const huellasItems = (catalogo) => Object.fromEntries(catalogo.map((c) => [c.id, sha(canonico(c))]));
  /** La copia de la biblioteca nunca queda más vieja que lo ya sincronizado: si el proyecto abierto se reemplaza por otro, no parece un cambio. */
  function alDiaEnBiblioteca(e, l) {
    if (l.file !== ACTIVO) return;
    conCandado(carpeta, () => { if (mismo(activo(), e.archivo)) escribirSeguro(libre(e.archivo), JSON.stringify(leerProyecto(ACTIVO), null, 2)); });
  }

  // --- bajar --------------------------------------------------------------------------------------------------

  function leerNotas(archivo) { try { const n = JSON.parse(fs.readFileSync(archivoNotas(archivo), 'utf8')); return Array.isArray(n) ? n : []; } catch { return []; } }
  function guardarNotas(archivo, notas) {
    const f = archivoNotas(archivo);
    if (canonico(leerNotas(archivo)) === canonico(notas ?? [])) return;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    escribirSeguro(f, JSON.stringify(notas ?? [], null, 2));
  }

  /** Trae las imágenes que falten. Nunca reemplaza una de la biblioteca, que comparten otros proyectos: si el nombre está ocupado usa otro. */
  async function traerImagenes(e, pkg) {
    const nombres = {};
    for (const [n, hash] of Object.entries(pkg.tex)) {
      if (!esImagen(n) || huellaImagen(n) === hash) continue;
      const datos = Buffer.from(await (await cuenta.pedir('GET', `/proyectos/${e.id}/texturas/${encodeURIComponent(n)}`, { ms: 120_000 })).arrayBuffer());
      if (sha(datos) !== hash) throw new CambioEnMedio();
      if (!tx.firmaImagen(datos)) continue;
      fs.mkdirSync(TEX, { recursive: true });
      conCandado(carpeta, () => {
        // de un intento anterior que se cortó puede haber quedado ya con otro nombre
        const [, base, ext] = /^(.*)\.([^.]+)$/.exec(n);
        let a = n;
        for (let i = 2; huellaImagen(a) && huellaImagen(a) !== hash; i++) a = `${base}-${i}.${ext}`;
        if (!huellaImagen(a)) escribirSeguro(path.join(TEX, a), datos);
        if (a !== n) nombres[n] = a;
      });
    }
    return nombres;
  }
  /** Suma a la biblioteca las texturas del proyecto. Si una del PC tiene el mismo id pero es otra, la que llega entra con un id nuevo. */
  function sumarCatalogo(e, pkg, imagenes) {
    return conCandado(carpeta, () => {
      const items = leerCatalogo(), ids = {};
      let cambio = false;
      for (const crudo of catalogoUsado(pkg.project, pkg.catalogo ?? [])) {
        const c = tx.normalizarItem({ ...crudo, ...(imagenes[crudo.archivo] ? { archivo: imagenes[crudo.archivo] } : {}) });
        if (!c) continue;
        const i = items.findIndex((x) => x.id === c.id), suya = i >= 0 && sha(canonico(tx.normalizarItem(items[i])));
        if (i >= 0 && suya === sha(canonico(c))) continue;
        if (i < 0) items.push(c);
        else if (e.base?.items?.[c.id] === suya) items[i] = c; // en el PC sigue como se sincronizó: el cambio es de la página
        else {
          const igual = items.find((x) => canonico({ ...tx.normalizarItem(x), id: '' }) === canonico({ ...c, id: '' }));
          ids[c.id] = igual?.id ?? tx.idLibre(items, c.nombre);
          if (!igual) items.push({ ...c, id: ids[c.id] });
          else continue;
        }
        cambio = true;
      }
      if (cambio) {
        if (fs.existsSync(CATALOGO)) { fs.mkdirSync(RESP, { recursive: true }); fs.copyFileSync(CATALOGO, path.join(RESP, 'catalogo-anterior.json')); }
        fs.mkdirSync(TEX, { recursive: true });
        escribirSeguro(CATALOGO, JSON.stringify({ version: 1, items }, null, 2));
      }
      return ids;
    });
  }
  function conTexturas(project, ids, imagenes) {
    if (!Object.keys(ids).length && !Object.keys(imagenes).length) return project;
    const p = copia(project);
    const cambiar = (v) => { if (!v || typeof v !== 'object') return; if (ids[v.tex]) v.tex = ids[v.tex]; for (const x of Object.values(v)) cambiar(x); };
    cambiar(p.finishes);
    for (const f of Object.values(p.roomFloors ?? {})) if (f && imagenes[f.image]) f.image = imagenes[f.image];
    return p;
  }

  /** Deja en el PC la versión de la página. `visto`: cómo estaba el PC al decidir; si cambió entretanto no se escribe nada. */
  async function aplicar(e, pkg, visto) {
    const imagenes = await traerImagenes(e, pkg);
    const ids = sumarCatalogo(e, pkg, imagenes);
    conCandado(carpeta, () => {
      const l = leerLocal(e), antes = e.archivo;
      if ((l?.hp ?? null) !== (visto?.hp ?? null)) throw new CambioEnMedio();
      let project = conTexturas(pkg.project, ids, imagenes);
      if (e.alias && project.name !== e.alias.pagina) e.alias = null; // le cambiaron el nombre en la página
      let destino = nombreSeguro(comoEnPc(e, project).name);
      if (!mismo(destino, antes) && existe(destino)) { // ese nombre ya es de otro proyecto del PC
        e.alias = { pagina: project.name, pc: nombreLibre(project.name, 'de la página') };
        destino = nombreSeguro(e.alias.pc);
      }
      project = comoEnPc(e, project);
      if (l) respaldar(antes, l.project, 'antes de bajar');
      const enPc = antes !== null && l?.file === ACTIVO;
      const suyo = comoEnPagina(e, project), nuevo = { suyo, catalogo: catalogoUsado(suyo, leerCatalogo().flatMap((c) => tx.normalizarItem(c) ?? [])) };
      e.recibiendo = { archivo: destino, antes, hp: huella(nuevo.suyo, nuevo.catalogo), base: { revision: pkg.revision, hp: pkg.huella, rhp: pkg.huella, rtex: pkg.tex, items: huellasItems(nuevo.catalogo) } };
      anotar();
      const texto = JSON.stringify(project, null, 2);
      if (enPc) escribirSeguro(ACTIVO, texto);
      escribirSeguro(libre(destino), texto);
      guardarNotas(destino, pkg.notas);
      terminarRecibo(e);
    });
    ultimoCambio = ahora();
  }
  /** Último paso de bajar, o lo que quedó pendiente si el programa se cerró justo ahí. */
  function terminarRecibo(e) {
    const r = e.recibiendo;
    if (!r) return;
    const l = leerLocal(e, r.archivo);
    if (l?.hp === r.hp) {
      const renombrado = r.antes !== null && !mismo(r.antes, r.archivo);
      e.archivo = r.archivo;
      // si al llegar hubo que cambiar el id o el archivo de una textura, `hp` no coincide con lo del PC y ese cambio se sube después
      e.base = { ...r.base, tex: comunes(l.tex, r.base.rtex) };
      if (l.file === ACTIVO) escribirSeguro(libre(e.archivo), JSON.stringify(l.project, null, 2));
      if (renombrado) { borrarSiEsta(libre(r.antes)); borrarSiEsta(archivoNotas(r.antes)); }
    }
    e.recibiendo = null;
    anotar();
  }

  // --- decidir --------------------------------------------------------------------------------------------------

  const vistas = new Map(); // id → { estado, detalle } para la ventana
  const cambios = new Map(); // id → { marca, desde, ultimo }: cambios del PC que esperan a que se deje de editar
  const rechazados = new Map(); // id → huella que la página no aceptó: no se insiste con lo mismo
  const poner = (e, estado, detalle) => { const v = { estado, detalle }; if (canonico(vistas.get(e.id) ?? null) !== canonico(v)) { vistas.set(e.id, v); avisar(); } };
  const resumen = (p) => ({ piezas: p.parts.length, nombre: p.name });

  /** Un paso para un proyecto. `forzar`: no esperar a que se deje de editar. */
  async function procesar(e, forzar) {
    terminarRecibo(e);
    const p = enPagina(e.id), l = leerLocal(e);
    if (e.quitando) { if (!p) return soltar(e); e.quitando = false; anotar(); }
    if (!p && !l) return soltar(e); // ya no está en ningún lado
    if (!p && e.base) return poner(e, 'falta-pagina');
    if (!l && (e.base || e.origen === 'pc')) return poner(e, 'falta-pc');

    const b = e.base;
    // en conflicto solo se vuelve a bajar si la página cambió otra vez, o si en el PC se deshizo el cambio y ya no hay nada que elegir
    const deshecho = e.conflicto && b && l.hp === b.hp && !chocan(l.tex, b.tex);
    if (p && (e.conflicto ? deshecho || p.revision !== e.conflicto.revision || !fs.existsSync(archivoConflicto(e.id)) : !b || p.revision !== b.revision)) {
      if (deshecho) e.conflicto = null;
      const pkg = await bajar(e.id);
      p.revision = pkg.revision;
      if (await conRemoto(e, pkg, l, p)) return;
    } else if (e.conflicto) {
      e.conflicto.hp = l.hp; e.conflicto.pc = resumen(l.project); // el PC pudo seguir cambiando
      return poner(e, 'conflicto');
    }
    const m = marca(e), l2 = leerLocal(e); // la marca, antes de leer: si cambia mientras tanto, se nota después
    if (!l2) return poner(e, 'falta-pc');
    if (e.base && l2.hp === e.base.hp && mismasTexturas(l2.tex, e.base.tex)) { cambios.delete(e.id); rechazados.delete(e.id); marcas.set(e.id, m); return poner(e, 'al-dia', e.aviso); }
    if (rechazados.get(e.id) === l2.hp && !forzar) return;
    if (!forzar && e.base && !listo(e)) return poner(e, 'pendiente');
    poner(e, 'subiendo');
    try { await subir(e, l2); } catch (x) { if (x instanceof cuenta.ErrorPagina) rechazados.set(e.id, l2.hp); throw x; }
    if (cambios.get(e.id)?.marca === m) cambios.delete(e.id);
    marcas.set(e.id, m);
    poner(e, 'al-dia', e.aviso);
  }

  /** La página tiene algo que no conocíamos. Devuelve true si ya no queda nada más que hacer con este proyecto. */
  async function conRemoto(e, pkg, l, p) {
    const b = e.base, igual = () => { e.conflicto = null; borrarSiEsta(archivoConflicto(e.id)); };
    const basar = (tex) => { e.base = { revision: pkg.revision, hp: pkg.huella, tex, rhp: pkg.huella, rtex: pkg.tex, items: huellasItems(pkg.catalogo ?? []) }; e.enviando = null; igual(); guardarNotas(e.archivo, pkg.notas); anotar(); };
    if (!l) { poner(e, 'bajando'); await aplicar(e, pkg, null); return false; } // traer al PC por primera vez
    // lo que llegó es justo lo que se estaba enviando cuando se cortó
    if (e.enviando && e.enviando === pkg.huella) { basar(comunes(l.tex, pkg.tex)); return false; }
    if (l.hp === pkg.huella && !chocan(l.tex, pkg.tex)) {
      const faltan = Object.keys(pkg.tex).some((n) => !l.tex[n]);
      if (faltan) { await aplicar(e, pkg, l); igual(); anotar(); } else basar(comunes(l.tex, pkg.tex));
      return false;
    }
    const retrocedio = b && pkg.revision < b.revision; // la base de la página se restauró a un día anterior
    if (b && !e.conflicto && !retrocedio) {
      const localCambio = l.hp !== b.hp || chocan(l.tex, b.tex);
      if (pkg.huella === b.rhp && mismasTexturas(pkg.tex, b.rtex)) { // cambiaron solo las notas
        b.revision = pkg.revision; guardarNotas(e.archivo, pkg.notas); anotar();
        return false;
      }
      if (!localCambio) { poner(e, 'bajando'); await aplicar(e, pkg, l); igual(); return false; }
    }
    fs.mkdirSync(path.dirname(archivoConflicto(e.id)), { recursive: true });
    escribirSeguro(archivoConflicto(e.id), JSON.stringify(pkg));
    e.conflicto = { revision: pkg.revision, hp: l.hp, pc: resumen(l.project), pagina: { ...resumen(pkg.project), actualizado: p.actualizado } };
    anotar();
    poner(e, 'conflicto');
    return true;
  }
  const listo = (e) => { const c = cambios.get(e.id); return !c || ahora() - c.ultimo >= R.quieto || ahora() - c.desde >= R.maximo; };

  // --- ciclo -----------------------------------------------------------------------------------------------------

  let cola = Promise.resolve(), ocupado = false, parado = false, reloj = null;
  let enLinea = null, fallos = 0, siguiente = 0, ultimoCambio = ahora(), ultimoGesto = ahora(), ultimaConsulta = -Infinity, visible = true, ultima = null;
  /** Todo lo que lee y escribe pasa de a uno: el ciclo automático y lo que pide la persona. */
  const enCola = (fn) => { const r = cola.then(async () => { ocupado = true; try { return await fn(); } finally { ocupado = false; } }); cola = r.catch(() => {}); return r; };

  function deRed(x) {
    if (x instanceof cuenta.Desconectado) { enLinea = null; vistas.clear(); avisar(); return true; }
    if (!(x instanceof cuenta.ErrorRed)) return false;
    enLinea = false;
    siguiente = ahora() + Math.max(R.errores[Math.min(fallos++, R.errores.length - 1)], x.espera * 1000);
    avisar();
    return true;
  }
  async function ciclo(forzar = false) {
    if (!cuenta.conectada) return;
    try { await consultar(); } catch (x) { if (deRed(x)) return; throw x; }
    if (enLinea !== true) { enLinea = true; avisar(); }
    ultimaConsulta = ahora(); ultima = new Date().toISOString();
    let repetir = false;
    for (const e of [...enlaces()]) {
      if (parado) return;
      for (let vez = 0; ; vez++) {
        try { await procesar(e, forzar); } catch (x) {
          if (deRed(x)) return;
          if (x instanceof CambioEnMedio) { // alguien guardó justo ahora: se mira otra vez, con calma
            etag = null;
            if (vez < 2) { try { await consultar(); } catch (y) { if (deRed(y)) return; throw y; } continue; }
            repetir = true;
            if (cambios.has(e.id)) cambios.get(e.id).ultimo = ahora();
          } else { poner(e, 'problema', x.message); cambios.delete(e.id); }
        }
        break;
      }
      if (!['pendiente', 'al-dia'].includes(vistas.get(e.id)?.estado)) cambios.delete(e.id); // espera una decisión: no hay nada que apurar
    }
    fallos = 0;
    programar();
    if (repetir) siguiente = ahora() + R.quieto;
    avisar();
  }
  function programar() {
    const quieto = ahora() - ultimoCambio;
    siguiente = ahora() + (quieto < R.tramo1 ? R.cerca : quieto < R.tramo2 ? R.medio : R.lejos);
  }
  /** Cada 2 segundos, sin red: mira si cambió algo en el PC y si toca consultar la página. */
  function vigilar() {
    if (parado || ocupado || !cuenta.conectada) return;
    let subirYa = false;
    try {
      for (const e of enlaces()) {
        if (!e.base || e.conflicto) continue;
        const m = marca(e), c = cambios.get(e.id), previa = marcas.get(e.id);
        if (previa !== undefined && previa !== m) { cambios.set(e.id, { marca: m, desde: c?.desde ?? ahora(), ultimo: ahora() }); if (vistas.get(e.id)?.estado === 'al-dia') poner(e, 'pendiente'); }
        marcas.set(e.id, m);
        if (cambios.has(e.id) && listo(e)) subirYa = true;
      }
    } catch { /* un archivo a medio cambiar: se mira en la próxima vuelta */ }
    const presente = visible && ahora() - ultimoGesto < R.sinGestos;
    if (ahora() < siguiente && (enLinea === false || !subirYa)) return;
    if (!subirYa && !presente) return;
    void enCola(() => ciclo()).catch((x) => anotarFallo(x));
  }
  const marcas = new Map();
  /** Un error inesperado no detiene la sincronización ni deja datos en el registro. */
  function anotarFallo(x) { console.error('Sincronización:', x?.name, x?.code ?? ''); fallos++; siguiente = ahora() + R.errores[Math.min(fallos, R.errores.length - 1)]; avisar(); }

  // --- lo que pide la persona -----------------------------------------------------------------------------------------

  const buscar = (id) => { const e = enlaces().find((x) => x.id === id); if (!e) throw new Error('Ese proyecto ya no está vinculado con la página.'); return e; };
  /** Acción que necesita la página: primero la lista al día. */
  const conPagina = (fn) => enCola(async () => {
    if (!cuenta.conectada) throw new cuenta.Desconectado();
    try { await consultar(); enLinea = true; ultimaConsulta = ahora(); const r = await fn(); programar(); return r; } catch (x) {
      deRed(x);
      if (x instanceof CambioEnMedio) { etag = null; throw new Error('El proyecto cambió justo ahora. Revísalo e inténtalo de nuevo.'); }
      throw x;
    } finally { avisar(); }
  });
  /** Procesa un proyecto recién vinculado; si la página lo rechaza, queda como estaba. Sin red se reintenta solo. */
  async function estrenar(e) {
    try { await procesar(e, true); } catch (x) {
      if (x instanceof cuenta.ErrorRed || x instanceof cuenta.Desconectado) throw x;
      if (!e.base) soltar(e);
      throw x;
    }
    return e.archivo;
  }

  const acciones = {
    /** Pone en la página un proyecto del PC. */
    poner: (nombre) => conPagina(async () => {
      if (!existe(nombre)) throw new Error('Ese proyecto ya no está en el PC.');
      if (enlaces().some((e) => mismo(e.archivo, nombre))) throw new Error('Ese proyecto ya está en línea.');
      const e = { id: randomUUID(), archivo: nombre, origen: 'pc', base: null }, l = leerLocal(e);
      const suelto = remoto.proyectos.find((p) => p.nombre === l.project.name && !enlaces().some((x) => x.id === p.id));
      if (suelto) {
        const pkg = await bajar(suelto.id);
        if (pkg.huella !== l.hp) throw new Error(`En la página ya hay otro proyecto llamado «${suelto.nombre}», distinto del tuyo. Tráelo al PC o cámbiale el nombre a uno de los dos.`);
        e.id = suelto.id; // es el mismo: basta con vincularlos
      } else if (remoto.proyectos.length >= remoto.maximo) throw new Error(`Ya hay ${remoto.proyectos.length} proyectos en línea y el máximo es ${remoto.maximo}. Quita uno de la página para hacer lugar: seguirá en tu PC.`);
      enlaces().push(e);
      anotar();
      return estrenar(e);
    }),
    /** Trae al PC un proyecto que solo está en la página. */
    traer: (id) => conPagina(async () => {
      const p = enPagina(id);
      if (!p) throw new Error('Ese proyecto ya no está en la página.');
      if (enlaces().some((e) => e.id === id)) throw new Error('Ese proyecto ya está en tu PC.');
      const e = { id, archivo: null, origen: 'pagina', base: null }, nombre = nombreSeguro(p.nombre);
      if (existe(nombre) && !enlaces().some((x) => mismo(x.archivo, nombre))) {
        const pkg = await bajar(id), l = leerLocal(e, nombre);
        if (l.hp === pkg.huella) e.archivo = nombre;
      }
      enlaces().push(e);
      anotar();
      return estrenar(e);
    }),
    /** Quita la copia de la página. `visto`: cuántos enlaces dejan de funcionar y cuántos comentarios se borran, según se advirtió. */
    quitar: (id, visto) => conPagina(async () => {
      const e = buscar(id);
      let p = enPagina(id);
      if (!p) return soltar(e);
      if (e.conflicto) throw new Error('Primero elige qué versión conservar.');
      if (!leerLocal(e)) { // en el PC se borró: se guarda la última versión antes de quitar la única copia
        const pkg = await bajar(id);
        respaldar(e.archivo ?? nombreSeguro(pkg.project.name), pkg.project, 'quitado de la página');
        if (e.base) e.base.revision = pkg.revision; else e.base = { revision: pkg.revision, hp: '', tex: {}, rhp: pkg.huella, rtex: pkg.tex };
      } else {
        if (p.revision !== e.base?.revision) await procesar(e, true); // el PC se queda con lo último antes de quitarla
        p = enPagina(id);
        if (e.conflicto || !p || p.revision !== e.base?.revision) throw new Error('El PC todavía no tiene la última versión de la página. Revisa el proyecto e inténtalo de nuevo.');
      }
      const n = (v, uno, varios) => `${v} ${v === 1 ? uno : varios}`;
      if (p.enlaces !== visto.enlaces || p.comentarios !== visto.comentarios) throw new Error(`Se perderían ${n(p.enlaces, 'enlace compartido', 'enlaces compartidos')} y ${n(p.comentarios, 'comentario', 'comentarios')} de este proyecto. No se quitó nada: confirma de nuevo.`);
      e.quitando = true;
      anotar();
      try { await cuenta.pedir('DELETE', `/proyectos/${id}`, { cabeceras: { 'x-revision': String(e.base.revision), 'x-enlaces': String(visto.enlaces), 'x-comentarios': String(visto.comentarios) } }); } catch (x) {
        if (x instanceof cuenta.ErrorPagina && x.estado !== 404) { e.quitando = false; anotar(); etag = null; }
        if (!(x instanceof cuenta.ErrorPagina && x.estado === 404)) throw x;
      }
      remoto.proyectos = remoto.proyectos.filter((x) => x.id !== id); etag = null;
      soltar(e);
    }),
    /** Deja de sincronizar sin borrar nada de ningún lado. */
    separar: (id) => enCola(async () => { soltar(buscar(id)); avisar(); }),
    /** Falta en un lado: se vuelve a poner desde el otro. */
    reponer: (id) => conPagina(async () => {
      const e = buscar(id);
      if (enPagina(id)) { Object.assign(e, { archivo: null, alias: null, origen: 'pagina', base: null, enviando: null, conflicto: null }); anotar(); return estrenar(e); }
      if (!leerLocal(e)) throw new Error('Ese proyecto ya no está en ningún lado.');
      if (remoto.proyectos.length >= remoto.maximo) throw new Error(`Ya hay ${remoto.proyectos.length} proyectos en línea y el máximo es ${remoto.maximo}. Quita uno de la página para hacer lugar.`);
      Object.assign(e, { id: randomUUID(), origen: 'pc', base: null, enviando: null, conflicto: null }); vistas.delete(id); anotar();
      return estrenar(e);
    }),
    /** Cambiaron los dos lados. `opcion`: pc | pagina | ambas. `visto`: la pareja de versiones que se mostró. */
    resolver: (id, opcion, visto) => conPagina(async () => {
      const e = buscar(id);
      await procesar(e, false);
      if (!e.conflicto) return; // al mirar de nuevo ya coincidían
      if (visto !== versionConflicto(e)) throw new Error('Alguna de las dos versiones cambió mientras decidías. Mira de nuevo antes de elegir.');
      const pkg = JSON.parse(fs.readFileSync(archivoConflicto(id), 'utf8')), l = leerLocal(e), previo = e.conflicto, base = copia(e.base ?? null);
      e.conflicto = null;
      try {
        if (opcion === 'pc') {
          respaldar(e.archivo, comoEnPc(e, pkg.project), 'versión de la página');
          e.base = { revision: pkg.revision, hp: '', tex: comunes(l.tex, pkg.tex), rhp: pkg.huella, rtex: pkg.tex, items: huellasItems(l.catalogo) };
          e.enviando = null;
          await subir(e, l);
        } else if (opcion === 'pagina' || opcion === 'ambas') {
          if (opcion === 'ambas') { const n = nombreLibre(l.project.name, 'del PC'); escribirSeguro(libre(nombreSeguro(n)), JSON.stringify({ ...l.project, name: n }, null, 2)); }
          await aplicar(e, pkg, l);
        } else throw new Error('Elige qué versión conservar.');
      } catch (x) {
        // si alcanzó a guardarse, lo que falte sigue solo; si no, todo vuelve a como estaba y se puede elegir otra vez
        if (!(e.base?.hp && e.base.revision >= pkg.revision)) { e.base = base; e.conflicto = previo; }
        anotar();
        throw x;
      }
      borrarSiEsta(archivoConflicto(id));
      anotar();
      await procesar(e, true);
    }),
    sincronizar: () => enCola(() => ciclo(true)),
  };
  const versionConflicto = (e) => `${e.conflicto.revision}:${e.conflicto.hp}`;

  // --- para la ventana y la API local -----------------------------------------------------------------------------------

  function estado() {
    const lista = enlaces(), mios = new Set(lista.map((e) => e.id));
    return {
      sitio: cuenta.origen, conexion: cuenta.conectando ? 'conectando' : !cuenta.conectada ? (cuenta.revocada ? 'revocada' : 'no') : enLinea === false ? 'sin-conexion' : enLinea ? 'si' : 'abriendo',
      cuenta: cuenta.cuenta?.nombre ?? null, usados: remoto?.proyectos.length ?? null, maximo: remoto?.maximo ?? null, ultima, ocupado,
      proyectos: !cuenta.conectada ? [] : lista.map((e) => ({
        id: e.id, archivo: e.archivo, ...(vistas.get(e.id) ?? { estado: e.conflicto ? 'conflicto' : 'pendiente' }), nombre: enPagina(e.id)?.nombre ?? e.alias?.pagina ?? e.archivo,
        enlaces: enPagina(e.id)?.enlaces ?? 0, comentarios: enPagina(e.id)?.comentarios ?? 0, notas: e.archivo === null ? 0 : leerNotas(e.archivo).length, ...(e.conflicto ? { conflicto: { pc: e.conflicto.pc, pagina: e.conflicto.pagina, version: versionConflicto(e) } } : {}),
      })),
      soloPagina: !cuenta.conectada ? [] : (remoto?.proyectos ?? []).filter((p) => !mios.has(p.id)).map(({ id, nombre, actualizado, enlaces: n }) => ({ id, nombre, actualizado, enlaces: n })),
    };
  }

  const alConectar = () => { remoto = etag = null; fallos = 0; siguiente = 0; ultimoCambio = ultimoGesto = ahora(); return enCola(() => ciclo(true)).catch(anotarFallo); };
  return {
    estado, ...acciones,
    /** Abre el navegador y espera la autorización. */
    async conectar() { await cuenta.conectar(); await alConectar(); },
    cancelar: () => cuenta.cancelar(),
    async desconectar() { const ok = await cuenta.desconectar(); remoto = etag = null; enLinea = null; vistas.clear(); cambios.clear(); avisar(); return ok; },
    /** La ventana está a la vista o se usó. Al volver a ella se consulta enseguida. */
    presente(aLaVista) {
      const volvio = aLaVista && (!visible || ahora() - ultimoGesto > R.volver);
      visible = aLaVista;
      if (!aLaVista) return;
      ultimoGesto = ahora();
      if (volvio && cuenta.conectada && enLinea !== false && ahora() - ultimaConsulta > R.volver) siguiente = Math.min(siguiente, ahora());
    },
    /** La app le cambió el nombre a un proyecto (y a su archivo). */
    renombrado(antes, despues) {
      for (const lista of Object.values(anotado.cuentas)) for (const e of lista) if (mismo(e.archivo, nombreSeguro(antes))) {
        const notas = leerNotas(e.archivo);
        borrarSiEsta(archivoNotas(e.archivo));
        e.archivo = nombreSeguro(despues); e.alias = null;
        if (notas.length) guardarNotas(e.archivo, notas);
        anotar();
      }
    },
    /** Nombre para un proyecto nuevo o renombrado: uno en línea no se pisa con otro que se llame igual. */
    nombreSinPisar(nombre, actual = null) { return Object.values(anotado.cuentas).flat().some((e) => mismo(e.archivo, nombreSeguro(nombre)) && !(actual !== null && mismo(e.archivo, nombreSeguro(actual)))) ? nombreLibre(nombre, 'otro') : nombre; },
    arrancar() {
      reloj = setInterval(vigilar, R.vigilar);
      reloj.unref?.();
      if (cuenta.conectada) return alConectar();
      return Promise.resolve();
    },
    vigilar,
    /** Al salir: sube lo que esté esperando, sin retrasar el cierre más de unos segundos. */
    async cerrar() {
      clearInterval(reloj);
      const debe = cuenta.conectada && enLinea !== false && (ocupado || enlaces().some((e) => { try { const l = e.base && !e.conflicto && leerLocal(e); return l && l.hp !== e.base.hp && rechazados.get(e.id) !== l.hp; } catch { return false; } }));
      if (debe) await Promise.race([enCola(() => ciclo(true)).catch(() => {}), new Promise((ok) => { setTimeout(ok, R.cierre); })]);
      parado = true;
    },
  };
};
module.exports.MCAD_VERSION = MCAD_VERSION;
module.exports.RITMO = RITMO;
