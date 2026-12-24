import { linesError, type ControlLines } from './lines';

/** One closed quad cage. */
export interface Cage {
  vertices: number[];
  quads: number[];
  /** Quads that touch the other part. Their border stays a sharp edge when the cage is subdivided. */
  mate?: number[];
  /** Quads of the skin that is seen from outside. */
  outer?: number[];
}

type Vec = [number, number, number];

/** Control cage of the face shell plus the default control lines of each editable region. */
export interface HeadRig extends Cage {
  format: 'bjd-head-rig';
  version: 2;
  id: string;
  nameZh: string;
  defaultHeightMm: number;
  /** The back of the skull. `open` is the direction that takes it off. */
  cap?: Cage & { open: Vec };
  /** The flat plane where face and cap meet, and the magnet centers in it. */
  interface?: { normal: Vec; offset: number; magnets: Vec[] };
  /** Vertices that never move: the inner wall and the rims of its openings. */
  locked: number[];
  /** Distance from the locked vertices, in cage units, over which weights fade in. */
  guard: number;
  /** Lines of the doll's left side. The right side mirrors them. */
  regions: Record<string, ControlLines>;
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
export const WHOLE = '整体';
export const CATEGORIES: { nameZh: string; regions: { id: string; nameZh: string }[] }[] = [
  { nameZh: WHOLE, regions: [] },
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

/** Subdivision steps of everything that is exported. */
export const EXPORT_LEVEL = 2;

/** Displacement in millimetres, by control id and by the doll's own side. */
export type HeadValues = Record<string, Record<Side, number>>;

export const zeroValues = (): HeadValues =>
  Object.fromEntries(HEAD_CONTROLS.map((c) => [c.id, { L: 0, R: 0 }]));

export class RigError extends Error {}

const MAX_VERTICES = 60_000;

const isVec = (v: unknown): v is Vec => Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(x));
const isUnit = (v: unknown): boolean => isVec(v) && Math.abs(Math.hypot(...v) - 1) < 1e-3;

/** Validate one cage and return its vertex count. */
function checkCage({ vertices, quads, mate = [], outer = [] }: Partial<Cage>): number {
  const count = Array.isArray(vertices) ? vertices.length / 3 : 0;
  if (!Array.isArray(vertices) || !Number.isInteger(count) || count < 8 || count > MAX_VERTICES
    || !vertices.every((v) => Number.isFinite(v))) throw new RigError('头模包的顶点数据不合法');
  const below = (limit: number) => (i: unknown): boolean => Number.isInteger(i) && (i as number) >= 0 && (i as number) < limit;
  if (!Array.isArray(quads) || quads.length === 0 || quads.length % 4 !== 0 || !quads.every(below(count))) {
    throw new RigError('头模包的四边面数据不合法');
  }
  if (!Array.isArray(mate) || !mate.every(below(quads.length / 4))) throw new RigError('头模包的接缝数据不合法');
  if (!Array.isArray(outer) || !outer.every(below(quads.length / 4))) throw new RigError('头模包的外表面数据不合法');
  return count;
}

/** Validate untrusted rig text before any of it reaches the geometry code. */
export function parseRig(text: string): HeadRig {
  let data: Partial<HeadRig> | null;
  try {
    data = JSON.parse(text) as Partial<HeadRig> | null;
  } catch {
    throw new RigError('不是有效的头模包');
  }
  if (typeof data !== 'object' || data === null || data.format !== 'bjd-head-rig' || data.version !== 2) {
    throw new RigError('不是头模包，或版本不支持');
  }
  const { quads, locked, guard, regions, cap, interface: joint, id, nameZh, defaultHeightMm } = data;
  const count = checkCage(data);
  const isIndex = (i: unknown): boolean => Number.isInteger(i) && (i as number) >= 0 && (i as number) < count;
  if (cap !== undefined) {
    checkCage(cap);
    if (!isUnit(cap.open)) {
      throw new RigError('头模包的后盖方向不合法');
    }
  }
  if (joint !== undefined) {
    if (!cap || !isUnit(joint.normal) || !Number.isFinite(joint.offset) || !Array.isArray(joint.magnets) || joint.magnets.length > 16
      || !joint.magnets.every((c) => isVec(c) && Math.abs(c.reduce((sum, x, k) => sum + x * joint.normal[k]!, 0) - joint.offset) < 1e-4)) {
      throw new RigError('头模包的接口平面不合法');
    }
  }
  if (typeof id !== 'string' || typeof nameZh !== 'string' || typeof defaultHeightMm !== 'number'
    || !(defaultHeightMm > 0)) throw new RigError('头模包缺少名称或尺寸');
  if (!Array.isArray(locked) || !locked.every(isIndex) || typeof guard !== 'number' || !(guard > 0)) {
    throw new RigError('头模包的锁定区域不合法');
  }
  for (const { region } of HEAD_CONTROLS) {
    const problem = linesError(regions?.[region], quads!.length / 4);
    if (problem) throw new RigError(`头模包的控制线 ${region} 不合法：${problem}`);
  }
  return data as HeadRig;
}

/** Which vertices one Catmull-Clark step averages. New vertices follow the old: faces, then edges. */
interface Step {
  quads: Uint32Array;
  nv: number;
  nf: number;
  edgeEnds: Uint32Array;
  /** Edge id of each quad side. */
  faceEdges: Uint32Array;
  valence: Uint32Array;
  /** 1 on edges that stay sharp. */
  sharp: Uint8Array;
  /** The two neighbours along the sharp edge, for vertices on it. */
  along: Map<number, [number, number]>;
}

const edgeKey = (a: number, b: number, nv: number): number => Math.min(a, b) * nv + Math.max(a, b);

/** `mate` marks quads of the mating surface. */
function planStep(quads: Uint32Array, nv: number, mate: Uint8Array): Step {
  const edgeIds = new Map<number, number>();
  const edgeEnds: number[] = [];
  const edgeFaces: number[] = [];
  const edgeMates: number[] = [];
  const faceEdges = new Uint32Array(quads.length);
  const valence = new Uint32Array(nv);
  for (let i = 0; i < quads.length; i++) {
    const a = quads[i]!;
    const b = quads[i % 4 === 3 ? i - 3 : i + 1]!;
    const key = edgeKey(a, b, nv);
    let e = edgeIds.get(key);
    if (e === undefined) {
      e = edgeFaces.length;
      edgeIds.set(key, e);
      edgeEnds.push(a, b);
      edgeFaces.push(0);
      edgeMates.push(0);
      valence[a]!++;
      valence[b]!++;
    }
    edgeFaces[e]!++;
    edgeMates[e]! += mate[i >> 2]!;
    faceEdges[i] = e;
  }
  if (edgeFaces.some((n) => n !== 2)) throw new RigError('控制网格不是封闭曲面');
  if (valence.includes(0)) throw new RigError('控制网格含有孤立顶点');
  const sharp = Uint8Array.from(edgeMates, (n) => (n === 1 ? 1 : 0));
  const ends = new Map<number, number[]>();
  sharp.forEach((on, e) => {
    if (!on) return;
    for (const [a, b] of [[edgeEnds[e * 2]!, edgeEnds[e * 2 + 1]!], [edgeEnds[e * 2 + 1]!, edgeEnds[e * 2]!]] as const) {
      const list = ends.get(a);
      if (list) list.push(b); else ends.set(a, [b]);
    }
  });
  for (const list of ends.values()) if (list.length !== 2) throw new RigError('头模包的接缝不是简单的环');
  return {
    quads, nv, nf: quads.length / 4, edgeEnds: new Uint32Array(edgeEnds), faceEdges, valence, sharp,
    along: ends as unknown as Map<number, [number, number]>,
  };
}

/**
 * Refine `c` interleaved values per vertex. Along a sharp edge only the edge itself
 * counts, so two parts with the same mating surface still match after refining.
 */
function refine(step: Step, data: Float64Array, c: number): Float64Array {
  const { quads, nv, nf, edgeEnds, faceEdges, valence, sharp, along } = step;
  const ne = edgeEnds.length / 2;
  const out = new Float64Array((nv + nf + ne) * c);
  const faceAt = nv * c;
  const edgeAt = (nv + nf) * c;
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
    for (let j = 0; j < c; j++) {
      const mid = (data[a * c + j]! + data[b * c + j]!) / 2;
      if (sharp[e]) out[edgeAt + e * c + j] = mid;
      else out[edgeAt + e * c + j]! += mid / 2;
      midSum[a * c + j]! += mid;
      midSum[b * c + j]! += mid;
    }
  }
  for (let v = 0; v < nv; v++) {
    const n = valence[v]!;
    for (let i = v * c; i < (v + 1) * c; i++) {
      out[i] = (faceSum[i]! / n + (2 * midSum[i]!) / n + (n - 3) * data[i]!) / n;
    }
  }
  for (const [v, [a, b]] of along) {
    for (let j = 0; j < c; j++) out[v * c + j] = 0.75 * data[v * c + j]! + 0.125 * (data[a * c + j]! + data[b * c + j]!);
  }
  return out;
}

