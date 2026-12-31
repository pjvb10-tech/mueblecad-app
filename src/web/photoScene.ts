import * as THREE from 'three';
import type { PhotoStage } from './viewer';

/**
 * Prepara la imagen realista a partir de lo que muestra el visor: escena aparte en metros, materiales físicos, muros opacos y luz.
 * No toca el proyecto ni la escena del visor. El cálculo está en photoTracer.ts (se carga solo al pedir una imagen).
 */

export type Light = 'estudio' | 'dia' | 'tarde';
export type Walls = 'despejar' | 'todos' | 'ninguno';

export interface PhotoOpts {
  light: Light;
  /** De dónde viene la luz, en grados respecto de la cámara (0 = desde la cámara, 90 = desde la derecha). */
  angle: number;
  walls: Walls;
  background: string;
  floor: boolean;
}

/** Milímetros a metros: el trazador separa los rebotes de la superficie con una distancia fija pensada para esa escala. */
const M = 0.001;
const WALL = '#efede8';

interface Preset { sky: number[]; horizon: number[]; ground: number[]; sun: number[]; strength: number; elevation: number; radius: number }
const PRESETS: Record<Light, Preset> = {
  estudio: { sky: [1, 1, 1], horizon: [0.75, 0.76, 0.78], ground: [0.45, 0.45, 0.45], sun: [1, 0.98, 0.95], strength: 9, elevation: 50, radius: 22 },
  dia: { sky: [0.62, 0.78, 1], horizon: [0.85, 0.92, 1], ground: [0.4, 0.39, 0.37], sun: [1, 0.95, 0.86], strength: 260, elevation: 42, radius: 3.5 },
  tarde: { sky: [0.42, 0.5, 0.72], horizon: [1, 0.74, 0.5], ground: [0.33, 0.28, 0.24], sun: [1, 0.66, 0.36], strength: 230, elevation: 20, radius: 3.5 },
};

/** Cielo con un sol (o caja de luz) suave, en proyección equirrectangular. `toCamera`: dirección horizontal del mueble a la cámara. */
export function skyPixels(o: Pick<PhotoOpts, 'light' | 'angle'>, toCamera: [number, number], w = 512, h = 256): Float32Array<ArrayBuffer> {
  const p = PRESETS[o.light], az = Math.atan2(toCamera[1], toCamera[0]) - THREE.MathUtils.degToRad(o.angle), el = THREE.MathUtils.degToRad(p.elevation);
  const sun = [Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)], edge = Math.cos(THREE.MathUtils.degToRad(p.radius)), soft = Math.cos(THREE.MathUtils.degToRad(p.radius * 1.35));
  const out = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const lat = ((y + 0.5) / h - 0.5) * Math.PI, dy = Math.sin(lat), c = Math.cos(lat);
    for (let x = 0; x < w; x++) {
      const lon = ((x + 0.5) / w - 0.5) * 2 * Math.PI; // misma convención que equirectUv de three: u = atan(z, x) / 2π + 0,5
      const d = c * Math.cos(lon) * sun[0] + dy * sun[1] + c * Math.sin(lon) * sun[2], s = THREE.MathUtils.smoothstep(d, soft, edge) * p.strength;
      const t = Math.sqrt(Math.abs(dy)), far = dy >= 0 ? p.sky : p.ground, i = (y * w + x) * 4;
      for (let k = 0; k < 3; k++) out[i + k] = p.horizon[k] * (1 - t) + far[k] * t + p.sun[k] * s;
      out[i + 3] = 1;
    }
  }
  return out;
}

const skyTexture = (px: Float32Array<ArrayBuffer>) => {
  const t = new THREE.DataTexture(px, 512, 256, THREE.RGBAFormat, THREE.FloatType, THREE.EquirectangularReflectionMapping, THREE.RepeatWrapping, THREE.ClampToEdgeWrapping, THREE.LinearFilter, THREE.LinearFilter);
  t.needsUpdate = true;
  return t;
};

export interface PhotoScene { scene: THREE.Scene; camera: THREE.PerspectiveCamera; dispose(): void }

