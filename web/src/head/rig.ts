import type { TriMesh } from '../core/stl';

/** Quad control cage plus one weight list per vertex group. */
export interface HeadRig {
  format: 'bjd-head-rig';
  version: 1;
  id: string;
  nameZh: string;
  defaultHeightMm: number;
  vertices: number[];
  quads: number[];
  groups: Record<string, [number, number][]>;
}

export type Side = 'L' | 'R';
export type Direction = 'up' | 'out' | 'forward';

export interface RegionControl {
  id: string;
  region: string;
  direction: Direction;
  labelZh: string;
  hintZh: string;
}

/** Slider limit in millimetres, reached where the weight is 1. */
export const RANGE_MM = 2;

export const HEAD_CONTROLS: RegionControl[] = [
  { id: 'browUp', region: 'brow_ridge', direction: 'up', labelZh: '高低', hintZh: '正值向上' },
  { id: 'browOut', region: 'brow_ridge', direction: 'out', labelZh: '内外', hintZh: '正值向外' },
  { id: 'browForward', region: 'brow_ridge', direction: 'forward', labelZh: '前后', hintZh: '正值向前' },
];

/** The editing panel's categories. A region opens once HEAD_CONTROLS has sliders for it. */
export const CATEGORIES: { nameZh: string; regions: { id: string; nameZh: string }[] }[] = [
  { nameZh: '骨相', regions: [{ id: 'brow_ridge', nameZh: '眉骨' }, { id: 'cheekbone', nameZh: '颧骨' }, { id: 'jaw_angle', nameZh: '下颌角' }] },
  { nameZh: '皮相', regions: [{ id: 'cheek_apple', nameZh: '苹果肌' }, { id: 'lower_cheek', nameZh: '下部面颊' }] },
  { nameZh: '眼', regions: [{ id: 'inner_canthus', nameZh: '内眼角' }, { id: 'outer_canthus', nameZh: '外眼角' }] },
  { nameZh: '鼻', regions: [{ id: 'nose_tip', nameZh: '鼻尖' }] },
  { nameZh: '嘴', regions: [{ id: 'mouth_corner', nameZh: '嘴角' }] },
  { nameZh: '耳', regions: [] },
  { nameZh: '写实细节', regions: [] },
  { nameZh: '参考图', regions: [] },
];

export const isOpenRegion = (id: string): boolean => HEAD_CONTROLS.some((c) => c.region === id);

/** Displacement in millimetres, by control id and by the doll's own side. */
export type HeadValues = Record<string, Record<Side, number>>;

export const zeroValues = (): HeadValues =>
  Object.fromEntries(HEAD_CONTROLS.map((c) => [c.id, { L: 0, R: 0 }]));

export class RigError extends Error {}

const MAX_VERTICES = 60_000;

/** Validate untrusted rig text before any of it reaches the geometry code. */
export function parseRig(text: string): HeadRig {
  let data: Partial<HeadRig> | null;
  try {
    data = JSON.parse(text) as Partial<HeadRig> | null;
  } catch {
    throw new RigError('不是有效的头模包');
  }
  if (typeof data !== 'object' || data === null || data.format !== 'bjd-head-rig' || data.version !== 1) {
    throw new RigError('不是头模包，或版本不支持');
  }
  const { vertices, quads, groups, id, nameZh, defaultHeightMm } = data;
  const count = Array.isArray(vertices) ? vertices.length / 3 : 0;
  if (!Array.isArray(vertices) || !Number.isInteger(count) || count < 8 || count > MAX_VERTICES
    || !vertices.every((v) => Number.isFinite(v))) throw new RigError('头模包的顶点数据不合法');
  const isIndex = (i: unknown): boolean => Number.isInteger(i) && (i as number) >= 0 && (i as number) < count;
  if (!Array.isArray(quads) || quads.length === 0 || quads.length % 4 !== 0 || !quads.every(isIndex)) {
    throw new RigError('头模包的四边面数据不合法');
  }
  if (typeof id !== 'string' || typeof nameZh !== 'string' || typeof defaultHeightMm !== 'number'
    || !(defaultHeightMm > 0)) throw new RigError('头模包缺少名称或尺寸');
  for (const { region } of HEAD_CONTROLS) {
    for (const side of ['L', 'R'] as const) {
      const list = groups?.[`${region}_${side}`];
      if (!Array.isArray(list) || list.length === 0
        || !list.every((e) => Array.isArray(e) && isIndex(e[0]) && e[1] >= 0 && e[1] <= 1)) {
        throw new RigError(`头模包缺少顶点组 ${region}_${side}`);
      }
    }
  }
  return data as HeadRig;
}

