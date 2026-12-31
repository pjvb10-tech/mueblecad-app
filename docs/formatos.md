# Formatos de archivo

Qué abre y qué guarda MuebleCAD, qué se conserva y con qué archivo se comprobó. Todo se procesa en este equipo, sin internet.

- **En la app**: «Importar…» (o arrastrar el archivo a la ventana), «Exportar 3D» y, en 2D, «Exportar DXF / DWG» y «Exportar PDF».
- **Por MCP**: `import_file`, `export_model`, `export_drawing`, `find_boards`, `convert_boards`, `list_formats` ([mcp.md](mcp.md)).

El formato se reconoce por el contenido del archivo; la extensión solo desempata. Las medidas internas son mm con Y hacia arriba.

## Qué pedir a cada taller

| Programa | Modelo 3D | Plano |
|---|---|---|
| SolidWorks, Inventor, Fusion, Solid Edge, Creo | **STEP** (AP214 si lo pregunta) | DXF o DWG |
| SketchUp | `.skp` directo; si falla, COLLADA (.dae) | DXF, PDF |
| AutoCAD y compatibles | STEP | **DWG** o DXF |
| FreeCAD | `.FCStd` directo o STEP | DXF |
| Revit, ArchiCAD | IFC | DWG |
| Rhino, Blender, 3ds Max | STEP u OBJ; GLB; FBX | DXF |
| CorelDRAW, Illustrator, Inkscape | | SVG, DXF o PDF |

## Planos 2D

| Formato | Importa | Exporta | Se conserva | No se conserva | Comprobado con |
|---|---|---|---|---|---|
| **DXF** ASCII, R12 a 2018 | Sí | R2000 | Capas, colores, tipos de línea, bloques, sombreados, textos, atributos visibles, directrices, `$INSUNITS` | Cotas asociativas (quedan como líneas y texto), curvas exactas de spline y elipse, imágenes, puntos, sólidos 3D | 4 dibujos de ejemplo de AutoCAD guardados por AutoCAD 2025 en R12, 2000, 2004, 2007, 2010, 2013 y 2018: mismo número de entidades de 2000 a 2018. R12 no guarda unidades. La salida abre en AutoCAD 2025 con 0 errores de AUDIT |
| **DXF binario** | Sí | No | Igual que el ASCII | Igual | 3 de esos dibujos en binario 2018 y R12 |
| **DWG** R14 a 2018 | Sí | 2000, 2004, 2010, 2013, 2018 | Lo mismo que el DXF (pasa por él) | Lo mismo que el DXF; objetos propios de verticales (Civil, Architecture) | 96 dibujos de ejemplo de AutoCAD 2025 con dos lectores distintos: mismo número de entidades y bloques; 4 dibujos en 7 versiones. Exportación: 20 archivos abiertos en AutoCAD 2025, 0 errores de AUDIT |
| **DWG** R13 y anteriores | Se intenta | No | | | **Sin comprobar**: no se encontraron muestras |
| **SVG** | Sí | Con «Exportar vista» | Medida real (mm, cm, in), trazos, arcos, círculos, texto, capas de Inkscape, colores | Rellenos y degradados (queda el contorno), imágenes, máscaras, fuentes | Dos SVG de three.js y uno de prueba con unidades y arcos |
| **PDF vectorial** | Sí, una página cada vez | Sí | Líneas, curvas, círculos, textos y capas; escala 1:N que se indica al importar | Rellenos, tipos de línea (salen los trazos sueltos), imágenes. **Un PDF escaneado no sirve** y se avisa | Plano trazado por AutoCAD 2025 a PDF (8 301 entidades, 26 capas), un artículo de solo texto y el PDF propio |
| **HPGL / PLT** | Sí | Sí, 1:1 | Trazos, arcos, círculos, textos, una capa por pluma | Rellenos, grosores, tipos de línea. La orden comprimida `PE` está implementada pero **sin comprobar con un archivo real** | 4 archivos reales (KiCad, cortadora láser, demo de plotter HP) |

Si el espacio modelo está vacío se importan las láminas (espacio papel) y se avisa. Un PDF sale en mm de papel si no se indica la escala.

## Modelos 3D

Se importan como mallas de triángulos: se ven y se miden, pero no entran en cortes hasta convertir sus tableros (abajo).

