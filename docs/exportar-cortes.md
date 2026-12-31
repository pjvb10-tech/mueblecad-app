# Exportar cortes para tiendas, talleres y optimizadores

Pestaña **Cortes → «Exportar para tienda/taller…»**. Cada lugar pide su archivo: aquí se elige o se arma una *plantilla* que dice qué columnas lleva, en qué orden, con qué unidades y en qué formato. La vista previa muestra las primeras filas y avisa de lo que se perdería (cantos o notas sin columna, redondeos, materiales mezclados).

Código: `src/core/cutTemplates.ts` (modelo y tablas), `cutExport.ts` (formatos), `cutPdf.ts`, `xlsx.ts`, `cutImport.ts`, `src/web/cutExportUi.ts`, `server/plantillasCorte.cjs` y `server/mcpCutExport.ts`. Las filas salen de `cutRows()` (`src/core/cutRows.ts`).

## Qué se puede configurar

- **Formato**: CSV, TXT (con separador o columnas alineadas), TSV, Excel `.xlsx`, OpenDocument `.ods`, HTML imprimible, PDF A4, JSON, PTX (experimental) o rellenar el Excel de la tienda.
- **Medidas**: «Largo» y «Ancho» pueden ser los terminados (con canto) o los de corte; también hay columnas fijas de cada tipo para poner ambos. Por omisión van las **de corte**, que son las terminadas mientras no actives el descuento de tapacanto ni una sobremedida en [Cortes](cortes.md). Si las dos difieren, se avisa cuál lleva el archivo. Pregunta en la tienda cuál espera: es el error más caro.
- **Números**: mm, cm o m; decimales; coma o punto decimal; quitar ceros finales. El espesor tiene su propia unidad. Los espesores de canto van siempre en mm.
- **Archivo**: separador, comillas, UTF-8 con o sin BOM, Windows-1252, fin de línea, con o sin títulos, filas previas, nombre del archivo.
- **Filas**: juntar piezas iguales o una por pieza; orden; todo junto, un archivo por material o una hoja por material (Excel, ODS, PDF, HTML, JSON).
- **Cantos**: por lado (L1, L2, A1, A2), por par o combinados; como cantidad, espesor, sí/no, X o código propio (`0.4 = TC04`, `* = {lado}`). La columna combinada admite `2L 1A`, `L1+L2+A1`, `1110` o una tabla propia (`2-2 = 4C`).
- **Veta**: un código para «a lo largo», «a lo ancho» y «libre», y la opción de que el largo siga siempre la veta (intercambia medidas y cantos).
- **Filtro** por mueble y material.
- **Marcas** para filas previas, celdas sueltas, valores fijos y nombre de archivo: `{proyecto} {cliente} {obra} {fecha} {material} {espesor} {plancha_largo} {plancha_ancho} {plancha_veta} {plancha_cantidad} {sierra} {total}`. `{material}` y los datos de plancha quedan vacíos si el archivo mezcla materiales. La sierra y las planchas son las que rigen para ese material; una fila previa con datos de plancha se repite por cada medida disponible.

Cliente, obra y fecha están vacíos por omisión y **no** se guardan en la plantilla (solo en ese navegador), para poder compartirla sin datos personales.

## Mis plantillas

Las de fábrica no se modifican: al guardar se crea una copia. Se pueden duplicar, renombrar, borrar, guardar en un archivo `.plantilla.json` e importar (importar nunca reemplaza una existente). Se guardan en `<datos>/plantillas-corte/<id>.json`; una plantilla de tienda lleva dentro su Excel, así que el archivo también puede contener los datos que ese Excel traía (autor, por ejemplo).

## Rellenar el Excel de la tienda

«Usar el Excel de la tienda…» → elegir el `.xlsx` o `.xlsm` (hasta 8 MB). Se proponen hoja, fila y columnas por los títulos; **revísalas**. Las «celdas sueltas» sirven para el encabezado (`B3 = {cliente}`).

Se modifica solo el contenido de las celdas asignadas; las demás hojas, estilos, validaciones, formatos condicionales, celdas combinadas, imágenes, macros y protección se copian tal cual. Las filas nuevas heredan el estilo de la primera.

- Nunca se escribe sobre una celda con **fórmula** ni en la parte tapada de una celda combinada: se avisa.
- Si un valor no está en la **lista desplegable** de la tienda, se avisa. No se revisan las listas basadas en nombres definidos o fórmulas, ni otros tipos de validación.
- Con «última fila utilizable», si las piezas no caben se detiene con un error en vez de pisar lo de abajo.

**No se conserva o no se ajusta:**

- Los resultados guardados de las fórmulas quedan viejos hasta abrir el archivo en Excel, que las recalcula. Si la tienda lo lee con otro programa, ábrelo y guárdalo antes en Excel.
- Las tablas de Excel, los rangos de fórmulas y las áreas de impresión no crecen con las filas de más (para las tablas se avisa).
- Si una celda tenía texto con varios formatos dentro, el valor nuevo toma el formato de la celda.
- Una firma digital del libro deja de ser válida.
- El formato de la tienda manda en lo que se ve: una celda sin decimales muestra 601 aunque guarde 600,5.
- No se admiten `.xls` antiguos ni archivos con contraseña de apertura: guárdalos antes como `.xlsx`.