/** Quad f becomes quads 4f..4f+3. Child k starts at the parent's corner k. */
function childQuads({ quads, nv, nf, faceEdges }: Step): Uint32Array {
  const next = new Uint32Array(nf * 16);
  for (let f = 0; f < nf; f++) {
    for (let k = 0; k < 4; k++) {
      const following = nv + nf + faceEdges[f * 4 + k]!;
      const previous = nv + nf + faceEdges[f * 4 + ((k + 3) % 4)]!;
      next.set([quads[f * 4 + k]!, following, nv + f, previous], (f * 4 + k) * 4);
    }
  }
  return next;
}

/** A point on the surface: cage quad, then position along its first and last side (0 to 1). */
export type Anchor = [quad: number, u: number, v: number];

/** The same point on a mesh with four times the quads. */
function childAnchor([quad, u, v]: Anchor): Anchor {
  const k = v < 0.5 ? (u < 0.5 ? 0 : 1) : u < 0.5 ? 3 : 2;
  const [a, b] = [[u, v], [v, 1 - u], [1 - u, 1 - v], [1 - v, u]][k] as [number, number];
  return [quad * 4 + k, 2 * a, 2 * b];
}

function parentAnchor([quad, u, v]: Anchor): Anchor {
  const [a, b] = [u / 2, v / 2];
  const [pu, pv] = [[a, b], [1 - b, a], [1 - a, 1 - b], [b, 1 - a]][quad % 4] as [number, number];
  return [quad >> 2, pu, pv];
}

