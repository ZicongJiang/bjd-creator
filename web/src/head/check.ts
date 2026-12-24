import type { ManifoldToplevel, Vec3 } from 'manifold-3d';
import { RegionField, type RegionSet } from './field';
import { deform, EXPORT_LEVEL, HeadModel, headScale, type Scale, type Stretch, type HeadMesh, type HeadRig, type HeadValues } from './rig';

export interface HeadCheck {
  ok: boolean;
  /** Test points beside the edited skin that lie on the wrong side of a surface. */
  crossings: number;
  /** Triangles that turned over compared with the original. */
  folded: number;
  /** Thinnest wall behind the edited skin in mm, now and before editing. */
  wallMm: number;
  baseWallMm: number;
  samples: number;
  /** Largest distance of the interface from a plane, in mm. */
  interfaceMm: number;
}

/** The interface counts as flat within this distance. */
export const FLAT_MM = 0.01;

/** Distance from the skin to a test point, in mm. */
const DEPTH = 0.02;
const REACH = 200;

function faceNormals(mesh: HeadMesh, p: Float64Array): Float64Array {
  const out = new Float64Array(mesh.triangles.length);
  for (let t = 0; t < out.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => mesh.triangles[t + k]! * 3) as [number, number, number];
    const u = [0, 1, 2].map((k) => p[b + k]! - p[a + k]!) as Vec3;
    const v = [0, 1, 2].map((k) => p[c + k]! - p[a + k]!) as Vec3;
    out.set([u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], t);
  }
  return out;
}

function measure(m: ManifoldToplevel, mesh: HeadMesh, moving: Uint32Array, positions: Float64Array, faces: Float64Array) {
  const solid = new m.Manifold(new m.Mesh({
    numProp: 3, vertProperties: new Float32Array(positions), triVerts: mesh.triangles,
  }));
  if (solid.status() !== 'NoError') throw new Error(`模型不是封闭实体：${solid.status()}`);
  const normals = new Float64Array(positions.length);
  mesh.triangles.forEach((v, i) => {
    const t = i - (i % 3);
    for (let k = 0; k < 3; k++) normals[v * 3 + k]! += faces[t + k]!;
  });
  const under: Vec3[] = [];
  const over: Vec3[] = [];
  let wall = Infinity;
  for (const v of moving) {
    const p = [0, 1, 2].map((k) => positions[v * 3 + k]!) as Vec3;
    const n = [0, 1, 2].map((k) => normals[v * 3 + k]!) as Vec3;
    const length = Math.hypot(...n) || 1;
    const along = (d: number): Vec3 => p.map((x, k) => x + (n[k]! / length) * d) as Vec3;
    const start = along(-DEPTH);
    under.push(start);
    over.push(along(DEPTH));
    const hit = solid.rayCast(start, along(-REACH))[0];
    if (hit) wall = Math.min(wall, Math.hypot(...hit.position.map((x, k) => x - p[k]!)));
  }
  // Clean skin has winding 1 just under it and 0 just over it.
  const crossings = solid.windingNumber(under).filter((w) => Math.round(w) !== 1).length
    + solid.windingNumber(over).filter((w) => Math.round(w) !== 0).length;
  solid.delete();
  return { crossings, wall };
}

/** Farthest distance of the flat interface points from the stretched plane, whose normal follows the inverse stretch. */
export function interfaceError({ interface: plane }: HeadRig, scale: Scale, base: Float64Array, positions: Float64Array): number {
  if (!plane) return 0;
  const normal = plane.normal.map((n, k) => n / scale[k]!);
  const length = Math.hypot(...normal);
  let worst = 0;
  for (let i = 0; i < base.length; i += 3) {
    const along = (p: Float64Array, n: number[]): number => p[i]! * n[0]! + p[i + 1]! * n[1]! + p[i + 2]! * n[2]!;
    if (Math.abs(along(base, plane.normal) - plane.offset) > 1e-5) continue;
    worst = Math.max(worst, Math.abs(along(positions, normal) - plane.offset) / length);
  }
  return worst;
}

/** Look for surfaces that pass through each other or fold over near the edited skin. */
export function checkHead(
  m: ManifoldToplevel, rig: HeadRig, regions: RegionSet, values: HeadValues, heightMm: number, stretch: Stretch,
): HeadCheck {
  const model = new HeadModel(rig);
  const mesh = model.mesh(1);
  const field = new RegionField(model);
  const weights = field.weights(regions, 1);
  const scale = headScale(rig, heightMm, stretch);
  const before = deform(mesh, {}, scale, weights);
  const after = deform(mesh, values, scale, weights);
  const facesBefore = faceNormals(mesh, before);
  const facesAfter = faceNormals(mesh, after);
  let folded = 0;
  for (let t = 0; t < facesAfter.length; t += 3) {
    const dot = facesBefore[t]! * facesAfter[t]! + facesBefore[t + 1]! * facesAfter[t + 1]!
      + facesBefore[t + 2]! * facesAfter[t + 2]!;
    if (dot <= 0) folded++;
  }
  const base = measure(m, mesh, weights.moving, before, facesBefore);
  const now = measure(m, mesh, weights.moving, after, facesAfter);
  const fine = model.mesh(EXPORT_LEVEL);
  const interfaceMm = interfaceError(rig, scale, fine.base, deform(fine, values, scale, field.weights(regions, EXPORT_LEVEL)));
  return {
    ok: now.crossings === 0 && folded === 0 && interfaceMm < FLAT_MM,
    interfaceMm,
    crossings: now.crossings,
    folded,
    wallMm: now.wall,
    baseWallMm: base.wall,
    samples: weights.moving.length,
  };
}