## Plantillas de fábrica y sus fuentes

Genéricas: **Lista simple**, **Con cantos por lado**, **Con el espesor de cada canto**, **Tipo optimizador (CSV)** y **Hoja para el taller (PDF)**.

Las de programas existen solo cuando hay documentación pública. **Ninguna se probó en el programa de destino**; haz una importación de prueba y compara cantidades y medidas.

| Plantilla | Fuente | Alcance |
|---|---|---|
| Opticutter (planchas) | [Manual de importación](https://opticutter.com/public/doc/import) y su [CSV de ejemplo](https://opticutter.com/images/public/impex/sheet-import.csv) (oficial) | Claves N, M, K, S y P. Un archivo por material. El formato no tiene cantos; no se envían recortes de borde. |
| MaxCut (CSV) | [Cómo importar un CSV](https://knowledge.maxcutsoftware.com/doc/how-to-import-a-csv-file-into-a-maxcut-job) y su [CSV de ejemplo](https://examplecsvfile.maxcutsoftware.com) (oficial) | Un subconjunto de sus columnas, con sus títulos. El nombre del canto (`0.4mm Edging`) y el material deben existir en tu MaxCut. No se incluye «Include Edging Thickness»: indícalo al importar. |
| OptiCut (CSV) | [Guía de Wood Designer](https://wooddesigner.org/help-centre/opticut-create-cutting-list/) (distribuidor) | Material, cantidad, referencia, alto, ancho y veta (0/1/2). El orden se confirma en la ventana *Format* de OptiCut. Sin cantos. |
| CutList Optimizer (CSV) | [Exportador de código abierto](https://github.com/bluekeyes/Fusion360-ExportCutlist/blob/main/lib/format.py) y [artículo](https://productdesignonline.com/tips-and-tricks/adventures-in-panel-cutting/) (terceros) | Length, Width, Qty, Material, Label, Enabled. No se incluye la veta porque no encontramos documentado qué dirección es H o V. |
| Cut Rite / PTX | Ayuda de Cut Rite V12 publicada por Magi-Cut: [ejemplo](https://www.magi-cut.co.uk/files/html/V12webhelp/mct1502.htm), [reglas](https://www.magi-cut.co.uk/files/html/V12webhelp/mct1404.htm) e [importación](https://www.magi-cut.co.uk/files/html/V12webhelp/ptx01.htm) | **Experimental.** Solo HEADER, JOBS, PARTS_REQ y MATERIALS. La especificación completa («Interface Guide») no la encontramos en público: el significado de cada posición se deduce del ejemplo. Los parámetros de sierra van vacíos. Sin planchas, patrones, cantos ni notas. |

Sin documentación pública suficiente, y por eso sin plantilla propia: CutList Plus, Ardis, Lepton, corteperfecto y los formularios de tiendas concretas. Para ellos usa «Tipo optimizador» si el programa deja asignar columnas, o rellena el Excel que te den.

## Traer una lista de cortes

«Traer una lista de cortes (CSV/Excel)…» crea piezas planas a partir de CSV, TXT, TSV o Excel. Se detectan separador, codificación, fila de títulos y columnas, y todo se puede corregir. `1.800` en mm se lee como mil ochocientos. Las piezas se dejan en el suelo junto a lo que ya hay, en un mueble nuevo, y Ctrl+Z las quita. Límites: 2000 piezas; el espesor se lee en mm; del canto se guarda en cuántos lados va, no su espesor ni en cuál de los dos lados iguales; MuebleCAD pone la veta en el lado más largo.

## Seguridad

- Un texto que una planilla podría ejecutar como fórmula (`=`, `+`, `-`, `@` al inicio) se escribe en Excel y ODS como texto, y en CSV/TXT/TSV con un apóstrofo delante (se puede apagar).
- Los archivos subidos se leen como datos: no se ejecutan macros ni fórmulas ni se siguen enlaces, y hay límites de tamaño también al descomprimir.
- Guardar y borrar plantillas solo se admite desde el propio equipo.

## MCP

- `list_cut_templates`: plantillas de fábrica y del usuario.
- `preview_cut_export({ template, format?, groups?, materials?, cliente?, obra?, fecha?, limit? })`: filas y avisos, sin escribir.
- `export_cut_list({ … })`: escribe en `export/` de los datos y reemplaza los archivos del mismo nombre.

Las plantillas se crean y editan en la app.

## Dependencias

[fflate](https://github.com/101arrowz/fflate) 0.8.4 (licencia MIT, versión exacta) para comprimir y descomprimir `.xlsx` y `.ods`. El resto se escribe a mano.