/** Surface point from a triangle number and the weights of its second and third corner. */
export function inTriangle(triangle: number, second: number, third: number): Anchor {
  const clamp = (n: number): number => Math.min(1, Math.max(0, n));
  // Corners are (0,0) (1,0) (1,1), or (0,0) (1,1) (0,1) for the second triangle of a quad.
  const [u, v] = triangle % 2 === 0 ? [second + third, third] : [second, second + third];
  return [triangle >> 1, clamp(u), clamp(v)];
}

export const cornerWeights = (u: number, v: number): [number, number, number, number] =>
  [(1 - u) * (1 - v), u * (1 - v), u * v, (1 - u) * v];

/** The cage after some subdivision steps. Vertices keep their number at every finer level. */
export interface HeadMesh {
  level: number;
  count: number;
  /** Rest positions in cage units. */
  base: Float64Array;
  quads: Uint32Array;
  /** Two triangles per quad. */
  triangles: Uint32Array;
  /** 1 on quads of the mating surface. */
  mate: Uint8Array;
}

/** How far each vertex follows a slider, by group such as brow_ridge_L. */
export interface Weights {
  groups: Record<string, Float64Array>;
  /** Vertices that at least one group moves. */
  moving: Uint32Array;
}

/** The fixed shape of one part. Nothing here changes after creation, so edits cannot add up. */
export class CageModel {
  private readonly meshes: HeadMesh[] = [];
  private readonly steps: Step[] = [];

  constructor({ vertices, quads, mate = [] }: Cage) {
    const flags = new Uint8Array(quads.length / 4);
    for (const quad of mate) flags[quad] = 1;
    this.meshes.push(toMesh(0, new Float64Array(vertices), new Uint32Array(quads), flags));
  }

  mesh(level: number): HeadMesh {
    while (this.meshes.length <= level) {
      const last = this.meshes.at(-1)!;
      const step = this.step(last.level);
      this.meshes.push(toMesh(last.level + 1, refine(step, last.base, 3), childQuads(step), Uint8Array.from({ length: last.mate.length * 4 }, (_, i) => last.mate[i >> 2]!)));
    }
    return this.meshes[level]!;
  }

