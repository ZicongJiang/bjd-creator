/** Triangle mesh in millimetres, Z up, face toward -Y. */
export interface TriMesh {
  positions: Float32Array | Float64Array;
  indices: Uint32Array;
}

export interface Bounds {
  min: [number, number, number];
  max: [number, number, number];
}

export function boundsOf(positions: ArrayLike<number>): Bounds {
  const min: Bounds['min'] = [Infinity, Infinity, Infinity];
  const max: Bounds['max'] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const axis = i % 3;
    min[axis] = Math.min(min[axis]!, positions[i]!);
    max[axis] = Math.max(max[axis]!, positions[i]!);
  }
  return { min, max };
}

export function writeBinaryStl(mesh: TriMesh, header: string): Uint8Array<ArrayBuffer> {
  const { positions: p, indices } = mesh;
  const count = indices.length / 3;
  const bytes = new Uint8Array(84 + count * 50);
  const view = new DataView(bytes.buffer);
  // A header that starts with "solid" would be read as ASCII STL.
  bytes.set(new TextEncoder().encode(`BJD ${header} unit=mm`).slice(0, 80));
  view.setUint32(80, count, true);
  for (let t = 0; t < count; t++) {
    const [a, b, c] = [indices[t * 3]! * 3, indices[t * 3 + 1]! * 3, indices[t * 3 + 2]! * 3];
    const u = [p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!] as const;
    const v = [p[c]! - p[a]!, p[c + 1]! - p[a + 1]!, p[c + 2]! - p[a + 2]!] as const;
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]] as const;
    const len = Math.hypot(...n) || 1;
    let o = 84 + t * 50;
    for (const value of n) { view.setFloat32(o, value / len, true); o += 4; }
    for (const vert of [a, b, c]) {
      for (let k = 0; k < 3; k++) { view.setFloat32(o, p[vert + k]!, true); o += 4; }
    }
  }
  return bytes;
}

/** Read a binary STL and weld vertices that share identical float32 coordinates. */
export function readBinaryStl(bytes: Uint8Array): { positions: Float32Array; indices: Uint32Array } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = bytes.byteLength >= 84 ? view.getUint32(80, true) : 0;
  if (count === 0 || bytes.byteLength !== 84 + count * 50) throw new Error('invalid binary STL length');
  const lookup = new Map<string, number>();
  const positions: number[] = [];
  const indices = new Uint32Array(count * 3);
  for (let i = 0; i < count * 3; i++) {
    const o = 84 + Math.floor(i / 3) * 50 + 12 + (i % 3) * 12;
    // Adding 0 folds -0 into 0 so both weld together.
    const x = view.getFloat32(o, true) + 0;
    const y = view.getFloat32(o + 4, true) + 0;
    const z = view.getFloat32(o + 8, true) + 0;
    const key = `${x},${y},${z}`;
    let index = lookup.get(key);
    if (index === undefined) {
      index = positions.length / 3;
      lookup.set(key, index);
      positions.push(x, y, z);
    }
    indices[i] = index;
  }
  return { positions: new Float32Array(positions), indices };
}
