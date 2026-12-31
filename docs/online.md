# MuebleCAD en línea (etapa 1)

El dueño sube un proyecto `.mcad` y crea un enlace secreto, revocable y de **solo lectura**. Quien lo recibe lo abre en el celular, sin instalar nada ni registrarse: ve la casa en 3D, los planos acotados y la lista de muebles.

Estado: construido y probado en local. **No está publicado.** La aplicación de escritorio, su API local, el MCP y el instalador no usan nada de esto.

## Probarlo en este equipo

No hace falta Vercel, Neon ni Docker:

```
npm run online:local
```

Muestra la dirección del panel (`http://localhost:5180/`) y, la primera vez, la clave de acceso. Con un proyecto ya cargado y un enlace listo:

```
npm run online:local -- --subir "C:\ruta\Casa.mcad" --texturas "C:\ruta\MuebleCAD\texturas"
```

| Opción | Para qué |
|---|---|
| `--datos <carpeta>` | Dónde guardar la base. Por omisión, `~/.mueblecad-online` |
| `--puerto <n>` | 5180 por omisión |
| `--nueva-clave` | Cambia la clave y cierra las sesiones abiertas |
| `--subir <archivo>` | Sube el proyecto, o reemplaza el que tenga el mismo nombre, y crea un enlace de 30 días |
| `--texturas <carpeta>` | Completa las texturas del proyecto subido (`catalogo.json` e imágenes) |
| `--notas <archivo.json>` | Pone las notas del proyecto subido: `[{ "texto", "hab", "muro", "porDefinir" }]` |

Solo escucha en este equipo (127.0.0.1): el enlace local no se puede abrir desde un teléfono.

## Cómo está hecho

```
online/
  construir.ts        genera .vercel/output (páginas, función y rutas)
  local.ts            servidor local con PGlite, sobre esa misma carpeta
  administrar.ts      migraciones y clave de la base publicada
  publico.ts          lista blanca: lo único que recibe un visitante
  servidor/           API, seguridad, topes, acceso a datos y migraciones SQL
  web/                panel del dueño (index.html) y visor (ver.html)
```

- **Se reutiliza** `src/core` (lectura y validación del `.mcad`, habitaciones, vanos, acabados) y el visor 3D `src/web/viewer.ts`, que recibió opciones de solo lectura; sin ellas funciona igual que antes.
- **Salida de Vercel (Build Output API)** en lugar de una carpeta `api/`: el proyecto importa TypeScript sin extensiones y las funciones de `api/` no resuelven eso en módulos ES. Así la función se compila en un solo archivo, y el servidor local ejecuta exactamente ese archivo con las mismas rutas y cabeceras.
- **Base de datos**: Postgres con el paquete `pg`. En local, PGlite (Postgres compilado a WebAssembly) detrás de la misma interfaz `BD`. Todo se guarda ahí, comprimido; no hace falta Vercel Blob.
- **Para las etapas siguientes** ya queda todo separado por `usuario_id`, la clave es opcional en `usuarios` y cada proyecto lleva un número de `revision`. Nada más de esas etapas está construido.

### Topes

Están en `online/servidor/limites.ts`; el máximo de proyectos es la constante `MAX_PROYECTOS_POR_USUARIO`.

| Tope | Valor |
|---|---|
| Proyectos por usuario | 10 |
| Proyecto al subir | 4 MB comprimido, 24 MB sin comprimir |
| Imagen | 4 MB |
| Proyecto con sus texturas | 15 MB |
| Total por usuario | 100 MB |
| Enlaces vigentes por proyecto | 20 |
| Notas por proyecto | 30, de 200 caracteres |

El servidor los comprueba dentro de una transacción que bloquea la fila del usuario: las subidas simultáneas pasan de a una y no pueden dejar 11 proyectos. Al llegar al tope se rechaza con un mensaje; nunca se borra nada solo. Reemplazar un proyecto no cuenta como uno nuevo.

### Qué ve el visitante

`online/publico.ts` copia campo por campo lo necesario. Lo que no está escrito ahí no sale del servidor: precios, herrajes, presupuesto, ajustes de corte, tapacantos, parámetros de los muebles, dibujos 2D, vistas guardadas, nombre del archivo de CAD y **todos los textos sueltos del plano**, incluido el cajetín. Solo se envían las líneas que caen dentro de la casa.

