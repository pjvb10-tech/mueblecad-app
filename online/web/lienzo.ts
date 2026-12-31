import type { Elem, Plano } from './planos';

const NS = 'http://www.w3.org/2000/svg';
const nuevo = (tag: string, attrs: Record<string, string | number>, clase = '') => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (clase) e.setAttribute('class', clase);
  return e;
};
const ALTO_LINEA = 14;
const claseDe = (e: Extract<Elem, { k: 'texto' | 'marca' }>) => (e.k === 'marca' ? 'marca' : e.c);

/** Plano SVG con desplazamiento y zoom (dedos, ratón, rueda, teclado). Los rótulos conservan su tamaño en pantalla y aparecen cuando caben. */
export class Lienzo {
  private svg = nuevo('svg', { tabindex: 0, role: 'img' }) as SVGSVGElement;
  private plano: Plano | null = null;
  private fijos: { g: SVGElement; e: Extract<Elem, { k: 'texto' | 'marca' }>; opciones: { nodo: SVGElement; ancho: number; alto: number }[] }[] = [];
  private cx = 0; private cy = 0;
  /** mm por píxel */
  private k = 1; private kAjuste = 1;
  private dedos = new Map<number, { x: number; y: number }>();
  private movido = 0;
  private ultimoToque = { t: 0, x: 0, y: 0 };
  private pendiente = 0;
  private tam = { w: 1, h: 1 };
  alTocar: (mueble: string | null) => void = () => {};
  alCambiarTamano: () => void = () => {};

  constructor(private caja: HTMLElement) {
    caja.append(this.svg);
    this.svg.addEventListener('pointerdown', (e) => this.abajo(e));
    this.svg.addEventListener('pointermove', (e) => this.mover(e));
    for (const t of ['pointerup', 'pointercancel'] as const) this.svg.addEventListener(t, (e) => this.arriba(e));
    this.svg.addEventListener('wheel', (e) => { e.preventDefault(); this.zoom(Math.exp(e.deltaY * 0.0015), e.offsetX, e.offsetY); }, { passive: false });
    this.svg.addEventListener('keydown', (e) => {
      const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (d) { this.cx += d[0] * 60 * this.k; this.cy += d[1] * 60 * this.k; this.pintar(); } else if (e.key === '+') this.zoom(1 / 1.4); else if (e.key === '-') this.zoom(1.4); else return;
      e.preventDefault();
    });
    new ResizeObserver(() => {
      const w = caja.clientWidth, h = caja.clientHeight;
      if (!w || !h || (w === this.tam.w && h === this.tam.h)) return;
      this.tam = { w, h };
      this.alCambiarTamano();
    }).observe(caja);
  }

  get visible() { return this.caja.clientWidth > 0 && this.caja.clientHeight > 0; }
  /** mm por píxel con que se verá entero algo de `w` × `h` mm. */
  escalaPara(w: number, h: number) { return Math.max(w / Math.max(1, this.caja.clientWidth), h / Math.max(1, this.caja.clientHeight)); }