  private step(level: number): Step {
    const mesh = this.meshes[level]!;
    return (this.steps[level] ??= planStep(mesh.quads, mesh.count, mesh.mate));
  }

  /** Carry one value per vertex to another level. */
  carry(values: Float64Array, from: number, to: number): Float64Array {
    let out = values;
    for (let level = from; level < to; level++) {
      this.mesh(level + 1);
      out = refine(this.step(level), out, 1);
    }
    return to < from ? out.subarray(0, this.mesh(to).count) : out;
  }

  /** Vertex numbers of the mirror image, at the given level. */
  mirror(level: number): Uint32Array {
    let vertices = this.mirrorCage();
    for (let l = 0; l < level; l++) {
      this.mesh(l + 1);
      const { quads, nv, nf, edgeEnds } = this.step(l);
      const faces = mirrorFaces(quads, vertices);
      const edges = new Map<number, number>();
      for (let e = 0; e < edgeEnds.length / 2; e++) edges.set(edgeKey(edgeEnds[e * 2]!, edgeEnds[e * 2 + 1]!, nv), e);
      const next = new Uint32Array(this.mesh(l + 1).count);
      next.set(vertices);
      faces.forEach((f, i) => { next[nv + i] = nv + f; });
      for (let e = 0; e < edgeEnds.length / 2; e++) {
        next[nv + nf + e] = nv + nf + edges.get(edgeKey(vertices[edgeEnds[e * 2]!]!, vertices[edgeEnds[e * 2 + 1]!]!, nv))!;
      }
      vertices = next;
    }
    return vertices;
  }

  private mirrorCage(): Uint32Array {
    const { base, count } = this.mesh(0);
    const cell = 1e-4;
    const at = (v: number, sign: number, dx = 0, dy = 0, dz = 0): string =>
      `${Math.round((sign * base[v * 3]!) / cell) + dx + 0},${Math.round(base[v * 3 + 1]! / cell) + dy + 0},${Math.round(base[v * 3 + 2]! / cell) + dz + 0}`;
    const cells = new Map<string, number>();
    for (let v = 0; v < count; v++) cells.set(at(v, 1), v);
    const near = [0, -1, 1];
    return Uint32Array.from({ length: count }, (_, v) => {
      for (const dx of near) for (const dy of near) for (const dz of near) {
        const hit = cells.get(at(v, -1, dx, dy, dz));
        if (hit !== undefined) return hit;
      }
      throw new RigError('头模左右不对称');
    });
  }

  mirrorAnchor([quad, u, v]: Anchor): Anchor {
    const { quads } = this.mesh(0);
    this.mirrored ??= { vertices: this.mirrorCage(), faces: null };
    this.mirrored.faces ??= mirrorFaces(quads, this.mirrored.vertices);
    const face = this.mirrored.faces[quad]!;
    const corners = Array.from(quads.subarray(face * 4, face * 4 + 4));
    const w = [0, 0, 0, 0];
    cornerWeights(u, v).forEach((x, k) => { w[corners.indexOf(this.mirrored!.vertices[quads[quad * 4 + k]!]!)] = x; });
    return [face, w[1]! + w[2]!, w[2]! + w[3]!];
  }

  private mirrored: { vertices: Uint32Array; faces: Uint32Array | null } | null = null;
}

/** The face shell, which the sliders edit, and the cap that closes it. */
export class HeadModel extends CageModel {
  readonly cap: CageModel | null;

  constructor(readonly rig: HeadRig) {
    super(rig);
    this.cap = rig.cap ? new CageModel(rig.cap) : null;
  }
}

function toMesh(level: number, base: Float64Array, quads: Uint32Array, mate: Uint8Array): HeadMesh {
  const triangles = new Uint32Array((quads.length / 4) * 6);
  for (let f = 0; f < quads.length / 4; f++) {
    const [a, b, c, d] = [0, 1, 2, 3].map((k) => quads[f * 4 + k]!) as [number, number, number, number];
    triangles.set([a, b, c, a, c, d], f * 6);
  }
  return { level, count: base.length / 3, base, quads, triangles, mate };
}