/** Quad mesh whose vertices carry extra channels that subdivide with the positions. */
interface QuadMesh {
  channels: number;
  data: Float64Array;
  quads: Uint32Array;
}

/** One Catmull-Clark step on a closed quad mesh. */
function subdivide(mesh: QuadMesh): QuadMesh {
  const { channels: c, data, quads } = mesh;
  const nv = data.length / c;
  const nf = quads.length / 4;
  const edgeIds = new Map<number, number>();
  const edgeEnds: number[] = [];
  const edgeFaces: number[] = [];
  const faceEdges = new Uint32Array(nf * 4);
  for (let i = 0; i < nf * 4; i++) {
    const a = quads[i]!;
    const b = quads[i % 4 === 3 ? i - 3 : i + 1]!;
    const key = Math.min(a, b) * nv + Math.max(a, b);
    let e = edgeIds.get(key);
    if (e === undefined) {
      e = edgeFaces.length;
      edgeIds.set(key, e);
      edgeEnds.push(a, b);
      edgeFaces.push(0);
    }
    edgeFaces[e]!++;
    faceEdges[i] = e;
  }
  if (edgeFaces.some((n) => n !== 2)) throw new RigError('控制网格不是封闭曲面');

  const ne = edgeFaces.length;
  const out = new Float64Array((nv + nf + ne) * c);
  const faceAt = nv * c;
  const edgeAt = (nv + nf) * c;
  const valence = new Uint32Array(nv);
  const faceSum = new Float64Array(nv * c);
  const midSum = new Float64Array(nv * c);
  for (let f = 0; f < nf; f++) {
    for (let j = 0; j < c; j++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += data[quads[f * 4 + k]! * c + j]!;
      const point = sum / 4;
      out[faceAt + f * c + j] = point;
      for (let k = 0; k < 4; k++) {
        out[edgeAt + faceEdges[f * 4 + k]! * c + j]! += point / 4;
        faceSum[quads[f * 4 + k]! * c + j]! += point;
      }
    }
  }
  for (let e = 0; e < ne; e++) {
    const a = edgeEnds[e * 2]!;
    const b = edgeEnds[e * 2 + 1]!;
    valence[a]!++;
    valence[b]!++;
    for (let j = 0; j < c; j++) {
      const mid = (data[a * c + j]! + data[b * c + j]!) / 2;
      out[edgeAt + e * c + j]! += mid / 2;
      midSum[a * c + j]! += mid;
      midSum[b * c + j]! += mid;
    }
  }
  for (let v = 0; v < nv; v++) {
    const n = valence[v]!;
    if (n === 0) throw new RigError('控制网格含有孤立顶点');
    for (let i = v * c; i < (v + 1) * c; i++) {
      out[i] = (faceSum[i]! / n + (2 * midSum[i]!) / n + (n - 3) * data[i]!) / n;
    }
  }
  const next = new Uint32Array(nf * 16);
  for (let f = 0; f < nf; f++) {
    for (let k = 0; k < 4; k++) {
      const following = nv + nf + faceEdges[f * 4 + k]!;
      const previous = nv + nf + faceEdges[f * 4 + ((k + 3) % 4)]!;
      next.set([quads[f * 4 + k]!, following, nv + f, previous], (f * 4 + k) * 4);
    }
  }
  return { channels: c, data: out, quads: next };
}

/** A mesh that follows the sliders. Base and weights never change after creation. */
export class HeadMesh {
  readonly count: number;
  readonly base: Float64Array;
  readonly quads: Uint32Array;
  /** Two triangles per quad. */
  readonly triangles: Uint32Array;
  /** Vertices that at least one group moves. */
  readonly moving: Uint32Array;
  private readonly weights: Record<string, Float64Array> = {};

