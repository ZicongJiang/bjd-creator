import { BufferAttribute, Matrix4, Mesh, Vector3, type Object3D } from 'three';
import type { TriMesh } from './stl';

export interface MorphAsset {
  mesh: Mesh;
  /** Node transform inside the GLB. Viewer scaling must never reach the export. */
  matrix: Matrix4;
}

export function readMorphAsset(root: Object3D, requiredKeys: string[]): MorphAsset {
  const found: Mesh[] = [];
  root.traverse((node) => {
    if (node instanceof Mesh) found.push(node);
  });
  const mesh = found[0];
  if (found.length !== 1 || !mesh) throw new Error(`expected one mesh, found ${found.length}`);
  for (const key of requiredKeys) {
    if (mesh.morphTargetDictionary?.[key] === undefined) throw new Error(`shape key ${key} missing in GLB`);
  }
  root.updateMatrixWorld(true);
  return { mesh, matrix: mesh.matrixWorld.clone() };
}

export function applyWeights(mesh: Mesh, weights: Record<string, number>): void {
  for (const [key, value] of Object.entries(weights)) {
    mesh.morphTargetInfluences![mesh.morphTargetDictionary![key]!] = value;
  }
}

/**
 * Bake shape keys and node transforms into real vertices, then convert once
 * from glTF (metres, Y up) to production space (millimetres, Z up, face -Y).
 */
export function bakeToProduction({ mesh, matrix }: MorphAsset): TriMesh {
  const { geometry } = mesh;
  const base = geometry.getAttribute('position');
  const targets = geometry.morphAttributes.position ?? [];
  const influences = mesh.morphTargetInfluences ?? [];
  const flips = matrix.determinant() < 0;

  const positions = new Float64Array(base.count * 3);
  const v = new Vector3();
  const d = new Vector3();
  for (let i = 0; i < base.count; i++) {
    v.fromBufferAttribute(base as BufferAttribute, i);
    targets.forEach((target, k) => {
      const weight = influences[k] ?? 0;
      if (weight === 0) return;
      d.fromBufferAttribute(target as BufferAttribute, i);
      if (!geometry.morphTargetsRelative) d.sub(new Vector3().fromBufferAttribute(base as BufferAttribute, i));
      v.addScaledVector(d, weight);
    });
    v.applyMatrix4(matrix);
    positions.set([v.x * 1000, -v.z * 1000, v.y * 1000], i * 3);
  }
  const source = geometry.index;
  const indices = new Uint32Array(source ? source.count : base.count);
  for (let i = 0; i < indices.length; i++) {
    // Mirrored node transforms reverse winding, so swap two corners back.
    const from = flips && i % 3 !== 0 ? (i % 3 === 1 ? i + 1 : i - 1) : i;
    indices[i] = source ? source.getX(from) : from;
  }
  return { positions, indices };
}
