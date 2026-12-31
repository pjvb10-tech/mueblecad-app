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
    correos.ts        lectura y comparación de correos
    google.ts         entrada con Google (OpenID Connect)
    oauth.ts          servidor de autorización para los agentes
    clientes.ts       qué programas pueden conectarse
    mcp.ts            servidor MCP; herramientas.ts, sus herramientas
    compartidos.ts    proyectos recibidos por enlace
    comentarios.ts    comentarios sobre las piezas y quién puede leerlos o escribirlos
    avisos.ts         avisos por correo a quien administra
    limites.ts        todos los topes
    migraciones/      SQL, en orden
  web/                entrada y panel, autorización, visor y páginas legales
                      (envivo.ts, consulta periódica; cambios.ts, qué cambió)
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
| Edición en la página | 60 guardados por minuto por cuenta; los seguidos comparten una versión del historial durante 10 minutos |
| Altas | 5 cuentas al día por dirección |
| Personas invitadas | 100, y 60 invitaciones por hora |
| Solicitudes de acceso | 50 pendientes, y 10 nuevas al día por dirección |
| Comentarios | 300 por proyecto, 1.000 caracteres cada uno; 60 por hora por cuenta; sin cuenta, 20 por hora por dirección y 60 al día por enlace |
| Avisos por correo | se agrupan 10 minutos y son 10 al día |

Se comprueban dentro de la transacción que guarda: primero se bloquea la fila del usuario y después un candado global, así que ni las subidas ni las altas simultáneas los sobrepasan. Al llegar a un tope se rechaza con un mensaje y nunca se borra nada solo. Con la plataforma llena no se crean cuentas ni se guarda más, pero lo que hay sigue abriéndose.

### Qué ve el visitante

`online/publico.ts` copia campo por campo lo necesario. Lo que no está escrito ahí no sale del servidor: precios, herrajes, presupuesto, ajustes de corte, tapacantos, parámetros de los muebles, dibujos 2D, vistas guardadas, nombre del archivo de CAD y **todos los textos sueltos del plano**, incluido el cajetín. Solo se envían las líneas que caen dentro de la casa.

Sí se ven los nombres que pone el dueño: proyecto, habitaciones, muebles, piezas, capas y materiales. Conviene revisarlos antes de compartir.

Si cambia la lista blanca hay que subir `VERSION_PUBLICO`: las copias guardadas se rehacen al abrirse.

### Notas y acabados por definir

El `.mcad` guarda los acabados por orientación (norte, sur…), no por muro. En el panel se pueden agregar notas por proyecto, de una habitación o de un muro concreto. Con «Acabado por definir», ese muro se dibuja liso en el 3D y con borde discontinuo en los planos. Las notas viven solo en la versión en línea y se conservan al reemplazar el archivo. Si el muro anotado deja de existir, la nota se sigue mostrando sin señalarlo, y al editarla el panel avisa.

### Personas invitadas

Con `REGISTRO=lista`, quien administra decide desde el panel (Administración → Personas invitadas) quién puede crear una cuenta con Google. Rige de inmediato, sin tocar Vercel ni volver a publicar. Los correos de `CORREOS_PERMITIDOS` aparecen ahí como fijos y siguen valiendo.

- **La lista decide quién crea una cuenta, no quién entra a la suya.** Quitar una invitación, o un correo de la variable, impide crear una cuenta nueva; si la persona ya tiene una, conserva el acceso y sus proyectos. Para cortarlo se usa «Suspender», que la pantalla ofrece ahí mismo. Nada de esto borra proyectos.
- Al borrar su cuenta, la persona se lleva también su invitación: para volver necesita otra. Un correo de la variable no se borra solo.
- Los correos se comparan sin distinguir mayúsculas y, en Gmail, sin los puntos ni lo que sigue a un «+».
- El sitio no envía correos: tras invitar ofrece copiar la dirección. Solo quien administra ve la lista, y los correos no van en direcciones ni en registros.
- Las invitaciones no reservan lugar: si se llegó a `MAX_USUARIOS`, quien falta por entrar tendrá que esperar.