  /** `conservar`: es la misma hoja con cambios; se mantiene el zoom y el lugar que se estaba mirando. */
  mostrar(p: Plano, conservar = false) {
    const a = this.plano?.caja, entera = !a || (this.k === this.kAjuste && this.cx === a.x + a.w / 2 && this.cy === a.y + a.h / 2);
    const fija = conservar && !entera ? { k: this.k, cx: this.cx, cy: this.cy } : null;
    this.plano = p;
    this.tam = { w: Math.max(1, this.caja.clientWidth), h: Math.max(1, this.caja.clientHeight) };
    this.svg.replaceChildren();
    this.svg.setAttribute('aria-label', p.titulo);
    this.fijos = [];
    const encima: SVGElement[] = [];
    for (const e of p.elems) {
      if (e.k === 'rect') {
        const r = nuevo('rect', { x: e.x, y: e.y, width: e.w, height: e.h }, e.c);
        if (e.color) r.setAttribute('fill', e.color);
        if (e.mueble) r.setAttribute('data-mueble', e.mueble);
        this.svg.append(r);
      } else if (e.k === 'linea') this.svg.append(nuevo('line', { x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2 }, e.c));
      else {
        const g = nuevo('g', {}, e.k === 'marca' ? 'marca' : `rotulo ${e.c}`);
        const opciones: (typeof this.fijos)[number]['opciones'] = [];
        if (e.k === 'marca') {
          const t = nuevo('text', { y: 4 });
          t.textContent = String(e.n);
          g.append(nuevo('circle', { r: 10 }), t);
        } else for (const lineas of e.op) {
          const t = nuevo('text', {});
          lineas.forEach((s, i) => {
            const l = nuevo('tspan', { x: 0, y: (e.dy ?? 4) + (i - (lineas.length - 1) / 2) * ALTO_LINEA }, i < lineas.length - 1 ? 'fuerte' : '');
            l.textContent = s;
            t.append(l);
          });
          g.append(t);
          opciones.push({ nodo: t, ancho: 0, alto: lineas.length * ALTO_LINEA });
        }
        encima.push(g);
        this.fijos.push({ g, e, opciones });
      }
    }
    this.svg.append(...encima);
    // si dos rótulos chocan, gana el de más arriba en esta lista
    const orden = ['marca', 'cota', 'sala', 'puerta', 'ventana', 'duda', 'nombre'];
    this.fijos.sort((a, b) => orden.indexOf(claseDe(a.e)) - orden.indexOf(claseDe(b.e)));
    for (const f of this.fijos) for (const o of f.opciones) o.ancho = Math.max(...Array.from(o.nodo.children, (t) => (t as SVGTSpanElement).getComputedTextLength()));
    this.ajustar();
    if (fija) Object.assign(this, fija);
  }

  ajustar() {
    if (!this.plano) return;
    const c = this.plano.caja;
    this.k = this.kAjuste = this.escalaPara(c.w, c.h);
    this.cx = c.x + c.w / 2; this.cy = c.y + c.h / 2;
    this.pintar();
  }

  zoom(f: number, px = this.tam.w / 2, py = this.tam.h / 2) {
    const k = Math.min(this.kAjuste * 1.5, Math.max(this.kAjuste / 40, this.k * f));
    this.cx += (px - this.tam.w / 2) * (this.k - k);
    this.cy += (py - this.tam.h / 2) * (this.k - k);
    this.k = k;
    this.pintar();
  }

  /** Centra un mueble a un zoom cómodo; `tapado` = px cubiertos abajo por la ficha. */
  enfocar(mueble: string, tapado = 0) {
    const r = this.plano?.elems.find((e) => e.k === 'rect' && e.mueble === mueble);
    if (r?.k !== 'rect') return;
    this.k = Math.min(this.kAjuste, Math.max(r.w, r.h) * 3 / Math.min(this.tam.w, this.tam.h - tapado));
    this.cx = r.x + r.w / 2; this.cy = r.y + r.h / 2 + (tapado / 2) * this.k;
    this.pintar();
  }
  /** Sube el plano lo justo para que un mueble no quede debajo de la ficha. */
  asomar(mueble: string, tapado: number) {
    const r = this.plano?.elems.find((e) => e.k === 'rect' && e.mueble === mueble);
    if (r?.k !== 'rect') return;
    const abajo = (r.y + r.h - this.cy) / this.k + this.tam.h / 2, sobra = abajo + 24 - (this.tam.h - tapado);
    if (sobra > 0) { this.cy += sobra * this.k; this.pintar(); }
  }
  marcar(mueble: string | null) {
    this.svg.querySelectorAll('.elegido').forEach((e) => e.classList.remove('elegido'));
    if (mueble) this.svg.querySelectorAll(`[data-mueble="${CSS.escape(mueble)}"]`).forEach((e) => e.classList.add('elegido'));
  }

  /** Resalta por un momento los muebles que cambiaron. */
  destacar(muebles: Set<string>, ms: number) {
    const l = Array.from(this.svg.querySelectorAll('.mueble[data-mueble], .colgado[data-mueble]')).filter((e) => muebles.has(e.getAttribute('data-mueble')!));
    l.forEach((e) => e.classList.add('cambiado'));
    setTimeout(() => l.forEach((e) => e.classList.remove('cambiado')), ms);
  }