export function buildPhotoScene(stage: PhotoStage, o: PhotoOpts, aspect: number): PhotoScene {
  if (!stage.parts.length && !stage.around.length) throw new Error('No hay nada a la vista para hacer la imagen.');
  const scene = new THREE.Scene(), root = new THREE.Group(), geometries: THREE.BufferGeometry[] = [], materials: THREE.Material[] = [];
  root.scale.setScalar(M);
  scene.add(root);
  const add = (g: THREE.BufferGeometry, m: THREE.Material, matrix?: THREE.Matrix4) => {
    const mesh = new THREE.Mesh(g, m);
    if (matrix) { mesh.matrixAutoUpdate = false; mesh.matrix.copy(matrix); }
    root.add(mesh);
    materials.push(m);
    return mesh;
  };
  const glass = () => new THREE.MeshPhysicalMaterial({ color: '#f2fbf8', roughness: 0.02, metalness: 0, transmission: 1, ior: 1.5 });
  for (const p of stage.parts) {
    if (!p.geometry.userData.shared) geometries.push(p.geometry);
    let m: THREE.Material = p.material;
    if (p.glass) { m.dispose(); m = glass(); }
    if (p.faded) { m.transparent = true; m.opacity = 0.1; }
    add(p.geometry, m, p.matrix);
  }

  // entorno: los muros translúcidos del visor pasan a ser muros de verdad
  const cam = new THREE.Vector3(...stage.camera.position), target = new THREE.Vector3(...stage.camera.target);
  const box = stage.box.isEmpty() ? new THREE.Box3().setFromCenterAndSize(target, new THREE.Vector3(1, 1, 1)) : stage.box;
  const center = box.getCenter(new THREE.Vector3()), half = box.getSize(new THREE.Vector3()).multiplyScalar(0.4);
  const seen = [center, target, ...[-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => center.clone().add(new THREE.Vector3(x * half.x, y * half.y, z * half.z)))))];
  /** ¿Se interpone entre la cámara y los muebles? */
  const blocks = (mesh: THREE.Mesh) => {
    mesh.updateMatrixWorld(true);
    const ray = new THREE.Raycaster();
    return seen.some((p) => {
      const to = p.clone().sub(cam), dist = to.length() * M;
      ray.set(cam.clone().multiplyScalar(M), to.normalize());
      ray.far = dist * 0.98;
      return ray.intersectObject(mesh, false).length > 0;
    });
  };
  let floor = false;
  for (const a of stage.around) {
    const from = a.material as THREE.MeshStandardMaterial;
    const mark = a.geometry.type === 'PlaneGeometry'; // marca de puertas y ventanas sobre el plano
    if (a.opening === 'unknown' || (a.kind === 'plan' && from.type === 'MeshBasicMaterial' && (stage.houseWalls || mark))) continue;
    if (a.kind === 'finish') {
      add(a.geometry, new THREE.MeshStandardMaterial({ map: from.map, roughness: 0.35 }), a.matrix);
      floor = true;
      continue;
    }
    const base = a.kind === 'room' && !from.transparent; // piso del espacio
    if (base) floor = true;
    if (o.walls === 'ninguno' && !base) continue;
    const mesh = add(a.geometry, a.opening === 'window' ? glass() : new THREE.MeshStandardMaterial({ color: a.opening === 'door' ? '#d9c9b2' : base ? '#cfd2d4' : WALL, roughness: 0.9, side: THREE.DoubleSide }), a.matrix);
    if (!base && o.walls === 'despejar') { root.updateMatrixWorld(true); if (blocks(mesh)) root.remove(mesh); }
  }
  if (o.floor) {
    const size = box.getSize(new THREE.Vector3()).length(), r = Math.max(15000, size * 12), g = new THREE.CircleGeometry(r, 64);
    geometries.push(g);
    const m = add(g, new THREE.MeshStandardMaterial({ color: '#d4d4d2', roughness: 0.75 }));
    m.rotation.x = -Math.PI / 2;
    m.position.set(center.x, floor ? -25 : Math.min(0, box.min.y) - 0.5, center.z);
  }

  const sky = skyTexture(skyPixels(o, [cam.x - center.x, cam.z - center.z]));
  scene.environment = sky;
  scene.background = new THREE.Color(o.background);
  const camera = new THREE.PerspectiveCamera(stage.camera.fov, aspect, 0.01, 200);
  camera.position.copy(cam).multiplyScalar(M);
  camera.lookAt(target.multiplyScalar(M));
  scene.updateMatrixWorld(true);
  camera.updateMatrixWorld(true);
  return { scene, camera, dispose() { for (const g of geometries) g.dispose(); for (const m of materials) m.dispose(); sky.dispose(); } };
}

/** Texturas aún sin cargar (fotos de materiales): el trazador no sabe esperarlas. */
export async function texturesReady(scene: THREE.Scene, ms = 8000): Promise<void> {
  const maps = new Set<THREE.Texture>();
  scene.traverse((x) => { const m = (x as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined; if (m?.map) maps.add(m.map); });
  const until = Date.now() + ms;
  while ([...maps].some((t) => !t.image || (t.image instanceof HTMLImageElement && !t.image.complete))) {
    if (Date.now() > until) throw new Error('No se pudo cargar la foto de un material. Revísala en «Materiales».');
    await new Promise((r) => setTimeout(r, 50));
  }
}

// --- envío al proceso que calcula (solo datos: se copian entre procesos) ---

interface PackedMaterial { color: number[]; roughness: number; metalness: number; opacity: number; transparent: boolean; side: THREE.Side; transmission: number; ior: number; map: number }
export interface PhotoDoc {
  geometries: { position: Float32Array; normal: Float32Array | null; uv: Float32Array | null; index: Uint32Array | null }[];
  textures: { png: Uint8Array; repeat: number[]; offset: number[]; center: number[]; rotation: number }[];
  materials: PackedMaterial[];
  meshes: { geometry: number; material: number; matrix: number[] }[];
  sky: Float32Array;
  background: number[];
  camera: { fov: number; aspect: number; matrix: number[] };
}

const floats = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined, n: number): Float32Array | null => {
  if (!a) return null;
  const out = new Float32Array(a.count * n);
  for (let i = 0; i < a.count; i++) for (let k = 0; k < n; k++) out[i * n + k] = a.getComponent(i, k);
  return out;
};
async function png(image: CanvasImageSource & { width: number; height: number }): Promise<Uint8Array> {
  const k = Math.min(1, 2048 / Math.max(image.width, image.height)), c = document.createElement('canvas'); // el trazador no usa más que eso
  c.width = Math.max(1, Math.round(image.width * k)); c.height = Math.max(1, Math.round(image.height * k));
  c.getContext('2d')!.drawImage(image, 0, 0, c.width, c.height);
  const b = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
  if (!b) throw new Error('No se pudo leer la textura de un material.');
  return new Uint8Array(await b.arrayBuffer());
}

