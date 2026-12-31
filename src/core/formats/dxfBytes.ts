/**
 * Bytes de un archivo DXF -> texto DXF: admite el DXF binario (R10 a 2018) y elige la codificación correcta del ASCII.
 * Funciones puras (navegador, worker y Node).
 */

const SENTINEL = 'AutoCAD Binary DXF';

export function isBinaryDxf(b: Uint8Array): boolean {
  if (b.length < 24) return false;
  for (let i = 0; i < SENTINEL.length; i++) if (b[i] !== SENTINEL.charCodeAt(i)) return false;
  return true;
}

/** Codificación de $DWGCODEPAGE como etiqueta de TextDecoder. */
export function codepageLabel(cp: string | undefined): string {
  const m = /(\d{3,5})/.exec(cp ?? '');
  const n = m ? Number(m[1]) : 1252;
  if (n >= 1250 && n <= 1258) return `windows-${n}`;
  const other: Record<number, string> = { 874: 'windows-874', 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 866: 'ibm866', 65001: 'utf-8' };
  return other[n] ?? 'windows-1252';
}

const decoder = (label: string): TextDecoder => { try { return new TextDecoder(label); } catch { return new TextDecoder('windows-1252'); } };

/** Desde R2007 (AC1021) el DXF es UTF-8; antes usa la página de códigos de $DWGCODEPAGE. */
function labelFor(version: string | undefined, codepage: string | undefined): string {
  const v = /^AC(\d{4})/.exec(version ?? '');
  return v && Number(v[1]) >= 1021 ? 'utf-8' : codepageLabel(codepage);
}

/** Texto de un DXF en bytes (ASCII o binario). */
export function decodeDxfBytes(b: Uint8Array): string {
  if (isBinaryDxf(b)) return binaryDxfToText(b);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  const utf8 = new TextDecoder('utf-8').decode(b);
  if (!utf8.includes('�')) return utf8; // ASCII puro o UTF-8 válido
  const head = new TextDecoder('windows-1252').decode(b.subarray(0, Math.min(b.length, 200_000)));
  const val = (name: string): string | undefined => new RegExp(`\\${name}\\s*\\r?\\n\\s*\\d+\\s*\\r?\\n([^\\r\\n]*)`).exec(head)?.[1].trim();
  const label = labelFor(val('$ACADVER'), val('$DWGCODEPAGE'));
  return label === 'utf-8' ? utf8 : decoder(label).decode(b);
}

type Kind = 's' | 'd' | 'i16' | 'i32' | 'i64' | 'bool' | 'bin';
function kindOf(c: number): Kind {
  if (c < 10) return 's';
  if (c < 60) return 'd';
  if (c < 80) return 'i16';
  if (c < 90) return 'i16';
  if (c < 100) return 'i32';
  if (c < 110) return 's';
  if (c < 150) return 'd';
  if (c >= 160 && c < 170) return 'i64';
  if (c >= 170 && c < 180) return 'i16';
  if (c >= 210 && c < 240) return 'd';
  if (c >= 270 && c < 290) return 'i16';
  if (c >= 290 && c < 300) return 'bool';
  if (c >= 310 && c < 320) return 'bin';
  if (c >= 300 && c < 370) return 's';
  if (c >= 370 && c < 390) return 'i16';
  if (c >= 390 && c < 400) return 's';
  if (c >= 400 && c < 410) return 'i16';
  if (c >= 410 && c < 420) return 's';
  if (c >= 420 && c < 430) return 'i32';
  if (c >= 430 && c < 440) return 's';
  if (c >= 440 && c < 460) return 'i32';
  if (c >= 460 && c < 470) return 'd';
  if (c >= 470 && c < 482) return 's';
  if (c === 1004) return 'bin';
  if (c >= 1010 && c < 1060) return 'd';
  if (c >= 1060 && c < 1071) return 'i16';
  if (c === 1071) return 'i32';
  return 's';
}

/** Convierte un DXF binario en su equivalente ASCII (pares código/valor). */
export function binaryDxfToText(b: Uint8Array): string {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = 22; // "AutoCAD Binary DXF\r\n\x1a\0"
  // R12 y anteriores: código de 1 byte (255 = sigue un entero de 2); desde R13, 2 bytes. El primer grupo siempre es 0 / SECTION.
  const wide = b[o + 1] === 0;
  let version: string | undefined, codepage: string | undefined, dec = decoder('windows-1252');
  let pending = '';
  const out: string[] = [];
  const fail = (): never => { throw new Error('El DXF binario está dañado o incompleto.'); };
  while (o < b.length) {
    let code: number;
    if (o + 1 >= b.length) break;
    if (wide) { code = dv.getInt16(o, true); o += 2; }
    else { code = b[o++]; if (code === 255) { code = dv.getInt16(o, true); o += 2; } }
    let v: string;
    const k = kindOf(code);
    if (k === 's') {
      let e = o;
      while (e < b.length && b[e] !== 0) e++;
      if (e >= b.length) fail();
      v = dec.decode(b.subarray(o, e)).replace(/\r?\n|\r/g, '^J'); // un salto dentro del valor descuadraría los pares
      o = e + 1;
    } else if (k === 'bin') { const n = b[o++]; let h = ''; for (let i = 0; i < n; i++) h += b[o + i].toString(16).padStart(2, '0'); v = h.toUpperCase(); o += n; }
    else {
      const size = k === 'd' || k === 'i64' ? 8 : k === 'i32' ? 4 : k === 'i16' ? 2 : 1;
      if (o + size > b.length) fail();
      if (k === 'd') v = String(dv.getFloat64(o, true));
      else if (k === 'i64') v = String(dv.getBigInt64(o, true));
      else if (k === 'i32') v = String(dv.getInt32(o, true));
      else if (k === 'i16') v = String(dv.getInt16(o, true));
      else v = String(b[o]);
      o += size;
    }
    out.push(String(code), v);
    if (code === 9) pending = v;
    else if (pending) {
      if (pending === '$ACADVER') version = v;
      if (pending === '$DWGCODEPAGE') codepage = v;
      if (pending === '$ACADVER' || pending === '$DWGCODEPAGE') dec = decoder(labelFor(version, codepage));
      pending = '';
    }
    if (code === 0 && v === 'EOF') return out.join('\r\n') + '\r\n';
  }
  return fail(); // sin EOF: el archivo está cortado
}
