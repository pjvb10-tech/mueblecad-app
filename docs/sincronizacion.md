# Sincronización entre el PC y la página

El PC guarda **todos** los proyectos, sin límite. De los que se marcan «En línea» hay además una copia en la página, hasta 10 a la vez, para verlos en el teléfono, compartirlos y trabajarlos con un agente aunque el PC esté apagado. Los agentes conectados al PC trabajan sobre todos los proyectos, también sin internet.

Solo existe en el programa instalado: necesita el almacén seguro del sistema. En Linux sin llavero no se ofrece.

## Uso

En **Proyectos** → **Conectar** se abre el navegador, se entra a la cuenta y se autoriza. Después, cada proyecto muestra cómo está:

| Estado | Qué significa |
|---|---|
| Solo en el PC | Sin copia en la página. «Poner en línea» la crea |
| En línea · al día | Los dos lados son iguales |
| En línea · por subir / Subiendo… / Bajando… | Hay cambios en camino |
| Sin conexión | Se sigue trabajando; se pone al día al volver la red |
| Dos versiones | Cambió en los dos lados: hay que elegir |
| Falta en el PC / Ya no está en la página | Se borró en un lado: hay que decidir |
| No se pudo sincronizar | Debajo dice por qué. No se cambió nada |

«Solo en la página» lista lo que está en línea y no en este PC; «Traer al PC» lo descarga. «Quitar de la página» comprueba que el PC tenga la última versión y advierte cuántos enlaces dejan de funcionar y cuántos comentarios se borran.

## Garantías

- **Nada se sobrescribe en silencio.** Si cambiaron los dos lados se guardan ambas versiones y se elige: la del PC, la de la página o las dos. La que no se elige queda en `respaldos/en-linea/`.
- **Borrar en un lado no borra en el otro.** Se pregunta. Si falta la carpeta de proyectos o un archivo está dañado, se avisa y no se toma como un borrado.
- **Antes de reemplazar un archivo del PC** se guarda una copia (las últimas 10 de cada proyecto). En la página, lo anterior queda en el historial.
- **Los enlaces y los comentarios** viven en la página y no se tocan al sincronizar.
- **Las notas** se escriben en la página; el PC conserva una copia en `en-linea/notas/` y la repone si el proyecto se vuelve a publicar.
- **Las imágenes** de la biblioteca nunca se reemplazan, porque las comparten otros proyectos: si llega otra con el mismo nombre, entra con uno nuevo. Las de más de 4 MB no suben, y se avisa.
- **Dos proyectos con el mismo nombre** no se pisan: el que llega se guarda como «… (de la página)».
- **Desconectar** no borra nada.

## Cómo funciona

`server/sincronizar.cjs` corre en el proceso de la aplicación. De cada pareja anota en `en-linea/estado.json` la última versión en que coincidieron: revisión de la página y huella del contenido (`server/huella.cjs`, la misma en los dos lados; no depende del orden de los campos). Con eso sabe qué lado cambió. **No compara fechas**, así que no importa si el reloj del PC está mal.

- **Cortes a la mitad**: antes de cada paso se anota lo que se va a hacer. El identificador de una copia nueva lo elige el PC, de modo que repetir la petición no crea dos.
- **Cambios simultáneos**: la página rechaza (409) todo lo que no parta de su última revisión. En el PC, la app, el servidor MCP y la sincronización se turnan con `.candado` (`server/candado.cjs`), un archivo que solo existe durante los milisegundos de «comprobar y guardar»; si un programa muere con él puesto, se libera a los 10 segundos. Un servidor MCP de una versión anterior no lo usa, pero sigue comprobando la fecha del archivo.
- **Escrituras**: archivo temporal, volcado a disco y cambio de nombre.
- **Al cerrar** el programa se intenta subir lo pendiente, con un máximo de 5 segundos.

### Conexión

OAuth con PKCE en el navegador del sistema y vuelta a un puerto libre de `127.0.0.1`, con estado secreto, un solo uso y 10 minutos de plazo. El permiso `proyectos:sincronizar` es propio, solo se entrega a programas del mismo equipo y no sirve en el MCP; tampoco el de un agente sirve aquí. Aparece en el panel, en «Agentes y programas conectados», y desconectarlo rige de inmediato.

En disco queda solo el token de renovación, cifrado con el almacén del sistema (`safeStorage`; en Windows, ligado al usuario), en `cuenta-en-linea.json` dentro de la carpeta de ajustes de la aplicación. No llega a la ventana, a los proyectos, a los registros ni al MCP. Como con cualquier programa, eso no protege de otro que ya corra con el mismo usuario.

`MUEBLECAD_SITIO` cambia la página (solo https, o este equipo para probar).

### Rutas (`online/servidor/sincronizar.ts`)

`GET /api/sincronizar/estado` (con ETag), `GET|PUT|DELETE …/proyectos/:id` y `GET|PUT …/proyectos/:id/texturas/:archivo`. Toda escritura lleva `x-revision`; quitar exige además `x-enlaces` y `x-comentarios`, lo que se le advirtió a la persona. No hizo falta una migración.

### Ritmo y consumo

| Situación | Consulta a la página |
|---|---|
| Hubo un cambio hace menos de 2 minutos | cada 10 s |
| hace menos de 10 minutos | cada 30 s |
| después | cada 15 minutos, y al volver a la ventana |
| 30 minutos sin tocar el programa, o minimizado | ninguna; solo se sube lo que cambie en el PC |

Los cambios del PC se suben cuando el archivo lleva 20 segundos quieto, o a lo más cada 3 minutos mientras se trabaja sin parar. Sin cambios, la respuesta es un 304 vacío.

Estimación por PC (calculada con esos tiempos, no medida en producción; Neon se duerme a los 5 minutos y usa el cómputo mínimo de 0,25):

| Uso | Peticiones | Neon despierto |
|---|---|---|
| 1 hora editando sin parar | hasta unas 400 | 1 hora = 0,25 horas de cómputo |
| 1 hora abierto, con un solo cambio al principio | unas 35 | unos 30 minutos |
| Abierto y olvidado | unas 30 en total | unos 25 minutos, y nada más |
| Minimizado sin cambios | 0 | 0 |

Con 3 horas de edición diaria, 22 días al mes, son unas 17 de las 100 horas de cómputo gratuitas; se comparten con el visor y los agentes que estén abiertos a la vez. Cada bajada descarga el proyecto comprimido completo.
