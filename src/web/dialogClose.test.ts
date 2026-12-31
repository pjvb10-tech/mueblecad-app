import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { dialogClosed } from './dialogClose';

test('cierre de diálogos: se detecta sin el evento «close», que no llega con la ventana minimizada o tapada', async () => {
  // <dialog> de mentira que nunca emite `close`, como hace Chromium cuando no hay fotogramas
  let notify = (): void => {}, off = 0;
  const g = globalThis as { MutationObserver?: unknown }, prev = g.MutationObserver;
  g.MutationObserver = class { constructor(cb: () => void) { notify = cb; } observe(_t: unknown, o: { attributeFilter: string[] }): void { assert.deepEqual(o.attributeFilter, ['open']); } disconnect(): void { off++; } };
  try {
    const dlg = { open: true, returnValue: '' }, el = dlg as unknown as HTMLDialogElement;
    let done = false;
    const p = dialogClosed(el).then(() => { done = true; });
    notify(); await Promise.resolve();
    assert.equal(done, false); // sigue abierto
    dlg.open = false; dlg.returnValue = 'ok'; notify();
    await p;
    assert.equal(off, 1);
    await dialogClosed(el); // ya cerrado: no espera nada
  } finally { g.MutationObserver = prev; }
});

test('ningún flujo de la ventana espera al evento «close» de un diálogo ni a un fotograma', () => {
  for (const f of fs.readdirSync(import.meta.dirname).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts') && n !== 'dialogClose.ts')) {
    const src = fs.readFileSync(path.join(import.meta.dirname, f), 'utf8');
    assert.doesNotMatch(src, /addEventListener\('close'|\.onclose\b/, `${f}: usa dialogClosed() u onAnyDialogClosed()`);
    assert.doesNotMatch(src, /requestAnimationFrame\(|requestIdleCallback\(/, `${f}: no se ejecutan con la ventana oculta; hazlo directamente o con un temporizador`);
  }
});
