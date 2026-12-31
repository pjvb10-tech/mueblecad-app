// Entrada de la aplicación. El cálculo de imágenes realistas corre en un proceso aparte, sin ventana visible (foto.cjs).
require(process.argv.includes('--mueblecad-foto') ? './foto.cjs' : './main.cjs');