function mirrorFaces(quads: Uint32Array, vertices: Uint32Array): Uint32Array {
  const key = (corners: number[]): string => corners.sort((a, b) => a - b).join();
  const ids = new Map<string, number>();
  for (let f = 0; f < quads.length / 4; f++) ids.set(key(Array.from(quads.subarray(f * 4, f * 4 + 4))), f);
  return Uint32Array.from({ length: quads.length / 4 }, (_, f) => {
    const hit = ids.get(key(Array.from(quads.subarray(f * 4, f * 4 + 4), (v) => vertices[v]!)));
    if (hit === undefined) throw new RigError('头模左右不对称');
    return hit;
  });
}

export function toLevel(anchor: Anchor, level: number): Anchor {
  let out = anchor;
  for (let i = 0; i < level; i++) out = childAnchor(out);
  return out;
}

export function toCage(anchor: Anchor, level: number): Anchor {
  let out = anchor;
  for (let i = 0; i < level; i++) out = parentAnchor(out);
  return out;
}

/** Where a surface point lies for the given vertex positions of a mesh. */
export function pointAt(mesh: HeadMesh, positions: Float64Array, anchor: Anchor): [number, number, number] {
  const [quad, u, v] = toLevel(anchor, mesh.level);
  const out: [number, number, number] = [0, 0, 0];
  cornerWeights(u, v).forEach((w, k) => {
    const at = mesh.quads[quad * 4 + k]! * 3;
    for (let j = 0; j < 3; j++) out[j]! += w * positions[at + j]!;
  });
  return out;
}

/** Millimetres per cage unit: across, front to back, and up. */
export type Scale = [x: number, y: number, z: number];

/** Stretch of the whole assembled head. 1 is the original proportion. */
export interface Stretch {
  width: number;
  depth: number;
  length: number;
}

export const NO_STRETCH: Stretch = { width: 1, depth: 1, length: 1 };
export const MIN_STRETCH = 0.8;
export const MAX_STRETCH = 1.2;

/** `heightMm` is the height of the unstretched face shell. */
export function headScale(rig: HeadRig, heightMm: number, { width, depth, length }: Stretch): Scale {
  const mm = heightMm / rigHeight(rig);
  return [mm * width, mm * depth, mm * length];
}

export const scaled = (mesh: HeadMesh, scale: Scale): Float64Array => mesh.base.map((x, i) => x * scale[i % 3]!);

/**
 * Position in millimetres: p = scale * base + sum(weight * slider * axis).
 * It always starts from the rest shape. Sliders keep their millimetres when the head is stretched.
 */
export function deform(mesh: HeadMesh, values: HeadValues, scale: Scale, weights: Weights): Float64Array {
  const out = scaled(mesh, scale);
  for (const control of HEAD_CONTROLS) {
    for (const side of ['L', 'R'] as const) {
      const mm = values[control.id]?.[side] ?? 0;
      const group = weights.groups[`${control.region}_${side}`];
      if (mm === 0 || !group) continue;
      // Z up, face -Y, and the doll's left is +X.
      const axis = { out: 0, forward: 1, up: 2 }[control.direction];
      const negative = control.direction === 'forward' || (control.direction === 'out' && side === 'R');
      for (const v of weights.moving) out[v * 3 + axis]! += group[v]! * (negative ? -mm : mm);
    }
  }
  return out;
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

export interface ObjPart {
  name: string;
  positions: ArrayLike<number>;
  faces: ArrayLike<number>;
}

export function writeObj(parts: ObjPart[], corners: 3 | 4): string {
  const lines = ['# unit: mm, Z up, face -Y'];
  let first = 1;
  for (const { name, positions, faces } of parts) {
    lines.push(`o ${name}`);
    for (let i = 0; i < positions.length; i += 3) {
      lines.push(`v ${positions[i]!.toFixed(5)} ${positions[i + 1]!.toFixed(5)} ${positions[i + 2]!.toFixed(5)}`);
    }
    for (let i = 0; i < faces.length; i += corners) {
      lines.push(`f ${Array.from({ length: corners }, (_, k) => faces[i + k]! + first).join(' ')}`);
    }
    first += positions.length / 3;
  }
  return `${lines.join('\n')}\n`;
}
