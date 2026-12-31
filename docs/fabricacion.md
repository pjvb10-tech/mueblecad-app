# Revisión del diseño, base, holguras y herrajes

## Revisar diseño

Botón **Revisar diseño** sobre el 3D (el número son los problemas y avisos), pestaña **Muebles** del visor en línea en los proyectos propios, y `check_design` por MCP. Solo informa: no cambia el proyecto ni impide cortar. Tocar un hallazgo selecciona su pieza. El código está en `src/core/designCheck.ts`.

| Gravedad | Qué busca |
|---|---|
| Corregir | Piezas que se cruzan o sueltas; cajón separado de su frente o sin trasera; cajones y puertas que chocan al abrir; puerta sin lateral donde colgar; caja o puerta que no calza con el herraje elegido; mueble fuera del espacio o en el aire |
| Revisar | Sin holgura al cielo o entre dos muros (10 y 5 mm, se cambian en «Correderas y bisagras»); mueble elevado sin apoyo; cruces con elementos comprados o perfiles |
| Por definir | Muebles generados sin corredera o bisagra elegida |

No informa los encajes normales (fondos delgados, rebajes, fondo del cajón entre sus lados) y dice una sola vez lo que se repite en tres o más muebles.

**No revisa** los choques contra los muros de un plano de CAD, las piezas de forma libre (prisma, revolución, malla), la apertura de muebles girados en ángulo, ni la resistencia de las repisas. Al abrir cada cajón o puerta, supone lo demás cerrado.

## Correderas y bisagras

**Correderas y bisagras…** está en Presupuesto y en la ficha del mueble. Los modelos incluidos son genéricos, sin marca: **sus valores se confirman con la ficha del fabricante**. Todo se puede cambiar o guardar como modelo propio; los propios van dentro del proyecto (`project.fittings`).

- **Corredera**: holgura por lado, arriba, abajo y atrás; largos que se venden; carga. El generador usa el largo más grande que cabe y descuenta las holguras del ancho y el alto de la caja.
- **Bisagra** sobrepuesta: recubrimiento sobre el lateral, apertura, luz entre puertas y arriba y abajo, y cantidad según el alto (`900:2, 1600:3, 4`). No cubre puertas interiores al mueble.
- Se elige para todo el proyecto y cada mueble puede usar otra, o cambiar solo algunas medidas. **Sin elegir, los muebles salen con las medidas de siempre.**
- Elegir un modelo no mueve lo dibujado: hay que regenerar los muebles, lo que descarta las ediciones manuales de sus piezas.
- «Calcular herrajes» nombra y cuenta el modelo elegido (las correderas, por largo).

## Base y holguras

En la ficha de un mueble generado, «Base, holguras y herrajes»:

- **Zócalo**: frontal, dos laterales y trasero, todos opcionales, con su retranqueo y material. Entra en los cortes. **Patas**: cilindros que no se cortan y se cuentan en el presupuesto; pueden llevar frontal.
- El alto del mueble **incluye** la base. Al agregarla sin cambiar el alto, la caja conserva su medida y baja hasta el piso.
- **Holguras**: con ellas, ancho, alto y fondo son las medidas del hueco y la caja se achica.

## Archivos

El formato `.mcad` sigue en la versión 1 y todo lo nuevo es opcional. Los archivos anteriores abren igual, y una versión anterior de MuebleCAD abre los nuevos, aunque si regenera un mueble lo hace sin su base, holguras ni herrajes.
