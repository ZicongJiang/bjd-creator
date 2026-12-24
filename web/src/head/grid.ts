import type { Vec3 } from 'manifold-3d';
import type { TriMesh } from '../core/stl';

/** Values on a regular grid of points, x fastest. */
export interface Grid {
  min: Vec3;
  /** Distance between points in mm. */
  step: number;
  size: Vec3;
  values: Float32Array;
}

export const nodePoint = ({ min, step }: Grid, i: number, j: number, k: number): Vec3 =>
  [min[0] + i * step, min[1] + j * step, min[2] + k * step];

/** Value between grid points, or the nearest border value outside the grid. */
export function sample({ min, step, size: [nx, ny, nz], values }: Grid, x: number, y: number, z: number): number {
  const u = Math.min(nx - 1.001, Math.max(0, (x - min[0]) / step));
  const v = Math.min(ny - 1.001, Math.max(0, (y - min[1]) / step));
  const w = Math.min(nz - 1.001, Math.max(0, (z - min[2]) / step));
  const at = (Math.floor(w) * ny + Math.floor(v)) * nx + Math.floor(u);
  const [a, b, c] = [u % 1, v % 1, w % 1];
  const row = (i: number): number => values[i]! * (1 - a) + values[i + 1]! * a;
  const slab = (i: number): number => row(i) * (1 - b) + row(i + nx) * b;
  return slab(at) * (1 - c) + slab(at + nx * ny) * c;
}

/** Average each value with its neighbours, `passes` times along each axis. */
export function blurred({ size, values }: Grid, passes: number): Float32Array {
  let from = values.slice();
  let to = values.slice();
  const strides = [1, size[0], size[0] * size[1]];
  for (let pass = 0; pass < passes; pass++) {
    for (const stride of strides) {
      const end = values.length - stride;
      for (let i = stride; i < end; i++) to[i] = 0.25 * (from[i - stride]! + from[i + stride]!) + 0.5 * from[i]!;
      [from, to] = [to, from];
    }
  }
  return from;
}

/** Six tetrahedra fill a cube. Each walks from corner 0 to corner 7, one axis at a time. Bits are x, y, z. */
const TETS = [[1, 2, 4], [1, 4, 2], [2, 1, 4], [2, 4, 1], [4, 1, 2], [4, 2, 1]].map(([a, b]) => [0, a!, a! + b!, 7]);

/**
 * Triangles for each tetrahedron and each set of inside corners, as pairs of
 * corners whose edge the surface crosses. They face away from the inside.
 */
const CASES: [number, number][][] = TETS.flatMap((tet) => Array.from({ length: 16 }, (_, inside) => {
  const isIn = (c: number): boolean => ((inside >> c) & 1) === 1;
  const ins = [0, 1, 2, 3].filter(isIn);
  const outs = [0, 1, 2, 3].filter((c) => !isIn(c));
  if (ins.length === 0 || outs.length === 0) return [];
  const pair = (a: number, b: number): [number, number] => [tet[Math.min(a, b)]!, tet[Math.max(a, b)]!];
  const around = ins.length === 2
    ? [pair(ins[0]!, outs[0]!), pair(ins[0]!, outs[1]!), pair(ins[1]!, outs[1]!), pair(ins[1]!, outs[0]!)]
    : ins.flatMap((a) => outs.map((b) => pair(a, b)));
  const corner = (c: number): Vec3 => [c & 1, (c >> 1) & 1, c >> 2];
  const middle = around.map(([a, b]) => corner(a).map((x, k) => (x + corner(b)[k]!) / 2) as Vec3);
  const [u, v] = [1, 2].map((i) => middle[i]!.map((x, k) => x - middle[0]![k]!)) as [number[], number[]];
  const normal = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
  const outward = normal.reduce((sum, n, k) => sum + n * (corner(tet[outs[0]!]!)[k]! - middle[0]![k]!), 0);
  const ring = outward > 0 ? around : around.slice().reverse();
  return ring.length === 3 ? ring : [ring[0]!, ring[1]!, ring[2]!, ring[0]!, ring[2]!, ring[3]!];
}));

/** Closed surface around all points with a positive value. The grid's border must be negative. */
export function surface(grid: Grid): TriMesh {
  const { size: [nx, ny, nz], values, step } = grid;
  const shift = Array.from({ length: 8 }, (_, c) => (c & 1) + ((c >> 1) & 1) * nx + (c >> 2) * nx * ny);
  const ids = new Int32Array(values.length * 8);
  const positions: number[] = [];
  const indices: number[] = [];
  // Values too close to zero would make needle triangles.
  const value = (i: number): number => {
    const v = values[i]!;
    return Math.abs(v) < step * 0.02 ? (v > 0 ? step * 0.02 : -step * 0.02) : v;
  };
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const base = (k * ny + j) * nx + i;
    let mask = 0;
    for (let c = 0; c < 8; c++) if (values[base + shift[c]!]! > 0) mask |= 1 << c;
    if (mask === 0 || mask === 255) continue;
    for (let t = 0; t < 6; t++) {
      let inside = 0;
      for (let c = 0; c < 4; c++) if ((mask >> TETS[t]![c]!) & 1) inside |= 1 << c;
      for (const [a, b] of CASES[t * 16 + inside]!) {
        const from = base + shift[a]!;
        const key = from * 8 + (b - a);
        let id = ids[key]!;
        if (id === 0) {
          const [va, vb] = [value(from), value(base + shift[b]!)];
          const s = va / (va - vb);
          const d = b - a;
          positions.push(
            grid.min[0] + (i + (a & 1) + s * (d & 1)) * step,
            grid.min[1] + (j + ((a >> 1) & 1) + s * ((d >> 1) & 1)) * step,
            grid.min[2] + (k + (a >> 2) + s * (d >> 2)) * step,
          );
          id = positions.length / 3;
          ids[key] = id;
        }
        indices.push(id - 1);
      }
    }
  }
  return { positions: Float64Array.from(positions), indices: Uint32Array.from(indices) };
}
