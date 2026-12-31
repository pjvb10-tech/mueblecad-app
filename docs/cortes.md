# Cortes: ajustes, planchas, tapacanto y pérdidas

Todo está en la pestaña **Cortes** (y, por pieza, en el panel de propiedades). Medidas en mm. Un proyecto sin estos ajustes se corta como siempre: solo cuenta el grosor de la sierra.

## Medida terminada y medida de corte

- La medida de la pieza en el diseño es la **terminada**, con el tapacanto incluido.
- La **de corte** es la que debe salir de la sierra: `corte = terminada − espesor de los cantos + sobremedida`. Ejemplo: 700 × 400 con canto de 0,45 en los dos largos y uno corto → 699,55 × 399,1.
- El descuento de tapacanto viene **apagado**: algunos talleres descuentan ellos. Pregunta antes; si lo descuentan los dos, la pieza sale chica.
- Con el descuento encendido, planchas, dibujo, PDF, etiquetas, CSV, DXF y G-code usan la medida de corte; muescas, huecos y rebajes se corren para quedar en su sitio de la pieza terminada.

## Ajustes

Se definen para todo el proyecto y se pueden reemplazar por material (en azul, lo propio de ese material).

| Ajuste | Qué hace |
| --- | --- |
| Grosor de la sierra | Se pierde en cada corte (p. ej. 3 mm) |
| Refilado por lado | Borde de la plancha que se descarta. «Más un corte de sierra»: el corte se come además un grosor de sierra; sin marcar, la sierra va dentro del refilado |
| Sobremedida | Se suma al largo y al ancho de cada pieza; negativa = holgura |
| Tapacanto | Descontarlo o no, y espesor por omisión (0,45 / 1 / 2 u otro) |
| Veta y giro | Respetar la veta; permitir girar las piezas sin veta |
| Preferencia | Entre distribuciones con **las mismas planchas**: menos superficie, mayor sobrante útil o menos cortes. Ninguna gasta más planchas |
| Primer corte | A lo largo o a lo ancho de la plancha, o automático |
| Etapas | Máximo de cambios de dirección de la sierra (2 o más; el refilado no cuenta) |
| Sobrante útil | Tamaño mínimo para no contarlo como desperdicio |

**Perfiles**: guarda los ajustes con nombre («Taller X») para aplicarlos a cualquier proyecto o material. Aplicar copia los valores: cambiar o borrar el perfil después no altera los proyectos. Se guardan en `<datos>/perfiles-corte.json`, junto con las medidas de plancha de referencia.

## Planchas y retazos

- Sin lista propia se usa la medida de la ficha del material, sin límite. Al agregar una plancha, la lista reemplaza a esa medida.
- Puede haber varias medidas, cada una con cantidad (vacía = sin límite) y precio.
- Los **retazos** se gastan antes que las planchas, no se refilan y cuestan 0 salvo que tengan precio.
- La veta corre por el lado largo de cada plancha de la lista (hay casilla para el corto). En la medida de la ficha corre por la primera medida.
- Las medidas que se ofrecen (melamina 1830×2500, 1830×2440 y 1520×2440; terciado 1220×2440; MDF 1830×2440 y 1520×2440) son **valores de referencia**: confírmalos con la tienda. Se pueden editar.
- Los sobrantes útiles no pasan solos a la lista de retazos: agrégalos cuando los tengas cortados, o el mismo proyecto los contaría dos veces.

## Por pieza

- **Veta**: heredar, a lo largo, a lo ancho o libre.
- **Tapacanto**: espesor único o por canto. Si solo se sabe que lleva un canto, para ubicar muescas y rebajes se supone el del frente; indícalo por canto si no es así.

## Piezas que no caben

Se avisa el motivo (medida, veta o falta de planchas) y se proponen tramos; un zócalo de 5830 en plancha de 2400 se ofrece en 1944 + 1943 + 1943 o 2400 + 2400 + 1030. Nada se divide hasta pulsar el botón. Las uniones quedan a tope y sin tapacanto. No se dividen piezas giradas ni con muescas o huecos.

## Pérdidas

Por material: piezas + sierra + refilado + sobrante útil + desperdicio = superficie de las planchas. El refilado incluye la sierra cuando va dentro de él. También el número de cortes y los metros de corte, contando el refilado. Las piezas con forma cuentan por su rectángulo.

## CNC

La fresa corta por fuera de cada pieza: el grosor de corte debe ser al menos el diámetro de la fresa. Con sierra de 3 mm y fresa de 6 mm se dañarían las piezas vecinas; la app lo avisa antes de descargar.

## Datos y código

- `Project.kerf` sigue siendo la sierra general; el resto va en `Project.cut` (`settings`, `materials[id].settings`, `materials[id].sheets`). Por pieza: `edgeBand` y `grain`. Son campos opcionales: el formato `.mcad` sigue en la versión 1.
- `src/core/cutSettings.ts` (herencia, validación, `cutSize`), `nesting.ts` (reparto), `cutReport.ts` (pérdidas, tramos), `cutProfiles.ts`, `cutRows.ts` (filas para exportar), `src/web/cutSettingsUi.ts`, `server/mcpCuts.ts`.
- MCP: `get_cut_settings`, `set_cut_settings`, `set_material_sheets`, `set_part_cut`, `get_cut_rows`, `get_cut_report`, `split_part`, `apply_cut_profile`, `cut_profile`, `set_sheet_presets`.