export async function packScene(ps: PhotoScene): Promise<PhotoDoc> {
  const doc: PhotoDoc = { geometries: [], textures: [], materials: [], meshes: [], sky: (ps.scene.environment!.image as { data: Float32Array }).data, background: (ps.scene.background as THREE.Color).toArray(), camera: { fov: ps.camera.fov, aspect: ps.camera.aspect, matrix: ps.camera.matrixWorld.toArray() } };
  const known = new Map<unknown, number>(), once = <T>(key: unknown, list: T[], make: () => T) => { let i = known.get(key); if (i === undefined) { i = list.push(make()) - 1; known.set(key, i); } return i; };
  const maps: THREE.Texture[] = [];
  ps.scene.traverse((x) => {
    if (!(x instanceof THREE.Mesh)) return;
    const g = x.geometry as THREE.BufferGeometry, m = x.material as THREE.MeshPhysicalMaterial;
    doc.meshes.push({
      geometry: once(g, doc.geometries, () => ({ position: floats(g.attributes.position, 3)!, normal: floats(g.attributes.normal, 3), uv: floats(g.attributes.uv, 2), index: g.index ? Uint32Array.from(g.index.array) : null })),
      material: once(m, doc.materials, () => ({ color: m.color.toArray(), roughness: m.roughness, metalness: m.metalness, opacity: m.opacity, transparent: m.transparent, side: m.side, transmission: m.transmission ?? 0, ior: m.ior ?? 1.5, map: m.map ? once(m.map, maps, () => m.map!) : -1 })),
      matrix: x.matrixWorld.toArray(),
    });
  });
  for (const t of maps) doc.textures.push({ png: await png(t.image as HTMLCanvasElement), repeat: t.repeat.toArray(), offset: t.offset.toArray(), center: t.center.toArray(), rotation: t.rotation });
  return doc;
}

export async function unpackScene(doc: PhotoDoc): Promise<PhotoScene> {
  const scene = new THREE.Scene();
  const textures = await Promise.all(doc.textures.map(async (t) => {
    const img = new Image();
    img.src = URL.createObjectURL(new Blob([t.png as BlobPart], { type: 'image/png' }));
    try { await img.decode(); } finally { URL.revokeObjectURL(img.src); }
    const x = new THREE.Texture(img);
    x.colorSpace = THREE.SRGBColorSpace;
    x.wrapS = x.wrapT = THREE.RepeatWrapping;
    x.repeat.fromArray(t.repeat); x.offset.fromArray(t.offset); x.center.fromArray(t.center); x.rotation = t.rotation;
    x.needsUpdate = true;
    return x;
  }));
  const geometries = doc.geometries.map((d) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(d.position, 3));
    if (d.index) g.setIndex(new THREE.BufferAttribute(d.index, 1));
    if (d.normal) g.setAttribute('normal', new THREE.BufferAttribute(d.normal, 3)); else g.computeVertexNormals();
    if (d.uv) g.setAttribute('uv', new THREE.BufferAttribute(d.uv, 2));
    return g;
  });
  const materials = doc.materials.map(({ color, map, ...m }) => new THREE.MeshPhysicalMaterial({ ...m, color: new THREE.Color().fromArray(color), map: textures[map] ?? null }));
  for (const d of doc.meshes) {
    const m = new THREE.Mesh(geometries[d.geometry], materials[d.material]);
    m.matrixAutoUpdate = false;
    m.matrix.fromArray(d.matrix);
    scene.add(m);
  }
  const sky = skyTexture(new Float32Array(doc.sky));
  scene.environment = sky;
  scene.background = new THREE.Color().fromArray(doc.background);
  const camera = new THREE.PerspectiveCamera(doc.camera.fov, doc.camera.aspect, 0.01, 200);
  new THREE.Matrix4().fromArray(doc.camera.matrix).decompose(camera.position, camera.quaternion, camera.scale);
  scene.updateMatrixWorld(true);
  camera.updateMatrixWorld(true);
  return { scene, camera, dispose() { for (const x of [...geometries, ...materials, ...textures, sky]) x.dispose(); } };
}
