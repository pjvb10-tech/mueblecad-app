# Abrir y desarmar un mueble

Botón **Abrir y desarmar**, sobre el 3D de la aplicación y en el visor en línea (también en la ficha de cada mueble).

| Control | Qué hace |
|---|---|
| Mueble | Muestra uno solo y lo encuadra de frente |
| Tocar un cajón o una puerta | Lo abre o lo cierra. También desde la lista «Cajones y puertas», con el teclado |
| Abrir todo / Cerrar todo | En una cajonera, los cajones de arriba salen menos para que se vean todos |
| Ver por dentro | Frentes y puertas transparentes; al tocar se llega a lo de adentro |
| Despiece | Separa las piezas. Al tocar una se ven su nombre y sus medidas |

**Solo cambia lo que se dibuja.** No mueve piezas, no guarda y no altera cortes, planos, láminas, modelos exportados ni la captura que consulta el agente. «Exportar vista» y «Capturar imagen» sí guardan lo que se ve. Con el panel abierto no se arrastran piezas; al cerrarlo (×, Escape o al medir) todo vuelve a su lugar. En el visor en línea, los cambios en vivo conservan lo abierto, el despiece y el mueble elegido.

## Cómo se reconocen

Por el nombre de las piezas de un mismo mueble (`src/core/look.ts`):

- **Cajón**: todas las que dicen «cajón 1», «cajón 2»… (`Closet cajón 1 frente`, `Closet cajón 1 lado izq`).
- **Puerta**: «puerta», «puerta 1», «puerta izq»… Una hoja armada con varias piezas (`puerta larguero izq`, `puerta tabla 1`) se mueve entera; «corredera», «corrediza» o «deslizante» se desliza.
- El sentido sale de la posición del frente respecto de la caja y del mueble, con cualquier giro. Una sola puerta lleva la bisagra a la izquierda, salvo que su nombre diga «der»; de a pares se abren hacia afuera.
- No se mueven las tapas abatibles ni lo que solo menciona una puerta (marco, dintel, riel…).
