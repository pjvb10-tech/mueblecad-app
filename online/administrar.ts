import { abrirPg } from './servidor/bd';
import { nuevaClave } from './servidor/dueno';
import { migrar } from './servidor/migrar';

/** Tareas sobre la base publicada, con DATABASE_URL en el entorno: `npm run online:admin -- migrar` y `npm run online:admin -- clave`. */
const [tarea, nombre = 'dueño'] = process.argv.slice(2);
const url = process.env.DATABASE_URL;
if (!url || !['migrar', 'clave'].includes(tarea)) {
  console.error('Uso: DATABASE_URL=… npm run online:admin -- migrar | clave [nombre]');
  process.exit(1);
}
const bd = await abrirPg(url);
try {
  if (tarea === 'migrar') console.log(`Migraciones aplicadas: ${(await migrar(bd)).join(', ') || 'ninguna, ya estaba al día'}`);
  else console.log(`Clave de «${nombre}»: ${await nuevaClave(bd.q, nombre)}\nGuárdala: no se vuelve a mostrar. Las sesiones anteriores quedaron cerradas.`);
} finally { await bd.cerrar(); }
