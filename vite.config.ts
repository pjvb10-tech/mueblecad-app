import { defineConfig } from 'vite';

/**
 * Los lectores de formatos (src/core/formats) corren en un worker y se cargan solo cuando se importa o exporta algo.
 * Se preparan de antemano en desarrollo: si Vite los descubriera a mitad de una importación, recargaría la página.
 */
const loaders = ['FBXLoader', 'PLYLoader', 'TDSLoader', 'VRMLLoader'].map((l) => `three/examples/jsm/loaders/${l}.js`);
export default defineConfig({
  worker: { format: 'es' },
  optimizeDeps: {
    include: ['three', 'fflate', 'occt-import-js', 'openskp', '@node-projects/acad-ts', 'web-ifc', 'dxf-parser', ...loaders],
    exclude: ['@mlightcad/libredwg-web', 'pdfjs-dist'],
  },
  // los motores de CAD son grandes por naturaleza y no se cargan al arrancar
  build: { chunkSizeWarningLimit: 8000, target: 'es2022', rollupOptions: { input: ['index.html', 'foto.html'] } },
});
