# Actualizaciones del programa

Solo en la aplicación instalada en Windows. Al abrir (y cada 12 horas) consulta las publicaciones de GitHub; si hay una versión nueva, el botón de la versión, al final de la barra superior, pasa a decir «Actualizar a x.y.z». **Nada se descarga ni se instala sin aceptarlo.** La consulta automática se puede desactivar en ese mismo diálogo.

Al instalar: espera a que se guarde lo último, sube lo pendiente si hay proyectos en línea (hasta 5 s), cierra MuebleCAD, instala y lo vuelve a abrir. Los agentes conectados por programa usan el mismo ejecutable, así que el instalador los cierra: se avisa antes y hay que reiniciarlos.

## Seguridad

El instalador no tiene firma digital de Windows, así que quien pudiera cambiar los archivos publicados podría repartir otro programa. Para impedirlo, cada versión lleva `actualizacion.json`: versión, tamaño y SHA-512 del instalador, firmados con Ed25519. El programa (`electron/firma.cjs`, `actualizador.cjs`):

- solo cree en ese manifiesto, firmado por una clave de `electron/claves-actualizacion.json`; `latest.yml` no se usa;
- no acepta la misma versión ni una anterior;
- comprueba el instalador al terminar la descarga y otra vez justo antes de ejecutarlo;
- **sin clave pública en ese archivo, la función queda desactivada.**

La clave privada no está en GitHub: entrar a la cuenta no basta para publicar una actualización válida. No protege la primera instalación, que se descarga a mano, ni un equipo ya comprometido.

## Activarlo (una sola vez)

1. Elegir una carpeta fuera del repositorio y crear la clave: `node build/firmar.cjs clave C:\ruta\privada\mueblecad-firma.pem`. Con contraseña: definir antes `MUEBLECAD_CLAVE_FRASE`.
2. Guardar una copia de respaldo del archivo. Si se pierde, las copias instaladas no podrán actualizarse solas y habrá que instalar a mano una versión con otra clave.
3. Poner la clave **pública** que muestra en `electron/claves-actualizacion.json`: `["…"]`.
4. Publicar e instalar a mano la primera versión que la incluya.

## Publicar una versión

1. Subir `version` en `package.json` (solo x.y.z) y correr `npm run dist`.
2. `node build/firmar.cjs publicar C:\ruta\privada\mueblecad-firma.pem` (novedades opcionales en `MUEBLECAD_NOTAS`).
3. Crear la publicación `vX.Y.Z` como la más reciente con `MuebleCAD-Setup.exe` y `actualizacion.json`, de la misma compilación. Volver a compilar cambia el instalador: hay que firmar otra vez.

Para cambiar de clave: publicar una versión, firmada con la anterior, que lleve las dos públicas; después firmar con la nueva y quitar la vieja.