| Formato | Importa | Exporta | Se conserva | No se conserva | Comprobado con |
|---|---|---|---|---|---|
| **STEP** (.step, .stp) | Sí | AP214 | Nombres, colores, conjuntos, unidades. Al exportar: sólidos de caras planas y cilindros exactos | Historial y parámetros; las curvas entran como triángulos. Al exportar, tubos con esquinas redondas y torneados salen facetados | `as1-oc-214.stp` (CAx-IF), cubos en mm, m y pulgadas. Exportación releída con Open CASCADE (el motor de FreeCAD): misma caja y volumen. **No se probó en SolidWorks, Inventor ni Fusion** |
| **IGES** | Sí | No | Nombre, medidas | Color según el programa de origen | Cubo de 10 mm |
| **BREP** | Sí | No | Geometría | No guarda unidad, nombres ni colores (se toma mm) | `as1_pe_203.brep` |
| **FreeCAD** (.FCStd) | Sí, objetos visibles | No (usa STEP) | Nombre y posición de cada objeto | Colores; la posición de contenedores Part y Link (se avisa) | Dos cubos. **Sin comprobar con ensambles** |
| **SketchUp** (.skp) | Sí, con lector no oficial | No (usa COLLADA) | Grupos, componentes, nombres, colores, unidades; lo oculto se omite | Texturas, escenas, cotas | Modelos de SketchUp 2017 y 2025 y dos plantillas originales de SketchUp 2026 (figura de 1,59 m de alto). De SketchUp 6 y 2016 solo se leyó una cara suelta |
| **IFC** (2x3, 4) | Sí | No | Nombre de cada elemento, nivel, color, unidades | Propiedades y relaciones; se omiten espacios y huecos | `Building-Architecture` y `wall-with-opening` (buildingSMART) |
| **COLLADA** (.dae) y **KMZ** | Sí | .dae | Nombres, jerarquía, colores, unidad y eje vertical | Texturas, animación | Dos modelos de three.js (`elf`, `abb_irb52`); KMZ solo con uno generado |
| **3MF** | Sí | Sí | Nombres, color base, componentes, unidad | Texturas, color por triángulo | `cube_gears`, `truck` y `multipletextures` |
| **OBJ** | Sí | Con .mtl | Nombres | Unidad (no existe en el formato) y, al importar, colores del .mtl | Ida y vuelta propia |
| **STL** | Sí | Binario | Geometría | Nombres, colores, unidad | Cubo de ejemplo e ida y vuelta propia |
| **GLB / glTF** | Sí | GLB | Nombres, jerarquía, color, metros | Texturas; Draco y Meshopt no se leen | Ida y vuelta propia |
| **FBX** | Sí | No | Nombres, color, unidad, eje vertical | Animación, texturas, NURBS | `stanford-bunny` y `Samba Dancing` |
| **3DS** | Sí | No | Nombres, color | Unidad | `portalgun.3ds` |
| **PLY** | Sí, con caras | No | Geometría | Color por vértice, unidad; nubes de puntos | `dolphins` y `Lucy100k` |
| **VRML 2.0** (.wrl) | Sí | No | Nombres, color | VRML 1.0, texturas, fondo | `house`, `creaseAngle`, `extrusion1` |
| **AMF** | Sí | No | Nombre, color, unidad, conjuntos | Texturas y gradientes | `rook.amf` |

Los archivos de prueba no están en el repositorio. Las pruebas automáticas usan muestras generadas y las que trae el paquete `occt-import-js`.

Al exportar, los rebajes y los cantos redondeados no se incluyen en el sólido (se avisa). STEP necesita mallas cerradas: una malla abierta se omite, también con aviso.

### Límites

200 MB por archivo (100 MB en STEP, IGES, BREP, FreeCAD, DWG y PDF; 50 MB en SVG y PLT), 200 000 triángulos por pieza (se puede simplificar) y 200 000 entidades por dibujo SVG, PDF o PLT.

## De modelo 3D a piezas de corte

Tras importar se buscan **tableros**: cuerpos con seis caras planas, rectos, en cualquier posición o giro. La ventana muestra una vista previa, las medidas y un material por cada espesor (el del proyecto si coincide a menos de 0,6 mm, o uno nuevo «Tablero N mm»). Nada cambia hasta pulsar «Convertir», y se puede deshacer.

- Se marcan solos los tableros exactos de hasta 60 mm de grueso.
- Los que tienen huecos, muescas o ranuras aparecen **sin marcar**: al convertirlos se pierden esos recortes.
- Lo que no es una caja sigue como modelo 3D.
- Varios tableros en una sola malla (típico de STL) se separan si cada uno es un cuerpo cerrado.

Para hacerlo más tarde: «Importar…» > «Buscar tableros en las mallas del proyecto».

## SketchUp: opciones consideradas

1. **SDK oficial (C API)**: lee todo, pero es una biblioteca nativa cerrada, con términos de Trimble que debe aceptar quien la use, y no encaja en una aplicación GPL. No se usó ni se descargó.
2. **Lector libre `openskp`** (MIT): es la vía elegida. Su autor lo hizo por ingeniería inversa y declara no tener relación con Trimble; dice haber comparado sus resultados con el SDK. Lee el formato clásico y el de 2021 en adelante. Es un proyecto joven: revisa las medidas antes de fabricar.
3. **Exportar desde SketchUp**: Archivo > Exportar > Modelo 3D > COLLADA (.dae). Es el camino más seguro si un `.skp` no abre.

## Para desarrolladores

`src/core/formats/engine.ts` es la entrada (`readMesh`, `readDrawing`, `export3d`, `exportDrawing`). En la ventana corre en un worker (`src/web/formatsWorker.ts`) que se crea al importar y se cierra al terminar; en el MCP, en `dist-mcp/formatos.cjs`, que se carga al primer uso. Los `.wasm` salen de `dist/assets` y `dist-mcp/wasm`. Licencias: [licencias-terceros.md](licencias-terceros.md).
