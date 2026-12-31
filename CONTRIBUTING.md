# Contribuir a MuebleCAD

Gracias por querer ayudar. Las contribuciones se aceptan bajo la licencia del proyecto, GPL-3.0-or-later.

## Levantar el proyecto

Requisitos: Node.js 22.12 o superior y Git.

```bash
npm install
npm run dev        # servidor de desarrollo en http://localhost:5173
```

En Windows con PowerShell usa `npm.cmd` si `npm` está bloqueado.

## Datos de desarrollo

Por omisión los datos van a `data/` (ignorada por git). Para usar otra carpeta define `MUEBLECAD_DATA`:

```bash
MUEBLECAD_DATA="$HOME/Documents/MuebleCAD" npm run dev
```

Nunca subas `data/`, respaldos, planos personales ni capturas con datos privados.

## Pruebas y tipos

Antes de abrir un pull request deben pasar:

```bash
npm run typecheck   # tsc --noEmit
npm test
```

Si cambias el núcleo (`src/core`) o el servidor MCP (`server/`), agrega o ajusta pruebas `*.test.ts`. Los cambios en `server/*.cjs` requieren reiniciar el servidor.

## Estilo

- TypeScript, módulos ES, sangría de 2 espacios (ver `.editorconfig`).
- Medidas en mm; X ancho, Y alto, Z fondo.
- Interfaz, comentarios y mensajes de commit en español.
- Cambios pequeños y enfocados; un tema por pull request.
