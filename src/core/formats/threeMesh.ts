import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { TDSLoader } from 'three/examples/jsm/loaders/TDSLoader.js';
import { VRMLLoader } from 'three/examples/jsm/loaders/VRMLLoader.js';
import type { RawObject } from '../meshImport';
import { addTris, type ParsedMesh } from './meshTypes';

/** PLY, FBX, 3DS y VRML con los lectores de three.js. Este módulo se ejecuta en un worker o en Node, nunca en el hilo de la interfaz. */

// Las texturas no se usan (y sin DOM no se pueden cargar): se evita cualquier petición de red o a disco que pida el archivo.
(THREE.TextureLoader.prototype as unknown as { load: () => THREE.Texture }).load = () => new THREE.Texture();

function fromScene(root: THREE.Object3D): RawObject[] {
  root.updateMatrixWorld(true);
  const objs: RawObject[] = [];
  root.traverse((n) => {
    const mesh = n as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (mats.some((m) => m && m.depthWrite === false && m.side === THREE.BackSide)) return; // cielo / suelo de fondo de VRML
    const g = mesh.geometry, p = g.getAttribute('position');
    if (!p) return;
    const pos = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) { pos[i * 3] = p.getX(i); pos[i * 3 + 1] = p.getY(i); pos[i * 3 + 2] = p.getZ(i); }
    const path: string[] = [];
    for (let a = n.parent; a && a !== root; a = a.parent) if (a.name) path.unshift(a.name);
    const c = (mats[0] as THREE.MeshPhongMaterial | undefined)?.color;
    const o: RawObject = { name: n.name || path[path.length - 1] || `Objeto ${objs.length + 1}`, pos: [], idx: [], path, ...(c && !g.getAttribute('color') ? { color: `#${c.getHexString()}` } : {}) };
    const inst = n as THREE.InstancedMesh;
    addTris(o, pos, g.index?.array ?? null, mesh.matrixWorld.elements);
    if (inst.isInstancedMesh) throw new Error('El modelo usa copias instanciadas, no soportadas.');
    if (o.idx.length) objs.push(o);
    g.dispose();
  });
  return objs;
}
const buf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

export function parsePly(b: Uint8Array): ParsedMesh {
  const g = new PLYLoader().parse(buf(b));
  if (!g.index) throw new Error('El PLY es una nube de puntos (no tiene caras).');
  return { objs: fromScene(new THREE.Group().add(new THREE.Mesh(g))).map((o) => ({ ...o, name: 'Modelo', color: undefined })), avisos: [] };
}

/** GlobalSettings.UpAxis del FBX (0 = X, 1 = Y, 2 = Z); FBXLoader no lo aplica. */
export function fbxUpAxis(b: Uint8Array): 'x' | 'y' | 'z' {
  const axis = ['x', 'y', 'z'] as const;
  const key = [...'UpAxis'].map((c) => c.charCodeAt(0));
  for (let i = 0; i + 40 < b.length; i++) {
    if (b[i] !== 0x55 || key.some((c, k) => b[i + k] !== c)) continue;
    if (b[i + 6] === 0x53) { // binario: S"UpAxis" S"int" S"Integer" S"" I<int32>
      let o = i + 6;
      while (b[o] === 0x53 && o + 5 < b.length) o += 5 + (b[o + 1] | (b[o + 2] << 8));
      if (b[o] === 0x49) return axis[b[o + 1]] ?? 'y';
    } else if (b[i + 6] === 0x22) { // texto: P: "UpAxis", "int", "Integer", "",1
      const m = /^UpAxis"\s*,\s*"int"[^\n]*?,\s*(\d)\s*[\r\n]/.exec(new TextDecoder('latin1').decode(b.subarray(i, i + 80)));
      if (m) return axis[Number(m[1])] ?? 'y';
    }
  }
  return 'y';
}

export function parseFbx(b: Uint8Array): ParsedMesh {
  const avisos: string[] = [];
  // el lector usa `window` para imágenes incrustadas y cámaras: se presta solo durante la lectura (en Node y en workers no existe)
  const g = globalThis as { window?: unknown };
  const lend = typeof g.window === 'undefined';
  if (lend) g.window = globalThis;
  let scene: THREE.Group;
  try { scene = new FBXLoader().parse(buf(b), ''); } finally { if (lend) delete g.window; }
  const objs = fromScene(scene);
  if (!objs.length) throw new Error('El FBX no trae mallas (puede tener solo curvas o superficies NURBS): reexporta convirtiendo a malla.');
  const f = Number(scene.userData.unitScaleFactor);
  return { objs, toMm: (f > 0 ? f : 1) * 10, up: fbxUpAxis(b), avisos };
}

export function parse3ds(b: Uint8Array): ParsedMesh {
  return { objs: fromScene(new TDSLoader().parse(buf(b), '')), up: 'z', avisos: [] };
}

export function parseVrml(text: string): ParsedMesh {
  if (/^#VRML V1/.test(text)) throw new Error('Es un VRML 1.0; solo se lee VRML 2.0 / 97. Reexporta como VRML97, OBJ o STEP.');
  return { objs: fromScene(new VRMLLoader().parse(text, '')), up: 'y', avisos: [] };
}
