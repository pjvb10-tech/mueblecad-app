/**
 * Lector XML mínimo (sin DOM) para COLLADA, 3MF, AMF y SVG: funciona igual en el navegador, en un worker y en Node.
 * No resuelve entidades externas ni DTD (así un archivo malicioso no puede leer nada): solo las cinco entidades estándar y las numéricas.
 */
export interface XmlNode {
  /** Nombre local, sin prefijo de espacio de nombres. */
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  /** Texto directo del nodo (concatenado, sin el de los hijos). */
  text: string;
}

const MAX_DEPTH = 512;
const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function unescapeXml(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (all, e: string) => {
    if (e[0] !== '#') return ENT[e] ?? all;
    const n = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
  });
}
export const escapeXml = (s: string): string => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const local = (n: string): string => { const i = n.indexOf(':'); return i < 0 ? n : n.slice(i + 1); };

export function parseXml(src: string): XmlNode {
  const root: XmlNode = { tag: '#doc', attrs: {}, children: [], text: '' };
  const stack: XmlNode[] = [root];
  const n = src.length;
  let i = 0;
  while (i < n) {
    const lt = src.indexOf('<', i);
    const top = stack[stack.length - 1];
    if (lt < 0) break;
    if (lt > i) { const t = src.slice(i, lt); if (/\S/.test(t)) top.text += unescapeXml(t); }
    if (src.startsWith('<!--', lt)) { const e = src.indexOf('-->', lt + 4); i = e < 0 ? n : e + 3; continue; }
    if (src.startsWith('<![CDATA[', lt)) { const e = src.indexOf(']]>', lt + 9); top.text += src.slice(lt + 9, e < 0 ? n : e); i = e < 0 ? n : e + 3; continue; }
    if (src[lt + 1] === '?') { const e = src.indexOf('?>', lt); i = e < 0 ? n : e + 2; continue; }
    if (src[lt + 1] === '!') { // DOCTYPE (con posible subconjunto interno entre corchetes): se salta entero
      let d = 0, j = lt + 2;
      for (; j < n; j++) { const c = src[j]; if (c === '[') d++; else if (c === ']') d--; else if (c === '>' && d <= 0) break; }
      i = j + 1; continue;
    }
    // fin de la etiqueta, respetando comillas
    let j = lt + 1, q = '';
    for (; j < n; j++) { const c = src[j]; if (q) { if (c === q) q = ''; } else if (c === '"' || c === "'") q = c; else if (c === '>') break; }
    if (j >= n) throw new Error('XML incompleto o dañado (etiqueta sin cerrar).');
    if (src[lt + 1] === '/') {
      const name = local(src.slice(lt + 2, j).trim());
      for (let k = stack.length - 1; k > 0; k--) if (stack[k].tag === name) { stack.length = k; break; }
      i = j + 1; continue;
    }
    const self = src[j - 1] === '/';
    const body = src.slice(lt + 1, self ? j - 1 : j);
    const m = /^[^\s/>]+/.exec(body);
    if (!m) { i = j + 1; continue; }
    const node: XmlNode = { tag: local(m[0]), attrs: {}, children: [], text: '' };
    const re = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    re.lastIndex = m[0].length;
    let a: RegExpExecArray | null;
    while ((a = re.exec(body))) { const v = unescapeXml(a[2] ?? a[3] ?? ''); node.attrs[a[1]] = v; const l = local(a[1]); if (l !== a[1] && !(l in node.attrs)) node.attrs[l] = v; }
    top.children.push(node);
    if (!self) { stack.push(node); if (stack.length > MAX_DEPTH) throw new Error('XML con demasiados niveles anidados.'); }
    i = j + 1;
  }
  return root;
}

export const kids = (n: XmlNode | undefined, tag: string): XmlNode[] => n?.children.filter((c) => c.tag === tag) ?? [];
export const kid = (n: XmlNode | undefined, ...path: string[]): XmlNode | undefined => path.reduce<XmlNode | undefined>((cur, t) => cur?.children.find((c) => c.tag === t), n);
export function* walkXml(n: XmlNode): Generator<XmlNode> { for (const c of n.children) { yield c; yield* walkXml(c); } }
/** Texto como lista de números. */
export function numbers(s: string | undefined): number[] {
  if (!s) return [];
  const out: number[] = [];
  for (const t of s.trim().split(/[\s,]+/)) if (t) out.push(Number(t));
  return out;
}
