/**
 * Saber cuándo se cierra un <dialog> aunque la ventana no se vea.
 *
 * Chromium entrega el evento `close` de un <dialog> con el siguiente fotograma. Con la ventana minimizada o tapada no hay fotogramas, así que el
 * evento no llega hasta que se vuelve a ver, y lo que lo espere (una importación, por ejemplo) se queda detenido. El atributo `open`, en cambio, se
 * quita en el acto, y MutationObserver avisa en una microtarea, sin depender del dibujado. Por eso aquí nunca se usa el evento `close`
 * (dialogClose.test.ts revisa que nadie vuelva a usarlo, ni requestAnimationFrame, para esperar).
 */

/** Se cumple cuando `dlg`, que debe estar abierto, se cierra (con `returnValue` ya puesto). */
export function dialogClosed(dlg: HTMLDialogElement): Promise<void> {
  return new Promise((resolve) => {
    if (!dlg.open) { resolve(); return; }
    const mo = new MutationObserver(() => { if (!dlg.open) { mo.disconnect(); resolve(); } });
    mo.observe(dlg, { attributes: true, attributeFilter: ['open'] });
  });
}

/** Llama a `cb` cada vez que se cierra algún diálogo de la página. */
export function onAnyDialogClosed(cb: () => void): void {
  new MutationObserver((list) => { if (list.some((m) => m.target instanceof HTMLDialogElement && !m.target.open)) cb(); })
    .observe(document.body, { attributes: true, attributeFilter: ['open'], subtree: true });
}
