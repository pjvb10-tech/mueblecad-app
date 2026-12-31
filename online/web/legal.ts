/** Pone el contacto que configuró quien administra (CONTACTO_PUBLICO); sin él queda el enlace al repositorio. */
void fetch('/api/entrada').then((r) => r.json()).then(({ contacto }: { contacto: string | null }) => {
  if (!contacto) return;
  const correo = /^[^\s@/]+@[^\s@/]+$/.test(contacto), url = /^https:\/\//.test(contacto);
  document.querySelectorAll<HTMLAnchorElement>('a.contacto').forEach((a) => {
    a.textContent = contacto;
    if (correo) a.href = `mailto:${contacto}`; else if (url) a.href = contacto; else a.removeAttribute('href');
  });
}).catch(() => {});