  constructor(rig: HeadRig, levels: number) {
    const names = Object.keys(rig.groups);
    const channels = 3 + names.length;
    const nv = rig.vertices.length / 3;
    const data = new Float64Array(nv * channels);
    for (let v = 0; v < nv; v++) for (let k = 0; k < 3; k++) data[v * channels + k] = rig.vertices[v * 3 + k]!;
    names.forEach((name, g) => {
      for (const [v, w] of rig.groups[name]!) data[v * channels + 3 + g] = w;
    });
    let mesh: QuadMesh = { channels, data, quads: new Uint32Array(rig.quads) };
    for (let i = 0; i < levels; i++) mesh = subdivide(mesh);

    this.quads = mesh.quads;
    this.count = mesh.data.length / channels;
    this.base = new Float64Array(this.count * 3);
    for (const name of names) this.weights[name] = new Float64Array(this.count);
    const moving: number[] = [];
    for (let v = 0; v < this.count; v++) {
      for (let k = 0; k < 3; k++) this.base[v * 3 + k] = mesh.data[v * channels + k]!;
      let moves = false;
      names.forEach((name, g) => {
        const w = mesh.data[v * channels + 3 + g]!;
        this.weights[name]![v] = w;
        if (w > 0) moves = true;
      });
      if (moves) moving.push(v);
    }
    this.moving = new Uint32Array(moving);
    this.triangles = new Uint32Array((this.quads.length / 4) * 6);
    for (let f = 0; f < this.quads.length / 4; f++) {
      const [a, b, c, d] = [0, 1, 2, 3].map((k) => this.quads[f * 4 + k]!) as [number, number, number, number];
      this.triangles.set([a, b, c, a, c, d], f * 6);
    }
  }

  weight(group: string, vertex: number): number {
    return this.weights[group]?.[vertex] ?? 0;
  }

  /**
   * Position in millimetres: p = scale * base + sum(weight * slider * axis).
   * It holds for the cage and for any subdivision of it, because Catmull-Clark
   * averages weights and positions with the same factors.
   */
  deform(values: HeadValues, scale: number): Float64Array {
    const out = this.base.map((x) => x * scale);
    for (const control of HEAD_CONTROLS) {
      for (const side of ['L', 'R'] as const) {
        const mm = values[control.id]?.[side] ?? 0;
        const weights = this.weights[`${control.region}_${side}`];
        if (mm === 0 || !weights) continue;
        // Z up, face -Y, and the doll's left is +X.
        const axis = { out: 0, forward: 1, up: 2 }[control.direction];
        const negative = control.direction === 'forward' || (control.direction === 'out' && side === 'R');
        for (const v of this.moving) out[v * 3 + axis]! += weights[v]! * (negative ? -mm : mm);
      }
    }
    return out;
  }

  toTriMesh(values: HeadValues, scale: number): TriMesh {
    return { positions: this.deform(values, scale), indices: this.triangles };
  }
}

/** Height of the cage in its own units, used to turn it into millimetres. */
export function rigHeight(rig: HeadRig): number {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 2; i < rig.vertices.length; i += 3) {
    min = Math.min(min, rig.vertices[i]!);
    max = Math.max(max, rig.vertices[i]!);
  }
  return max - min;
}

export function writeObj(name: string, positions: ArrayLike<number>, faces: ArrayLike<number>, corners: 3 | 4): string {
  const lines = ['# unit: mm, Z up, face -Y', `o ${name}`];
  for (let i = 0; i < positions.length; i += 3) {
    lines.push(`v ${positions[i]!.toFixed(5)} ${positions[i + 1]!.toFixed(5)} ${positions[i + 2]!.toFixed(5)}`);
  }
  for (let i = 0; i < faces.length; i += corners) {
    lines.push(`f ${Array.from({ length: corners }, (_, k) => faces[i + k]! + 1).join(' ')}`);
  }
  return `${lines.join('\n')}\n`;
}