  private pintar() {
    this.pendiente ||= requestAnimationFrame(() => {
      this.pendiente = 0;
      const { w, h } = this.tam, k = this.k, c = this.plano!.caja;
      this.cx = Math.min(c.x + c.w, Math.max(c.x, this.cx)); this.cy = Math.min(c.y + c.h, Math.max(c.y, this.cy));
      this.svg.setAttribute('viewBox', `${this.cx - (w * k) / 2} ${this.cy - (h * k) / 2} ${w * k} ${h * k}`);
      const puestos: number[][] = []; // cajas ocupadas, en píxeles: x0, y0, x1, y1
      const libre = (b: number[]) => !puestos.some((q) => b[0] < q[2] && b[2] > q[0] && b[1] < q[3] && b[3] > q[1]);
      for (const { g, e, opciones } of this.fijos) {
        const px = e.x / k, py = e.y / k;
        g.setAttribute('transform', `translate(${e.x} ${e.y})${e.k === 'texto' && e.vertical ? ' rotate(-90)' : ''} scale(${k})`);
        if (e.k !== 'texto') { puestos.push([px - 11, py - 11, px + 11, py + 11]); continue; }
        let puesta = false;
        for (const o of opciones) {
          const a = o.ancho / 2, h = o.alto / 2 - 2, d = (e.dy ?? 4) - 4;
          const b = e.vertical ? [px + d - h, py - a, px + d + h, py + a] : [px - a, py + d - h, px + a, py + d + h];
          const cabe: boolean = !puesta && (o.ancho + 2) * k <= e.ancho && (!e.alto || o.alto * k <= e.alto) && libre(b);
          if (cabe) puestos.push(b);
          o.nodo.style.display = cabe ? '' : 'none';
          puesta ||= cabe;
        }
      }
    });
  }

  private abajo(e: PointerEvent) {
    this.svg.setPointerCapture(e.pointerId);
    if (!this.dedos.size) this.movido = 0;
    this.dedos.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    if (this.dedos.size > 1) this.movido = Infinity; // un pellizco nunca es un toque
  }
  private mover(e: PointerEvent) {
    const antes = this.dedos.get(e.pointerId);
    if (!antes) return;
    const ahora = { x: e.offsetX, y: e.offsetY };
    const otro = [...this.dedos].find(([id]) => id !== e.pointerId)?.[1];
    this.dedos.set(e.pointerId, ahora);
    if (otro) {
      const d0 = Math.hypot(antes.x - otro.x, antes.y - otro.y), d1 = Math.hypot(ahora.x - otro.x, ahora.y - otro.y);
      this.cx -= ((ahora.x - antes.x) / 2) * this.k; this.cy -= ((ahora.y - antes.y) / 2) * this.k;
      this.zoom(Math.max(1, d0) / Math.max(1, d1), (ahora.x + otro.x) / 2, (ahora.y + otro.y) / 2);
    } else {
      this.movido += Math.hypot(ahora.x - antes.x, ahora.y - antes.y);
      if (this.movido < 6) return;
      this.cx -= (ahora.x - antes.x) * this.k; this.cy -= (ahora.y - antes.y) * this.k;
      this.pintar();
    }
  }
  private arriba(e: PointerEvent) {
    if (!this.dedos.delete(e.pointerId) || this.dedos.size || this.movido >= 6 || e.type === 'pointercancel') return;
    const ahora = performance.now(), u = this.ultimoToque;
    if (ahora - u.t < 320 && Math.hypot(e.offsetX - u.x, e.offsetY - u.y) < 30) { this.ultimoToque.t = 0; this.zoom(1 / 2.2, e.offsetX, e.offsetY); return; }
    this.ultimoToque = { t: ahora, x: e.offsetX, y: e.offsetY };
    // con el puntero capturado, el destino del evento es el svg: se busca lo que hay debajo
    const m = document.elementsFromPoint(e.clientX, e.clientY).find((x) => x.hasAttribute('data-mueble'));
    this.alTocar(m?.getAttribute('data-mueble') ?? null);
  }
}
