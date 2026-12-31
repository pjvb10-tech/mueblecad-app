# MuebleCAD en línea

Un sitio donde cada persona entra con Google y tiene sus propios proyectos `.mcad`:

- los comparte con un enlace secreto, revocable y de **solo lectura**, que se abre en el celular sin instalar nada ni registrarse: 3D, planos acotados y lista de muebles;
- conecta su propio agente (Claude, ChatGPT, Gemini u otro) por **MCP remoto** para que consulte, mida y modifique.

La aplicación de escritorio, su API local, su MCP y el instalador no usan nada de esto.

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

Solo escucha en este equipo (127.0.0.1): el enlace local no se puede abrir desde un teléfono. Toma las mismas variables de entorno que la versión publicada; sin ellas, el botón de Google aparece deshabilitado y se entra con la clave.

## Cómo está hecho

```
online/
  construir.ts        genera .vercel/output (páginas, función y rutas)
  local.ts            servidor local con PGlite, sobre esa misma carpeta
  administrar.ts      migraciones y clave de la base publicada
  publico.ts          lista blanca: lo único que recibe un visitante
  medidas.ts          mediciones para los agentes
  servidor/
    app.ts            rutas, sesión y visor
    proyectos.ts      única puerta para leer y escribir proyectos (panel y agentes)
    cuentas.ts        altas, vínculo con Google, borrado y administración
    google.ts         entrada con Google (OpenID Connect)
    oauth.ts          servidor de autorización para los agentes
    clientes.ts       qué programas pueden conectarse
    mcp.ts            servidor MCP; herramientas.ts, sus herramientas
    compartidos.ts    proyectos recibidos por enlace
    limites.ts        todos los topes
    migraciones/      SQL, en orden
  web/                entrada y panel, autorización, visor y páginas legales
```

- **Se reutiliza** `src/core`, el visor 3D (`src/web/viewer.ts`) y las herramientas del MCP de escritorio (`server/mcp*.ts`), que trabajan sobre un proyecto en memoria.
- **Salida de Vercel (Build Output API)** en lugar de una carpeta `api/`: el proyecto importa TypeScript sin extensiones y las funciones de `api/` no resuelven eso en módulos ES. La función se compila en un solo archivo, y el servidor local ejecuta exactamente ese archivo con las mismas rutas y cabeceras.
- **Base de datos**: Postgres con el paquete `pg`; en local, PGlite detrás de la misma interfaz `BD`. Todo se guarda ahí, comprimido.

### Topes

Están en `online/servidor/limites.ts`; el máximo de proyectos es la constante `MAX_PROYECTOS_POR_USUARIO`.

| Tope | Valor |
|---|---|
| Proyectos por usuario | 10 |
| Espacio por cuenta, con historial y texturas | 25 MB; 100 MB para quien administra (`usuarios.tope_bytes` lo cambia por cuenta) |
| Cuentas | 30 (`MAX_USUARIOS`) |
| Espacio de toda la plataforma | 700 MB |
| Proyecto al subir | 4 MB comprimido, 24 MB sin comprimir, 10.000 piezas |
| Proyecto con texturas e historial | 15 MB; el historial, 5 MB |
| Historial | las últimas 10 versiones y la primera de cada uno de los últimos 10 días |
| Agentes conectados | 20 por cuenta |
| Llamadas de agentes | 60 por minuto cada uno, 100 por minuto y 3.000 por día entre todos los de una cuenta |
| Altas | 5 cuentas al día por dirección |

Se comprueban dentro de la transacción que guarda: primero se bloquea la fila del usuario y después un candado global, así que ni las subidas ni las altas simultáneas los sobrepasan. Al llegar a un tope se rechaza con un mensaje y nunca se borra nada solo. Con la plataforma llena no se crean cuentas ni se guarda más, pero lo que hay sigue abriéndose.

### Qué ve el visitante

`online/publico.ts` copia campo por campo lo necesario. Lo que no está escrito ahí no sale del servidor: precios, herrajes, presupuesto, ajustes de corte, tapacantos, parámetros de los muebles, dibujos 2D, vistas guardadas, nombre del archivo de CAD y **todos los textos sueltos del plano**, incluido el cajetín. Solo se envían las líneas que caen dentro de la casa.

Sí se ven los nombres que pone el dueño: proyecto, habitaciones, muebles, piezas, capas y materiales. Conviene revisarlos antes de compartir.

Si cambia la lista blanca hay que subir `VERSION_PUBLICO`: las copias guardadas se rehacen al abrirse.

### Notas y acabados por definir

El `.mcad` guarda los acabados por orientación (norte, sur…), no por muro. En el panel se pueden agregar notas por proyecto, de una habitación o de un muro concreto. Con «Acabado por definir», ese muro se dibuja liso en el 3D y con borde discontinuo en los planos. Las notas viven solo en la versión en línea y se conservan al reemplazar el archivo. Si el muro anotado deja de existir, la nota se sigue mostrando sin señalarlo, y al editarla el panel avisa.

