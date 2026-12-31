import path from 'node:path';
import { defineConfig } from 'vite';

/** Páginas de la versión en línea (panel y visor). Aparte del build de escritorio, que no las incluye. */
export default defineConfig({
  root: path.join(import.meta.dirname, 'web'),
  publicDir: false,
  build: {
    outDir: path.join(import.meta.dirname, '..', '.vercel', 'output', 'static'),
    emptyOutDir: true,
    target: 'es2022',
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0, // la política de contenido no admite nada incrustado
    chunkSizeWarningLimit: 900,
    rollupOptions: { input: ['index.html', 'ver.html', 'autorizar.html', 'privacidad.html', 'condiciones.html'].map((f) => path.join(import.meta.dirname, 'web', f)) },
  },
});
