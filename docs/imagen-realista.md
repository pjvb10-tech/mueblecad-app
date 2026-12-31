# Imagen realista

Botón **Imagen realista**, sobre el 3D de la aplicación. Calcula en tu equipo una imagen de lo que se ve en ese momento: el mismo encuadre, los materiales y acabados, los cajones y puertas como los dejaste en «Abrir y desarmar» y solo las capas visibles. No cambia ni guarda nada del proyecto y no envía nada a Internet.

- **Calidad**: borrador (40 pasadas), buena (250) o alta (1000). Más pasadas, menos grano. Se puede **Detener** en cualquier momento y guardar lo que haya.
- **Luz**: estudio, sol de día o sol de tarde, con dirección e intensidad. La exposición se ajusta sola.
- **Muros**: por omisión se quitan los que tapan los muebles. Los translúcidos del visor pasan a ser opacos, y las ventanas, vidrio.
- **Guardar PNG**: hasta 3840 px de ancho.

La primera imagen tarda más en empezar (unos 20 s en el equipo de prueba): el controlador de la tarjeta gráfica compila el programa y lo guarda para las siguientes.

Medido con una Intel Arc integrada (OpenGL), una habitación con 36 piezas: borrador de 960 px, 5 s; buena de 960 px, 32 s; buena de 1600 px, alrededor de 1 min 10 s. Otros equipos y proyectos tardarán distinto.

## Por dentro

- `src/web/photoScene.ts` arma una escena aparte, en metros, con `Viewer.photoStage()`; `photoTracer.ts` la calcula con [three-gpu-pathtracer](https://github.com/gkjohnson/three-gpu-pathtracer) 0.0.23, la última compatible con nuestra versión de three. Se cargan solo al usarlos.
- En la aplicación calcula **un proceso aparte** (`electron/fotos.cjs` → `foto.cjs` → `foto.html`): compilar bloquearía la ventana, un fallo del controlador no se lleva la aplicación, y puede usar otro motor gráfico. En Windows se usa OpenGL y, si falla, Direct3D 11: con Direct3D 11 la Intel Arc de prueba entregaba imágenes vacías.
- Tras la primera pasada se comprueba que la GPU dibujó de verdad. Sin tarjeta gráfica o sin memoria suficiente se muestra un error, no una imagen en blanco.
- En el navegador (`npm run dev`) calcula la misma página, con el motor del navegador.