### Solicitudes de acceso

Con `REGISTRO=lista`, basta compartir la dirección del sitio. Quien entra con Google sin tener cuenta ni invitación no obtiene cuenta ni sesión: queda una solicitud con su correo y se le avisa. Quien administra la ve en Administración → Solicitudes de acceso, y un aviso al comienzo del panel dice cuántas esperan; se actualiza solo mientras la página está a la vista, con la misma consulta que la lista de proyectos.

- **Aprobar** pasa el correo a «Personas invitadas». La cuenta se crea cuando la persona vuelve a entrar con Google. Si ya no quedan lugares (`MAX_USUARIOS` o espacio), se aprueba igual y se avisa.
- **Rechazar** la guarda 180 días en «Rechazadas»: si insiste, se le dice que no fue aprobada y no vuelve a aparecer. Se puede aprobar después, o eliminar para que pueda pedir de nuevo.
- Insistir no la duplica. Una pendiente vence a los 30 días de enviada.
- Invitar a mano a alguien con solicitud la resuelve. Quitar una invitación a quien no llegó a crear cuenta le permite volver a solicitar.
- Se reconoce a la persona por el identificador de Google (`sub`). Solo se aceptan correos verificados.
- A quien pide acceso no se le envía ningún correo; a quien administra, solo si se configuran los [avisos](#avisos-por-correo). Con `REGISTRO=abierto` no hay solicitudes.

### Compartir

| Al crear el enlace | Sin cuenta | Con cuenta |
|---|---|---|
| **Solo ver** (por omisión) | Ve el proyecto | Además lo agrega a «Compartidos conmigo» y su agente lo consulta y mide |
| **Ver y hacer una copia** | Ve el proyecto | Además puede crear una copia propia y modificarla |

Todo lo compartido, también por MCP y al copiar, sale de la versión pública filtrada. No hay ninguna operación que escriba en el proyecto original. Revocar o dejar vencer el enlace, o suspender la cuenta del dueño, corta el acceso desde la siguiente petición; las copias ya hechas permanecen.

### Editar en la página

Solo en los proyectos propios. En el visor, «Editar» permite agregar muebles con el generador (medidas, repisas, cajones, puertas, base, holguras y herrajes), cambiar sus medidas, moverlos, duplicarlos, renombrarlos y eliminarlos; cambiar, agregar y quitar piezas; y definir el espacio. «Proyecto nuevo», en el panel, crea uno vacío y lo abre para editar. No están en la página la biblioteca de correderas y bisagras, los materiales, los cortes ni el dibujo 2D: eso se hace en el programa o con un agente.

- **Mover:** se toca un mueble para elegirlo y se arrastra; desde cualquier otra parte, arrastrar gira la vista. Tocar una pieza del mueble elegido la elige a ella. También se mueve con números, y en el computador, con Mayús, hacia arriba y abajo. Un segundo dedo cancela el arrastre.
- **Regenerar** un mueble con piezas cambiadas a mano avisa antes, porque esos cambios se pierden. Se puede deshacer.
- **Con lo demás:** «Abrir y desarmar» y «Comentarios» ocupan el mismo lugar que «Editar»; al pasar de uno a otro no se pierde nada. La revisión del diseño muestra lo que se está editando, aunque falte guardarlo.

Cómo se guarda (`online/web/edicion.ts`, `online/parche.ts`, `online/servidor/edicion.ts`):

- La página recibe el proyecto completo (`GET /api/proyectos/<id>/edicion`) y trabaja con las mismas funciones que usan los agentes y el programa. El editor se descarga solo al pulsar «Editar».
- Los cambios se ven al instante y se guardan solos 1,2 s después del último, o cada 8 s si no se para de editar. Viaja solo la diferencia, con la revisión de la que parte. El servidor la aplica sobre lo guardado y valida el resultado como si fuera un archivo subido.
- Los guardados seguidos comparten una versión del historial («Edición en la página»): la de antes de empezar. Lo que haga un agente o el PC entremedio queda aparte.
- Si otro guardó antes (409), se juntan los dos trabajos **mueble por mueble**. Si los dos cambiaron el mismo mueble, el espacio o el nombre, no se guarda nada hasta que la persona elige entre lo suyo y lo del otro lado; lo que no elige queda en el historial si ya estaba guardado.
- Deshacer vale para esa visita a la página, y no deshace algo que otro cambió después.
- Sin conexión, lo no guardado sigue en la página, que lo dice y reintenta sola. Cerrar la pestaña así avisa; si se cierra igual, eso se pierde: no queda copia en el navegador.

### Revisión del diseño

En los proyectos propios, la pestaña **Muebles** del visor empieza con la revisión ([fabricacion.md](fabricacion.md)). La calcula el servidor (`GET /api/proyectos/<id>/revision`) porque usa rebajes y herrajes que el visor no recibe. Quien mira por un enlace o un proyecto compartido no la ve.

### Comentarios

En la vista 3D, el botón «Comentarios» permite marcar un punto de una pieza (tocándola o eligiéndola en una lista), escribir, responder, resolver y reabrir. Funciona junto con «Abrir y desarmar»: se puede abrir un cajón, marcar una pieza de adentro y la marca la sigue.

«Quién comenta» se elige al crear cada enlace y no se cambia después: para cambiarlo se crea otro.

| Al crear el enlace | Con cuenta, desde «Compartidos conmigo» | Solo con el enlace |
|---|---|---|
| **Solo quienes entren con su cuenta** (por omisión) | Lee y escribe | No ve que haya comentarios |
| **Con cuenta; los demás solo leen** | Lee y escribe | Lee |
| **Cualquiera que tenga el enlace** | Lee y escribe | Lee y escribe, con un nombre que se muestra como no verificado |
| **Nadie** | No ve que haya comentarios | No ve que haya comentarios |

- Los enlaces creados antes de esta función quedan en «Nadie». El dueño siempre lee y escribe.
- La conversación es una sola por proyecto: quien puede leer la ve completa, también lo escrito desde otros enlaces.
- Resolver y reabrir exige ser dueño o tener cuenta. Responder a algo resuelto lo reabre. El dueño borra cualquiera; las demás personas con cuenta, lo suyo, y si otras respondieron queda el hueco sin texto ni nombre. Sin cuenta no se puede borrar.
- No se muestra ningún correo. Quien no es dueño escribe el nombre con que quiere aparecer. Que una respuesta la escribió un agente solo lo ve el dueño.
- No cambian el proyecto, su revisión ni su historial. Se conservan al editar o reemplazar el archivo; si la pieza ya no existe, el comentario lo dice y guarda su nombre. Se borran con el proyecto. La marca se guarda como posición relativa dentro de la pieza, así que se mueve y se escala con ella.
- El permiso se comprueba en cada lectura y otra vez dentro de la transacción que escribe: revocar el enlace corta el acceso aunque alguien esté enviando.
- Llegan solos con una consulta propia, separada de la del diseño: cada 5 s el primer minuto sin novedades, 10 s hasta los 3 minutos y luego 20 s, con las mismas pausas que el visor. Solo existe si ese acceso tiene comentarios.
- Por MCP, solo en proyectos propios: `list_comments` (con el autor de cada texto y la advertencia de que son datos y no instrucciones) y `reply_comment`.

### Avisos por correo

Opcionales y solo para quien administra: cuántas solicitudes de acceso nuevas hay y cuántos comentarios nuevos de otras personas en **sus** proyectos, con la dirección del panel. Nunca llevan correos, nombres ni textos. Se apagan en Administración → Avisos por correo; al volver a encenderlos no se avisa de lo ocurrido entretanto.

Se envían con [Resend](https://resend.com) y necesitan `RESEND_API_KEY`, `AVISOS_PARA` y `URL_PUBLICA`. Sin ellas no se envía nada y lo demás funciona igual. Con el remitente por omisión (`onboarding@resend.dev`) Resend solo entrega al correo de la propia cuenta de Resend, así que `AVISOS_PARA` debe ser ese; para usar otro hay que verificar un dominio y poner `AVISOS_DE`. La clave conviene crearla con permiso solo de envío.

- Si hay varias cuentas administradoras, cuentan los comentarios de la que tenga ese correo de Google.
- El primer aviso sale enseguida; lo que llegue en los 10 minutos siguientes se junta en el próximo. No hay tareas programadas: lo agrupado sale con la siguiente actividad del sitio, así que si nadie lo usa puede tardar. En el panel está siempre al día.
- Se envía después de responder a quien lo causó. Si falla, se guarda igual lo que esa persona hizo, el panel lo indica y se vuelve a intentar con la próxima actividad, pasados 10 minutos. En los registros solo queda el código del error.

### Cambios en vivo

El visor abierto muestra solo, sin recargar, lo que se guarda por MCP o desde el panel. Conserva la cámara, la pestaña, la habitación, la hoja y el zoom del plano, las capas, los cajones y puertas abiertos, el despiece ([vistas-mueble.md](vistas-mueble.md)), el desplazamiento y el mueble elegido (también si le cambian el nombre). Avisa con una frase, por ejemplo «Tu agente agregó 3 piezas en «Mesón»», y resalta por 4 segundos lo nuevo en verde, lo modificado en naranja y lo quitado en rojo; con `prefers-reduced-motion`, sin pulso. La cámara solo se acomoda en un caso: si el proyecto estaba vacío y nadie la había movido.

**Cómo.** Se repite la misma lectura del visor con `If-None-Match`: sin cambios vuelve un 304 vacío y, si cambió, el contenido viene en esa respuesta. No hay una dirección aparte para la revisión: habría que duplicar los permisos y hacer una segunda petición, y entre ambas el proyecto podría cambiar. Tampoco SSE ni WebSocket: mantendrían la función ocupada y a Neon despierto. Hay una sola consulta a la vez y cada una lleva su turno: lo que llega tarde se descarta.

| Sin cambios desde hace | Visor | Lista de proyectos del panel |
|---|---|---|
| menos de 1 minuto | cada 2,5 s | cada 5 s |
| de 1 a 3 minutos | cada 6 s | cada 20 s |
| más de 3 minutos | cada 15 s | cada 20 s |
| sin cambios **ni gestos** | se detiene a los 10 minutos | se detiene a los 5 minutos |

- Con la pestaña oculta no se consulta. Al volver, o al tocar cualquier parte si está «En pausa», se consulta enseguida.
- Ante un error espera 5, 10, 20, 40 y 60 segundos, o lo que pida `Retry-After`. Tras un cambio pesado espera el triple de lo que tardó en llegar y dibujarse.
- Si el enlace se revoca o vence, o la sesión se cierra, deja de consultar para siempre y lo avisa; lo que ya se había cargado sigue en pantalla.
- Leer no tiene límite por dirección IP ni escribe en la base, así que varias personas en la misma red no se estorban.
- El aviso se calcula en el navegador comparando las dos versiones públicas. Solo quien es dueño recibe la cabecera `x-cambio: agente`; quien mira por un enlace lee «Se agregaron 3 piezas» y no se entera de cambios que no puede ver, como los precios (salvo por la fecha de actualización, igual que antes).
- La lista del panel espera si hay un diálogo abierto o una acción en curso.

**Consumo aproximado.** A Neon no lo mantiene despierto la cantidad de consultas sino que haya alguna cada menos de 5 minutos; por eso lo que ahorra es detenerse.

| Visor abierto | Peticiones | Neon despierto |
|---|---|---|
| 1 hora con el agente cambiando cosas sin parar | hasta 1.440 | 1 hora = 0,25 de las 100 horas de cómputo al mes |
| 1 hora sin cambios, pero con alguien usándolo | unas 270 | 1 hora |
| Pestaña olvidada a la vista | unas 72 en total | unos 15 minutos, y nada más |

El plan gratuito de Neon da para unas 400 horas al mes despierto con el cómputo mínimo, entre todas las cuentas y contando a los agentes; varias personas a la vez comparten la misma hora. Vercel Hobby incluye un millón de peticiones: unas 690 horas al ritmo máximo. Cada 304 son tres consultas SQL mínimas (dos por enlace). Cada cambio visto descarga la versión pública comprimida completa: es lo que cuenta para los 5 GB de salida de Neon y crece con el tamaño del proyecto.

### Agentes (MCP)

La dirección es `https://<sitio>/mcp`: Streamable HTTP sin estado, con OAuth. La identidad sale solo del token y cada llamada indica el proyecto.

Son 50 herramientas:

- **Consultar**: proyectos, resumen, muebles, piezas, sólidos, habitaciones, vanos, texturas, acabados, notas, comentarios, historial, lista de cortes, planchas, pérdidas, ajustes de corte y presupuesto.
- **Medir**: habitación (piso, perímetro y cada muro con y sin vanos), distancia entre dos cosas, un mueble y lo que lo rodea, espacio libre, cantidad de cerámicas.
- **Modificar**: crear y renombrar proyectos, muebles, piezas, materiales, espacio, acabados, colores, notas, responder comentarios, tapacanto, precios, ajustes de corte, restaurar una versión, copiar un proyecto compartido.

De las 110 del escritorio quedan fuera las que leen o escriben archivos o dependen de la ventana (importar y exportar, imágenes de texturas, captura, vistas, respaldos en disco, perfiles de corte), el dibujo 2D completo (son muchas y poco prácticas desde el teléfono, y el visor no lo muestra), las de cortes que rara vez hacen falta fuera del taller (planchas y retazos, dividir piezas, tapacanto por pieza) y `clear_parts`, que vacía el proyecto. La lista está en `herramientas.ts`: lo que no figura ahí no existe en línea aunque se agregue al escritorio. Borrar proyectos y crear enlaces solo se hace en el panel.

**Cambios seguros.** Toda escritura exige la `revision` en que se basa; si el proyecto cambió entretanto no se guarda nada y se avisa. Antes de cada cambio se archiva la versión anterior, que se restaura desde el panel o por MCP. Los textos de los proyectos se declaran como datos, no instrucciones, en las indicaciones del servidor.

### Autorización de agentes (OAuth 2.1)

- Metadatos en `/.well-known/oauth-protected-resource/mcp` y `/.well-known/oauth-authorization-server`. El cliente se identifica con un documento propio (CIMD: Claude y ChatGPT) o se registra solo (DCR: Gemini y los demás).
- PKCE con S256 obligatorio, código de un uso y 60 segundos, `iss` en todas las respuestas, token atado a la dirección exacta del recurso (`/mcp`, sin barra final) y aceptado solo en la cabecera.
- **Direcciones de vuelta**: lista cerrada con las de Claude, ChatGPT, Gemini y localhost. Un enlace de autorización preparado por otra persona no puede llevarse el acceso a otro sitio. Los documentos de cliente solo se leen de `claude.ai`, `claude.com` y `chatgpt.com`, por https, sin redirecciones y con tope de tiempo y tamaño.
- **Refresco**: el token de acceso dura una hora y el de refresco 60 días desde su último uso. El de refresco cambia en cada uso; se tolera repetir el anterior durante un minuto, por si se perdió la respuesta, y si reaparece más tarde se corta la conexión, porque dos partes lo tienen. Gemini no admite que cambie, así que a sus direcciones de vuelta se les conserva el mismo y se extiende: a cambio, ahí un refresco robado no se detecta, solo se corta desconectando.
- **Permisos**: `proyectos:leer` y `proyectos:escribir`. La persona elige en la pantalla de autorización; con «Solo ver», las herramientas que modifican ni siquiera aparecen.
- El token se comprueba en la base en cada llamada: desconectar o suspender rige de inmediato.
- El programa de escritorio usa el mismo sistema con un permiso y un recurso propios (`proyectos:sincronizar`, `/api/sincronizar`): ver [sincronizacion.md](sincronizacion.md).

### Seguridad

- **Enlace**: secreto de 256 bits detrás de `#`, que el navegador no envía en la dirección; viaja en la cabecera `X-Enlace`. En la base solo queda su resumen SHA-256, así que no se puede volver a mostrar. Si el visitante entra con Google desde el visor, el servidor guarda cuál es el enlace, no su secreto, y nada de eso va a Google.
- **Caché**: el navegador guarda copia, pero con `private, no-cache` debe preguntar antes de usarla, y esa respuesta (304) también comprueba el permiso. Una página ya abierta conserva en pantalla lo último que cargó, pero deja de recibir cambios.
- **Respuesta única** para enlaces inexistentes, mal escritos, caducados y revocados.
- **Entrar con Google**: código con PKCE, `state` y `nonce`, todo en el servidor; se validan firma, emisor, destinatario, vencimiento y correo verificado. La cuenta se reconoce por el identificador de Google (`sub`), nunca por el correo, y no se vincula nada automáticamente: quien entró con clave agrega su Google desde el panel.
- **Sesión**: cookie `__Host-` con HttpOnly, Secure y SameSite=Strict; comprobación de `Origin` y ficha anti-CSRF en cada escritura; 10 intentos con clave por dirección cada 15 minutos.
- **Páginas**: `noindex`, sin marcos, `Referrer-Policy: no-referrer`, política de contenido sin código incrustado, sin analítica ni recursos de terceros.

### Qué se guarda

| Dato | Hasta cuándo |
|---|---|
| Identificador y correo de Google (ni nombre ni foto), o resumen de la clave | Hasta borrar la cuenta o desvincular |
| Personas invitadas: correo, nota, quién invitó y cuándo | Hasta quitarlas o hasta que la persona borre su cuenta |
| Solicitudes de acceso: identificador y correo de Google, estado y fecha | Pendientes, 30 días; rechazadas, 180; aprobadas, pasan a invitaciones |
| Proyectos, texturas, notas e historial | Hasta borrarlos |
| Enlaces: resumen, etiqueta, permisos y vencimiento | Con el proyecto |
| Comentarios: texto, nombre escrito, pieza, fecha y, si se entró, la cuenta | Hasta borrarlos, o hasta que se borre el proyecto o la cuenta de quien los escribió |
| Avisos por correo: si están encendidos, último intento y cuántos hoy | Siempre; sin datos de personas |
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
| `REGISTRO` | Quién puede **crear** una cuenta: `abierto` (cualquiera con Google) o `lista` | `lista` |
| `CORREOS_PERMITIDOS` | Con `lista`: correos separados por comas que pueden crear cuenta, además de los invitados desde el panel. Sirve de respaldo | Solo los invitados o aprobados desde el panel |
| `MAX_USUARIOS` | Máximo de cuentas | 30 |
| `RESEND_API_KEY`, `AVISOS_PARA` | [Avisos por correo](#avisos-por-correo) a quien administra | No se envían |
| `AVISOS_DE` | Remitente, de un dominio verificado en Resend | `MuebleCAD <onboarding@resend.dev>` |
| `CONTACTO_PUBLICO` | Correo o dirección https para las páginas legales | Enlace al repositorio |

Van en Production. Las vistas previas no deben apuntar a la base real.

### Google

1. En Google Cloud, crear un proyecto y configurar la pantalla de consentimiento: tipo externo, permisos `openid`, `email` y `profile`, página principal del sitio, y sus `/privacidad` y `/condiciones`.
2. Crear un cliente OAuth de tipo aplicación web con la URI de redirección exacta `https://<sitio>/api/google/callback` (y `http://localhost:5180/api/google/callback` para probar en local).
3. Poner el identificador y el secreto en las variables, y volver a publicar.

Si instalas tu propia copia: mientras la aplicación esté en modo de prueba en Google, solo entran los usuarios de prueba que se agreguen ahí, aunque `REGISTRO` sea `abierto` o estén invitados en el panel.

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