Sí se ven los nombres que pone el dueño: proyecto, habitaciones, muebles, piezas, capas y materiales. Conviene revisarlos antes de compartir.

Si cambia la lista blanca hay que subir `VERSION_PUBLICO`: las copias guardadas se rehacen al abrirse.

### Notas y acabados por definir

El `.mcad` guarda los acabados por orientación (norte, sur…), no por muro. En el panel se pueden agregar notas por proyecto, de una habitación o de un muro concreto. Con «Acabado por definir», ese muro se dibuja liso en el 3D y con borde discontinuo en los planos. Las notas viven solo en la versión en línea y se conservan al reemplazar el archivo. Si el muro anotado deja de existir, la nota se sigue mostrando sin señalarlo, y al editarla el panel avisa.

### Seguridad

- **Enlace**: secreto de 256 bits detrás de `#`, que el navegador no envía en la dirección; viaja en la cabecera `X-Enlace`. En la base solo queda su resumen SHA-256, así que no se puede volver a mostrar: si se pierde, se crea otro.
- **Revocación y caché**: el navegador guarda copia, pero con `private, no-cache` debe preguntar antes de usarla, y esa respuesta (304) también comprueba el enlace. Revocar rige desde la siguiente carga; una página ya abierta sigue en pantalla hasta recargarla.
- **Respuesta única** para enlaces inexistentes, mal escritos, caducados y revocados.
- **Dueño**: clave aleatoria de 256 bits guardada como resumen; cookie `__Host-` con HttpOnly, Secure y SameSite=Strict; comprobación de `Origin` y ficha anti-CSRF en cada escritura; 10 intentos por dirección cada 15 minutos.
- **Páginas**: `noindex`, `Referrer-Policy: no-referrer`, política de contenido sin código incrustado, sin analítica ni recursos de terceros.

## Pruebas

`npm test` incluye `online/*.test.ts`. Para correr las del servidor contra un Postgres real, con conexiones simultáneas de verdad (**vacía las tablas**: usar una base desechable):

```
PRUEBA_PG_URL=postgres://… npx tsx --test online/online.test.ts
```

## Publicarlo más adelante

1. **Neon**: crear un proyecto gratuito (Postgres 15 o posterior). Conviene la región más cercana a quienes lo usarán y elegir la misma para las funciones de Vercel. Copiar la dirección *pooled*, con `sslmode=require`.
2. **Tablas y clave**, desde este equipo, con `DATABASE_URL` en el entorno (no guardarla en el repositorio):
   ```
   npm run online:admin -- migrar
   npm run online:admin -- clave
   ```
   La clave se muestra una sola vez. Repetir el segundo comando la cambia y cierra las sesiones.
3. **Vercel**: importar el repositorio. `vercel.json` ya indica cómo instalar y construir. Usar Node 22 o posterior.
4. **Variable** `DATABASE_URL` en el proyecto de Vercel, solo en Production. Las vistas previas no deben apuntar a la base real.
5. **Comprobar** en la dirección publicada: entrar, subir, abrir el enlace desde un teléfono, revocarlo y ver que deja de abrir.
6. Al actualizar con migraciones nuevas, repetir `migrar` **antes** de publicar.

| Variable | Dónde | Obligatoria |
|---|---|---|
| `DATABASE_URL` | Vercel, y en el equipo al usar `online:admin` | Sí |

A tener en cuenta con los planes gratuitos: Neon se suspende a los 5 minutos sin uso, así que la primera apertura tarda algo más; si se agota la cuota, el visor y el panel muestran «El servicio no está disponible por ahora». Una casa completa con una textura pesa unos 150 KB (más 0,6 MB del visor, que no salen de Neon) y se descarga una vez por dispositivo mientras no cambie. El plan Hobby de Vercel es para uso personal, no comercial.

## Licencias

Lo agregado es compatible con GPL-3.0-or-later y no se incluye en la aplicación de escritorio: `pg` (MIT) va en la función publicada y `@electric-sql/pglite` (Apache-2.0) se usa solo en local y en las pruebas. Quien abre el visor recibe el código JavaScript de MuebleCAD, que está bajo la GPL: al publicarlo hay que ofrecer también el código fuente correspondiente.
