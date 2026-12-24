import type { Vec3 } from 'manifold-3d';
import type { TriMesh } from '../core/stl';

/** Squared distance from a point to a triangle (Ericson, Real-Time Collision Detection, 5.1.5). */
export function triangleDistance2(
  px: number, py: number, pz: number, ax: number, ay: number, az: number,
  bx: number, by: number, bz: number, cx: number, cy: number, cz: number,
): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  let v = 0;
  let w = 0;
  const d3 = d1 - (abx * abx + aby * aby + abz * abz);
  const d4 = d2 - (abx * acx + aby * acy + abz * acz);
  const d5 = d1 - (abx * acx + aby * acy + abz * acz);
  const d6 = d2 - (acx * acx + acy * acy + acz * acz);
  const vc = d1 * d4 - d3 * d2;
  const vb = d5 * d2 - d1 * d6;
  const va = d3 * d6 - d5 * d4;
  if (d1 <= 0 && d2 <= 0) { /* corner a */ }
  else if (d3 >= 0 && d4 <= d3) v = 1;
  else if (vc <= 0 && d1 >= 0 && d3 <= 0) v = d1 / (d1 - d3);
  else if (d6 >= 0 && d5 <= d6) w = 1;
  else if (vb <= 0 && d2 >= 0 && d6 <= 0) w = d2 / (d2 - d6);
  else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    w = (d4 - d3) / (d4 - d3 + d5 - d6);
    v = 1 - w;
  } else {
    v = vb / (va + vb + vc);
    w = vc / (va + vb + vc);
  }
  const x = apx - v * abx - w * acx;
  const y = apy - v * aby - w * acy;
  const z = apz - v * abz - w * acz;
  return x * x + y * y + z * z;
}

/** Reorder so that everything before `middle` has keys no larger than everything after it. */
function splitAt(items: Uint32Array, middle: number, key: (item: number) => number): void {
  let from = 0;
  let to = items.length - 1;
  while (from < to) {
    const pivot = key(items[(from + to) >> 1]!);
    let i = from;
    let j = to;
    while (i <= j) {
      while (key(items[i]!) < pivot) i++;
      while (key(items[j]!) > pivot) j--;
      if (i <= j) {
        const swap = items[i]!;
        items[i++] = items[j]!;
        items[j--] = swap;
      }
    }
    if (middle <= j) to = j;
    else if (middle >= i) from = i;
    else return;
  }
}

const LEAF = 8;

/** Finds the distance to the nearest triangle. `stretch` multiplies each axis first. */
export class DistanceTree {
  private readonly corners: Float64Array;
  private readonly boxes: Float64Array;
  /** First triangle and triangle count per node. Node i has the children 2i+1 and 2i+2. */
  private readonly ranges: Uint32Array;

  constructor({ positions: p, indices }: TriMesh, stretch: Vec3 = [1, 1, 1]) {
    const count = indices.length / 3;
    const centers = new Float64Array(count * 3);
    for (let i = 0; i < indices.length; i++) {
      for (let k = 0; k < 3; k++) centers[Math.floor(i / 3) * 3 + k]! += p[indices[i]! * 3 + k]! * stretch[k]! / 3;
    }
    const depth = Math.max(0, Math.ceil(Math.log2(count / LEAF)));
    const nodes = 2 ** (depth + 1) - 1;
    this.boxes = new Float64Array(nodes * 6);
    this.ranges = new Uint32Array(nodes * 2);
    this.corners = new Float64Array(count * 9);
    const order = Uint32Array.from({ length: count }, (_, i) => i);
    this.ranges.set([0, count]);
    for (let node = 0; node < 2 ** depth - 1; node++) {
      const from = this.ranges[node * 2]!;
      const size = this.ranges[node * 2 + 1]!;
      const part = order.subarray(from, from + size);
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (const t of part) for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k]!, centers[t * 3 + k]!);
        max[k] = Math.max(max[k]!, centers[t * 3 + k]!);
      }
      const axis = [0, 1, 2].reduce((a, b) => (max[b]! - min[b]! > max[a]! - min[a]! ? b : a));
      const half = size >> 1;
      splitAt(part, half, (t) => centers[t * 3 + axis]!);
      this.ranges.set([from, half, from + half, size - half], (node * 2 + 1) * 2);
    }
    order.forEach((t, at) => {
      for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) {
        this.corners[at * 9 + c * 3 + k] = p[indices[t * 3 + c]! * 3 + k]! * stretch[k]!;
      }
    });
    for (let node = nodes - 1; node >= 0; node--) {
      const box = this.boxes.subarray(node * 6, node * 6 + 6);
      box.fill(Infinity, 0, 3).fill(-Infinity, 3, 6);
      const leaf = node >= 2 ** depth - 1;
      const [data, from, to] = leaf
        ? [this.corners, this.ranges[node * 2]! * 3, (this.ranges[node * 2]! + this.ranges[node * 2 + 1]!) * 3]
        : [this.boxes, (2 * node + 1) * 2, (2 * node + 3) * 2];
      for (let i = from; i < to; i++) for (let k = 0; k < 3; k++) {
        box[k] = Math.min(box[k]!, data[i * 3 + k]!);
        box[k + 3] = Math.max(box[k + 3]!, data[i * 3 + k]!);
      }
    }
    this.firstLeaf = 2 ** depth - 1;
  }

  private readonly firstLeaf: number;
  private readonly stack = new Uint32Array(64);

  private boxDistance2(node: number, x: number, y: number, z: number): number {
    const b = this.boxes;
    const i = node * 6;
    const dx = Math.max(b[i]! - x, 0, x - b[i + 3]!);
    const dy = Math.max(b[i + 1]! - y, 0, y - b[i + 4]!);
    const dz = Math.max(b[i + 2]! - z, 0, z - b[i + 5]!);
    return dx * dx + dy * dy + dz * dz;
  }

  /** Distance from an already stretched point, or `limit` if nothing is nearer. */
  distance(x: number, y: number, z: number, limit = Infinity): number {
    const { corners: c, stack } = this;
    let best = limit * limit;
    let top = 0;
    stack[top++] = 0;
    while (top > 0) {
      const node = stack[--top]!;
      if (this.boxDistance2(node, x, y, z) >= best) continue;
      if (node >= this.firstLeaf) {
        const from = this.ranges[node * 2]! * 9;
        const to = from + this.ranges[node * 2 + 1]! * 9;
        for (let i = from; i < to; i += 9) {
          best = Math.min(best, triangleDistance2(x, y, z, c[i]!, c[i + 1]!, c[i + 2]!, c[i + 3]!, c[i + 4]!, c[i + 5]!, c[i + 6]!, c[i + 7]!, c[i + 8]!));
        }
      } else {
        const near = this.boxDistance2(2 * node + 1, x, y, z) <= this.boxDistance2(2 * node + 2, x, y, z) ? 1 : 2;
        stack[top++] = 2 * node + 3 - near;
        stack[top++] = 2 * node + near;
      }
    }
    return Math.sqrt(best);
  }
}