### Compartir

| Al crear el enlace | Sin cuenta | Con cuenta |
|---|---|---|
| **Solo ver** (por omisión) | Ve el proyecto | Además lo agrega a «Compartidos conmigo» y su agente lo consulta y mide |
| **Ver y hacer una copia** | Ve el proyecto | Además puede crear una copia propia y modificarla |

Todo lo compartido, también por MCP y al copiar, sale de la versión pública filtrada. No hay ninguna operación que escriba en el proyecto original. Revocar o dejar vencer el enlace, o suspender la cuenta del dueño, corta el acceso desde la siguiente petición; las copias ya hechas permanecen.

### Agentes (MCP)

La dirección es `https://<sitio>/mcp`: Streamable HTTP sin estado, con OAuth. La identidad sale solo del token y cada llamada indica el proyecto.

Son 45 herramientas:

- **Consultar**: proyectos, resumen, muebles, piezas, sólidos, habitaciones, vanos, texturas, acabados, notas, historial, lista de cortes, planchas, pérdidas, ajustes de corte y presupuesto.
- **Medir**: habitación (piso, perímetro y cada muro con y sin vanos), distancia entre dos cosas, un mueble y lo que lo rodea, espacio libre, cantidad de cerámicas.
- **Modificar**: crear y renombrar proyectos, muebles, piezas, materiales, espacio, acabados, colores, notas, tapacanto, precios, ajustes de corte, restaurar una versión, copiar un proyecto compartido.

De las 110 del escritorio quedan fuera las que leen o escriben archivos o dependen de la ventana (importar y exportar, imágenes de texturas, captura, vistas, respaldos en disco, perfiles de corte), el dibujo 2D completo (son muchas y poco prácticas desde el teléfono, y el visor no lo muestra), las de cortes que rara vez hacen falta fuera del taller (planchas y retazos, dividir piezas, tapacanto por pieza) y `clear_parts`, que vacía el proyecto. La lista está en `herramientas.ts`: lo que no figura ahí no existe en línea aunque se agregue al escritorio. Borrar proyectos y crear enlaces solo se hace en el panel.

**Cambios seguros.** Toda escritura exige la `revision` en que se basa; si el proyecto cambió entretanto no se guarda nada y se avisa. Antes de cada cambio se archiva la versión anterior, que se restaura desde el panel o por MCP. Los textos de los proyectos se declaran como datos, no instrucciones, en las indicaciones del servidor.

### Autorización de agentes (OAuth 2.1)

- Metadatos en `/.well-known/oauth-protected-resource/mcp` y `/.well-known/oauth-authorization-server`. El cliente se identifica con un documento propio (CIMD: Claude y ChatGPT) o se registra solo (DCR: Gemini y los demás).
- PKCE con S256 obligatorio, código de un uso y 60 segundos, `iss` en todas las respuestas, token atado a la dirección exacta del recurso (`/mcp`, sin barra final) y aceptado solo en la cabecera.
- **Direcciones de vuelta**: lista cerrada con las de Claude, ChatGPT, Gemini y localhost. Un enlace de autorización preparado por otra persona no puede llevarse el acceso a otro sitio. Los documentos de cliente solo se leen de `claude.ai`, `claude.com` y `chatgpt.com`, por https, sin redirecciones y con tope de tiempo y tamaño.
- **Refresco**: el token de acceso dura una hora y el de refresco 60 días desde su último uso. El de refresco cambia en cada uso; se tolera repetir el anterior durante un minuto, por si se perdió la respuesta, y si reaparece más tarde se corta la conexión, porque dos partes lo tienen. Gemini no admite que cambie, así que a sus direcciones de vuelta se les conserva el mismo y se extiende: a cambio, ahí un refresco robado no se detecta, solo se corta desconectando.
- **Permisos**: `proyectos:leer` y `proyectos:escribir`. La persona elige en la pantalla de autorización; con «Solo ver», las herramientas que modifican ni siquiera aparecen.
- El token se comprueba en la base en cada llamada: desconectar o suspender rige de inmediato.

### Seguridad

- **Enlace**: secreto de 256 bits detrás de `#`, que el navegador no envía en la dirección; viaja en la cabecera `X-Enlace`. En la base solo queda su resumen SHA-256, así que no se puede volver a mostrar. Si el visitante entra con Google desde el visor, el servidor guarda cuál es el enlace, no su secreto, y nada de eso va a Google.
- **Caché**: el navegador guarda copia, pero con `private, no-cache` debe preguntar antes de usarla, y esa respuesta (304) también comprueba el permiso. Una página ya abierta sigue en pantalla hasta recargarla.
- **Respuesta única** para enlaces inexistentes, mal escritos, caducados y revocados.
- **Entrar con Google**: código con PKCE, `state` y `nonce`, todo en el servidor; se validan firma, emisor, destinatario, vencimiento y correo verificado. La cuenta se reconoce por el identificador de Google (`sub`), nunca por el correo, y no se vincula nada automáticamente: quien entró con clave agrega su Google desde el panel (con registro por lista, ese correo también debe estar en ella).
- **Sesión**: cookie `__Host-` con HttpOnly, Secure y SameSite=Strict; comprobación de `Origin` y ficha anti-CSRF en cada escritura; 10 intentos con clave por dirección cada 15 minutos.
- **Páginas**: `noindex`, sin marcos, `Referrer-Policy: no-referrer`, política de contenido sin código incrustado, sin analítica ni recursos de terceros.

