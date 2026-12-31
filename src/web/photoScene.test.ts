import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { buildPhotoScene, packScene, skyPixels, unpackScene, type PhotoOpts } from './photoScene';
import type { PhotoStage } from './viewer';

const opts: PhotoOpts = { light: 'estudio', angle: 0, walls: 'despejar', background: '#ffffff', floor: true };
const at = (x: number, y: number, z: number) => new THREE.Matrix4().makeTranslation(x, y, z);
const wall = { material: new THREE.MeshStandardMaterial({ color: '#7c8da3', transparent: true, opacity: 0.6 }), kind: 'plan' as const };
function stage(mas: Partial<PhotoStage> = {}): PhotoStage {
  return {
    parts: [
      { geometry: new THREE.BoxGeometry(600, 700, 500), material: new THREE.MeshStandardMaterial({ color: '#d8b98a', roughness: 0.85 }), matrix: at(300, 350, 250), faded: false, glass: false },
      { geometry: new THREE.BoxGeometry(600, 6, 500), material: new THREE.MeshStandardMaterial({ color: '#bfe3ea', transparent: true, opacity: 0.35 }), matrix: at(300, 800, 250), faded: false, glass: true },
      { geometry: new THREE.BoxGeometry(600, 700, 18), material: new THREE.MeshStandardMaterial(), matrix: at(300, 350, 510), faded: true, glass: false },
    ],
    around: [
      { ...wall, geometry: new THREE.BoxGeometry(3000, 2400, 90), matrix: at(300, 1200, 1500) }, // entre la cámara y el mueble
      { ...wall, geometry: new THREE.BoxGeometry(3000, 2400, 90), matrix: at(300, 1200, -90) }, // detrás
      { geometry: new THREE.PlaneGeometry(800, 90), material: new THREE.MeshBasicMaterial(), matrix: at(0, 3, 0), kind: 'plan' }, // marca de una puerta
    ],
    box: new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(600, 803, 519)), camera: { position: [300, 700, 4000], target: [300, 400, 250], fov: 35 }, houseWalls: true, ...mas,
  };
}
const meshes = (s: THREE.Scene) => { const out: THREE.Mesh[] = []; s.traverse((x) => { if (x instanceof THREE.Mesh) out.push(x); }); return out; };

test('imagen realista: vidrio que deja pasar la luz, frentes transparentes, muros opacos y en metros', () => {
  const ps = buildPhotoScene(stage(), opts, 1.6), all = meshes(ps.scene), m = all.map((x) => x.material as THREE.MeshPhysicalMaterial);
  assert.equal(m.filter((x) => x.transmission === 1).length, 1);
  assert.equal(m.filter((x) => x.transparent && x.opacity === 0.1).length, 1);
  assert.equal(all.length, 5); // 3 piezas, el muro de atrás y el suelo: el muro que tapa y la marca del plano no van
  const size = new THREE.Box3().setFromObject(all[0]).getSize(new THREE.Vector3());
  assert.ok(Math.abs(size.x - 0.6) < 1e-6 && Math.abs(size.y - 0.7) < 1e-6);
  assert.ok(Math.abs(ps.camera.position.z - 4) < 1e-6);
  assert.equal(meshes(buildPhotoScene(stage(), { ...opts, walls: 'todos' }, 1).scene).length, 6);
  assert.equal(meshes(buildPhotoScene(stage(), { ...opts, walls: 'ninguno', floor: false }, 1).scene).length, 3);
  assert.throws(() => buildPhotoScene(stage({ parts: [], around: [] }), opts, 1), /No hay nada/);
});

test('imagen realista: la escena llega igual al proceso que la calcula', async () => {
  const ps = buildPhotoScene(stage(), opts, 1.6), doc = structuredClone(await packScene(ps)), back = await unpackScene(doc);
  const a = meshes(ps.scene), b = meshes(back.scene);
  assert.equal(a.length, b.length);
  a.forEach((x, i) => {
    const p = new THREE.Box3().setFromObject(x), q = new THREE.Box3().setFromObject(b[i]);
    assert.ok(p.min.distanceTo(q.min) < 1e-5 && p.max.distanceTo(q.max) < 1e-5);
    const m = x.material as THREE.MeshPhysicalMaterial, n = b[i].material as THREE.MeshPhysicalMaterial;
    assert.deepEqual([m.color.getHex(), m.opacity, m.transparent, m.transmission ?? 0, m.side], [n.color.getHex(), n.opacity, n.transparent, n.transmission, n.side]);
  });
  assert.ok(ps.camera.matrixWorld.elements.every((v, i) => Math.abs(v - back.camera.matrixWorld.elements[i]) < 1e-5));
});

test('imagen realista: la luz viene de donde se pide', () => {
  const brightest = (angle: number) => { const px = skyPixels({ light: 'dia', angle }, [0, 1], 360, 180); let k = 0; for (let i = 0; i < px.length; i += 4) if (px[i] > px[k]) k = i; const x = ((k / 4) % 360 + 0.5) / 360, lon = (x - 0.5) * 2 * Math.PI; return [Math.cos(lon), Math.sin(lon)]; };
  const front = brightest(0), right = brightest(90); // la cámara está en +Z y mira a −Z: su derecha es +X
  assert.ok(front[1] > 0.9, String(front));
  assert.ok(right[0] > 0.9, String(right));
  assert.ok(brightest(-90)[0] < -0.9);
});

test('imagen realista: la biblioteca pesada se carga solo al pedir la imagen, y el cálculo corre aislado', () => {
  const read = (f: string) => fs.readFileSync(path.resolve(import.meta.dirname, '../..', f), 'utf8');
  for (const f of ['src/web/main.ts', 'src/web/photoDialog.ts', 'src/web/photoScene.ts', 'src/web/viewer.ts']) assert.doesNotMatch(read(f), /^import (?!type).*(photoTracer|three-gpu-pathtracer|three-mesh-bvh)/m, f);
  for (const s of ['contextIsolation: true', 'nodeIntegration: false', 'sandbox: true', "action: 'deny'"]) assert.ok(read('electron/foto.cjs').includes(s), s);
});
