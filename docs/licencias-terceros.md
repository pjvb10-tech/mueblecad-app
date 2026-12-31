# Licencias de terceros

MuebleCAD se distribuye con licencia **GPL-3.0-or-later** ([LICENSE](../LICENSE)). El cambio desde MIT se debe a LibreDWG, el lector de DWG, que es GPLv3: al distribuirlos juntos, el conjunto debe ser GPLv3.

## Incluidos en la aplicación

| Paquete | Versión | Licencia | Para qué | Origen |
|---|---|---|---|---|
| `@mlightcad/libredwg-web` (GNU LibreDWG en WebAssembly) | 0.10.0 | GPL-3.0 | Leer DWG | https://github.com/mlightcad/libredwg-web · https://www.gnu.org/software/libredwg/ |
| `@node-projects/acad-ts` (ACadSharp en TypeScript) | 3.10.0 | MIT | Escribir DWG y segundo lector de DWG | https://github.com/node-projects/acad-ts |
| `occt-import-js` | 0.0.23 | LGPL-2.1 | Leer STEP, IGES y BREP | https://github.com/kovacsv/occt-import-js |
| Open CASCADE Technology (dentro de `occt-import-js`) | la de ese paquete | LGPL-2.1 con excepción de Open CASCADE | Núcleo geométrico | https://dev.opencascade.org |
| `web-ifc` | 0.0.81 | MPL-2.0 | Leer IFC | https://github.com/ThatOpen/engine_web-ifc |
| `openskp` | 1.11.0 | MIT | Leer SketchUp | https://github.com/iamahsanmehmood/openskp |
| `pdfjs-dist` | 6.5.438 | Apache-2.0 | Leer PDF | https://github.com/mozilla/pdf.js |
| `three` (con chevrotain y fflate en sus lectores) | 0.170.0 | MIT (chevrotain: Apache-2.0) | Visor 3D; leer FBX, 3DS, PLY y VRML | https://github.com/mrdoob/three.js |
| `three-gpu-pathtracer` | 0.0.23 | MIT | Calcular las imágenes realistas | https://github.com/gkjohnson/three-gpu-pathtracer |
| `three-mesh-bvh` | 0.7.8 | MIT | Dependencia del anterior | https://github.com/gkjohnson/three-mesh-bvh |
| `electron-updater` (con builder-util-runtime, semver, js-yaml, fs-extra y otras: [avisos](licencias/dependencias-electron-updater.txt)) | 6.8.11 | MIT (ISC en dependencias) | Descargar e instalar actualizaciones | https://github.com/electron-userland/electron-builder |
| `fflate` | 0.8.4 | MIT | ZIP de 3MF, KMZ, AMF y FCStd; Excel y ODS de las listas de corte | https://github.com/101arrowz/fflate |
| `earcut` | 3.3.0 | ISC | Dependencia de `openskp` | https://github.com/mapbox/earcut |
| `flatbuffers` | 25.9.23 | Apache-2.0 | Dependencia de `openskp` | https://github.com/google/flatbuffers |
| `dxf-parser` (con `loglevel` 1.9.2) | 1.1.2 | MIT | Leer DXF | https://github.com/gdsestimating/dxf-parser |
| `@modelcontextprotocol/sdk` (con ajv, hono, zod-to-json-schema, fast-uri y otras: [avisos](licencias/dependencias-sdk-mcp.txt)) | 1.32.2 | MIT (ISC y BSD-3-Clause en dependencias) | Servidor MCP | https://github.com/modelcontextprotocol/typescript-sdk |
| `zod` | 4.6.7 | MIT | Validar parámetros del MCP | https://github.com/colinhacks/zod |
| Electron (con Chromium y Node.js) | 45.7.0 | MIT (sus componentes, en `LICENSES.chromium.html` de la instalación) | Ventana de escritorio | https://github.com/electron/electron |

Los textos completos están en [docs/licencias/](licencias/) y, en la app instalada, en `resources/licencias/`.

## Compatibilidad

- **MIT, ISC, BSD-3-Clause y Apache-2.0** se pueden combinar en una obra GPLv3 (Apache-2.0 con la versión 3, no con la 2). Hay que conservar sus avisos.
- **LGPL-2.1**: su sección 3 permite usar la copia bajo la GPL versión 2 o posterior, así que cabe en GPLv3. El módulo es un `.wasm` aparte, sin modificar y sustituible.
- **MPL-2.0**: `web-ifc` no lleva el aviso «Incompatible With Secondary Licenses», por lo que se puede combinar con GPL (sección 3.3). Sus archivos siguen siendo MPL.
- Ninguna librería se modificó. El código fuente de cada una está en su enlace, en la versión indicada.

Esto es un resumen técnico, no asesoría legal. Para uso personal, la GPL no exige nada: sus condiciones empiezan al entregar la aplicación a otras personas, que deben recibir también el código fuente.

## Evaluados y no incluidos

- **`dwg2dxf-converter`**: se declara MIT, pero contiene LibreDWG compilado (GPLv3). Se descartó por esa contradicción y porque trabaja con rutas de archivo.
- **SDK oficial de SketchUp**: biblioteca nativa cerrada de Trimble, con términos propios que hay que aceptar. No se descargó ni se usó.
- **ODA (Teigha), RealDWG y Parasolid**: comerciales.