### Qué se guarda

| Dato | Hasta cuándo |
|---|---|
| Identificador y correo de Google (ni nombre ni foto), o resumen de la clave | Hasta borrar la cuenta o desvincular |
| Proyectos, texturas, notas e historial | Hasta borrarlos |
| Enlaces: resumen, etiqueta, permiso y vencimiento | Con el proyecto |
| Agentes: nombre, permisos, conexión y último uso; tokens como resumen | Desconectados, 7 días |
| Entradas con Google a medio camino | 10 minutos |
| Contadores de uso y resúmenes de direcciones IP | 2 días |

Lo vencido se limpia al entrar, al registrar o al autorizar un agente; no hay tareas programadas. Si esto cambia, hay que actualizar `online/web/privacidad.html`.

## Pruebas

`npm test` incluye `online/*.test.ts`. Para correr las del servidor contra un Postgres real, con conexiones simultáneas de verdad (**vacían las tablas**: usar una base desechable, distinta para cada archivo):

```
PRUEBA_PG_URL=postgres://… npx tsx --test online/oauth.test.ts
```

El Google de las pruebas es simulado (`online/pruebas.ts`).

## Publicar

### Variables

| Variable | Para qué | Si falta |
|---|---|---|
| `DATABASE_URL` | Base de Neon, dirección *pooled* con `sslmode=require`. También en el equipo al usar `online:admin` | No funciona |
| `URL_PUBLICA` | Dirección del sitio, por ejemplo `https://ejemplo.vercel.app`. Es la identidad del servidor ante los agentes: **si cambia, hay que volver a conectarlos** | La de producción que informa Vercel |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Entrar con Google | El botón queda deshabilitado; se entra con clave |
| `REGISTRO` | `abierto` (cualquier cuenta de Google) o `lista` | `lista` |
| `CORREOS_PERMITIDOS` | Con `lista`: correos separados por comas. Se comprueba en cada entrada | No entra nadie con Google |
| `MAX_USUARIOS` | Máximo de cuentas | 30 |
| `CONTACTO_PUBLICO` | Correo o dirección https para las páginas legales | Enlace al repositorio |

Van en Production. Las vistas previas no deben apuntar a la base real.

### Google

1. En Google Cloud, crear un proyecto y configurar la pantalla de consentimiento: tipo externo, permisos `openid`, `email` y `profile`, página principal del sitio, y sus `/privacidad` y `/condiciones`.
2. Crear un cliente OAuth de tipo aplicación web con la URI de redirección exacta `https://<sitio>/api/google/callback` (y `http://localhost:5180/api/google/callback` para probar en local).
3. Poner el identificador y el secreto en las variables, y volver a publicar.

Mientras la aplicación esté en modo de prueba en Google, solo entran los usuarios de prueba que se agreguen ahí, aunque `REGISTRO` sea `abierto`.

### Primera vez

1. **Neon**: proyecto gratuito, Postgres 15 o posterior, en la región de las funciones (São Paulo; se cambia en `construir.ts`).
2. **Tablas y clave**, desde este equipo, con `DATABASE_URL` en el entorno:
   ```
   npm run online:admin -- migrar
   npm run online:admin -- clave
   ```
   La clave se muestra una sola vez y la primera cuenta creada así administra la plataforma. Repetir el segundo comando la cambia y cierra sus sesiones.
3. **Vercel**: importar el repositorio (`vercel.json` ya indica cómo instalar y construir) y poner las variables.

### Al actualizar

**Primero migrar y después publicar.** Las migraciones solo agregan, y el código anterior sigue funcionando sobre la base ya migrada. La 002 deja como administradoras, con 100 MB, a las cuentas que existan al aplicarla.

A tener en cuenta con los planes gratuitos: Neon se suspende a los 5 minutos sin uso, así que la primera apertura tarda algo más; si se agota la cuota, se muestra «El servicio no está disponible por ahora». El plan Hobby de Vercel es para uso personal, no comercial.

## Licencias

Lo agregado es compatible con GPL-3.0-or-later y no se incluye en la aplicación de escritorio: `pg` y `jose` (MIT) van en la función publicada, junto con el SDK de MCP y `zod` (MIT), y `@electric-sql/pglite` (Apache-2.0) se usa solo en local y en las pruebas. Quien abre el visor recibe el código JavaScript de MuebleCAD, que está bajo la GPL: la página de Condiciones enlaza al código fuente, que debe corresponder a lo publicado.
