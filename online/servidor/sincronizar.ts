import { gunzipSync, gzipSync } from 'node:zlib';
import { parseCatalog } from '../../src/core/finish';
import { isTextureName } from '../../src/core/floor';
import { MCAD_FORMAT, MCAD_VERSION } from '../../src/core/mcad';
import huellas from '../../server/huella.cjs';
import { leerNotas, texturasUsadas } from '../publico';
import type { BD } from './bd';
import { contar, Fallo, json, leerCuerpo } from './comun';
import type { Limites } from './limites';
import type { OAuth } from './oauth';
import { abrirMcad, UUID, type Estado, type Proyectos } from './proyectos';
import { resumen } from './seguridad';

/** Tipo de una imagen por sus primeros bytes (no se confía en el nombre). */
export function tipoImagen(b: Buffer): string | null {
  if (b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (b.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/**
 * Lo que usa el programa de escritorio para mantener iguales un proyecto del PC y su copia en línea (server/sincronizar.cjs). Todo exige el token
 * de sincronización, y toda escritura dice de qué revisión parte: si la copia cambió entretanto responde 409 y no guarda nada.
 */
export function crearSincronizar(bd: BD, lim: Limites, proyectos: Proyectos, oauth: OAuth) {
  const cambio = (revision: number, error = 'La copia en línea cambió. No se guardó nada.') => json({ error, revision }, 409);
  const vigentes = "(select count(*)::int from enlaces e where e.proyecto_id = p.id and e.revocado is null and (e.caduca is null or e.caduca > now()))";

  const comentados = "(select count(*)::int from comentarios c where c.proyecto_id = p.id and c.texto <> '')";

  /** Proyecto, catálogo y notas del cuerpo: un .mcad con dos campos más. */
  function recibido(cuerpo: Buffer) {
    const project = abrirMcad(cuerpo, lim);
    const d = JSON.parse((cuerpo[0] === 0x1f ? gunzipSync(cuerpo, { maxOutputLength: lim.mcad }) : cuerpo).toString('utf8'));
    const notas = leerNotas(d.notas ?? [], lim);
    if (typeof notas === 'string') throw new Fallo(422, notas);
    return { project, catalogo: parseCatalog(d.catalogo), notas };
  }
  /** Lo que el PC anota tras guardar: la revisión y qué quedó exactamente en el servidor. */
  const guardado = async (id: string, revision: number, huella: string, estado = 200) => json({ revision, huella, texturas: await proyectos.texturasDe(id) }, estado);

  return async function atender(req: Request, base: string, partes: string[]): Promise<Response> {
    const a = await oauth.acceso(req, base, oauth.recursoSincronizar(base));
    if (!a) return json({ error: 'Este PC ya no está conectado a la cuenta.' }, 401, { 'www-authenticate': 'Bearer error="invalid_token"' });
    const u = a.usuario, m = req.method, [seccion, id, sub, extra] = partes, es = (metodo: string, largo: number) => m === metodo && partes.length === largo;
    // leer no escribe en la base ni tiene límite: es la consulta que se repite
    if (m !== 'GET' && await contar(bd.q, `sinc:${a.conexion}`, 60) > lim.mcpPorMinuto) throw new Fallo(429, 'Demasiados cambios seguidos. Se reintenta en un minuto.');

    if (seccion === 'estado' && es('GET', 1)) {
      const [c] = await bd.q('select id, coalesce(google_correo, nombre) as nombre from usuarios where id = $1', [u]);
      const filas = await bd.q(`select p.id, p.nombre, p.revision, p.actualizado, ${vigentes} as enlaces, ${comentados} as comentarios from proyectos p where p.usuario_id = $1 order by p.creado, p.id`, [u]);
      const datos = { cuenta: c, maximo: lim.proyectos, imagen: lim.imagen, proyectos: filas }, etag = `"${resumen(JSON.stringify(datos)).slice(0, 32)}"`;
      return req.headers.get('if-none-match')?.replace(/^W\//, '') === etag ? new Response(null, { status: 304, headers: { etag, 'cache-control': 'no-store' } }) : json(datos, 200, { etag });
    }
    if (seccion !== 'proyectos' || !id || !UUID.test(id)) throw new Fallo(404, 'No existe.');
    const vista = Number(req.headers.get('x-revision') ?? NaN);
    const suyo = async () => (await bd.q(`select revision, ${vigentes} as enlaces, ${comentados} as comentarios from proyectos p where id = $1 and usuario_id = $2`, [id, u]))[0] as { revision: number; enlaces: number; comentarios: number } | undefined;

    if (es('GET', 2)) {
      const p = await proyectos.leer(u, id);
      const d = { formato: MCAD_FORMAT, version: MCAD_VERSION, project: p.project, id, revision: p.revision, actualizado: p.actualizado, catalogo: p.catalogo, notas: p.notas, huella: huellas.huella(p.project, p.catalogo), texturas: await proyectos.texturasDe(id) };
      return new Response(new Uint8Array(gzipSync(JSON.stringify(d), { level: 6 })), { headers: { 'content-type': 'application/json; charset=utf-8', 'content-encoding': 'gzip', 'cache-control': 'no-store' } });
    }
    if (es('GET', 4) && sub === 'texturas' && isTextureName(extra)) {
      const [t] = await bd.q('select t.tipo, t.datos from texturas t join proyectos p on p.id = t.proyecto_id where p.id = $1 and p.usuario_id = $2 and t.archivo = $3', [id, u, extra]);
      if (!t) throw new Fallo(404, 'No existe.');
      return new Response(new Uint8Array(t.datos), { headers: { 'content-type': t.tipo, 'cache-control': 'no-store' } });
    }
    if (!Number.isInteger(vista) || vista < 0) throw new Fallo(400, 'Falta la revisión de la que parte el cambio.');

    if (es('PUT', 2)) {
      const d = recibido(await leerCuerpo(req, lim.cuerpo));
      const p = await suyo();
      if (p ? p.revision !== vista : vista !== 0) { if (p) return cambio(p.revision); throw new Fallo(404, 'Ese proyecto ya no está en la página.'); }
      if (!p) {
        const { usadas } = texturasUsadas(d.project, []);
        const e: Estado = { ...d, catalogo: d.catalogo.filter((c) => usadas.includes(c.id)) };
        // el id lo elige el PC: si la respuesta se pierde, al repetir se encuentra la misma copia en vez de crear otra
        try { await proyectos.crear(u, e, [], id); } catch (x) { if ((x as { code?: string }).code === '23505') return cambio((await suyo())?.revision ?? 0); throw x; }
        return guardado(id, 1, huellas.huella(e.project, e.catalogo), 201);
      }
      try {
        const r = await proyectos.modificar(u, id, { revision: vista, motivo: 'Cambios hechos en el PC' }, (e) => {
          e.project = d.project;
          const { usadas } = texturasUsadas(e.project, []);
          e.catalogo = [...d.catalogo.filter((c) => usadas.includes(c.id)), ...e.catalogo.filter((c) => !d.catalogo.some((n) => n.id === c.id))];
          return huellas.huella(e.project, e.catalogo);
        });
        return guardado(id, r.revision, r.resultado);
      } catch (x) { if (x instanceof Fallo && x.estado === 409) return cambio((await suyo())?.revision ?? 0); throw x; }
    }
    if (es('PUT', 4) && sub === 'texturas') {
      if (!isTextureName(extra)) throw new Fallo(422, 'El nombre de la imagen no es válido.');
      const datos = await leerCuerpo(req, lim.imagen), tipo = tipoImagen(datos);
      if (!tipo) throw new Fallo(422, `«${extra}» no es una imagen PNG, JPG o WebP.`);
      try { return json({ revision: (await proyectos.textura(u, id, { archivo: extra, tipo, datos }, vista)).revision }); } catch (x) { if (x instanceof Fallo && x.estado === 409) return cambio((await suyo())?.revision ?? 0); throw x; }
    }
    if (es('DELETE', 2)) {
      // solo se quita exactamente lo que el PC ya tiene, y sabiendo cuántos enlaces y comentarios se pierden (viven solo en la página)
      const visto = (n: string) => { const v = Number(req.headers.get(n) ?? NaN); return Number.isInteger(v) ? v : -1; };
      const r = await bd.q(`delete from proyectos p where p.id = $1 and p.usuario_id = $2 and p.revision = $3 and ${vigentes} = $4 and ${comentados} = $5 returning p.id`, [id, u, vista, visto('x-enlaces'), visto('x-comentarios')]);
      if (r.length) return json({ ok: true });
      const p = await suyo();
      if (!p) throw new Fallo(404, 'Ese proyecto ya no está en la página.');
      return json({ error: p.revision !== vista ? 'La copia en línea cambió. No se quitó nada.' : 'Cambió la cantidad de enlaces o de comentarios. No se quitó nada.', revision: p.revision }, 409);
    }
    throw new Fallo(404, 'No existe.');
  };
}
