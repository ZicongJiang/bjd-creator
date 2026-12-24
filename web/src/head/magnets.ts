import type { Manifold, ManifoldToplevel, Vec3 } from 'manifold-3d';
import type { TriMesh } from '../core/stl';
import type { HeadRig, Scale } from './rig';

/** Magnet settings in real millimetres. They never scale with the head. */
export interface Magnets {
  enabled: boolean;
  radius: number;
  thickness: number;
  /** Added to the radius. */
  gap: number;
  /** Extra depth behind the magnet. */
  floor: number;
}

/** What a project stores. Without a radius or thickness of its own, the magnet follows the face height. */
export type MagnetSettings = Omit<Magnets, 'radius' | 'thickness'> & Partial<Pick<Magnets, 'radius' | 'thickness'>>;

export const DEFAULT_MAGNETS: MagnetSettings = { enabled: false, gap: 0.1, floor: 0.2 };
/** Allowed input, by field. */
export const MAGNET_LIMITS = { radius: [0.5, 10], thickness: [0.5, 10], gap: [0, 1], floor: [0, 3] } as const;
/** Walls around a hole thinner than this get a warning. A provisional value, not a tested tolerance. */
export const MIN_WALL_MM = 1;
/** The interface counts as flat within this distance. */
export const FLAT_MM = 0.01;
const SEGMENTS = 128;

/**
 * Fill in the sizes the user has not set: radius 2.5 mm and thickness 2 mm on an
 * 80 mm face, in proportion for other heights. The head's stretch plays no part.
 */
export function magnetSizes(settings: MagnetSettings, heightMm: number): Magnets {
  const fit = (ratio: number, [min, max]: readonly [number, number]): number =>
    Math.min(max, Math.max(min, Math.round(heightMm * ratio * 10) / 10));
  return {
    ...settings,
    radius: settings.radius ?? fit(2.5 / 80, MAGNET_LIMITS.radius),
    thickness: settings.thickness ?? fit(2 / 80, MAGNET_LIMITS.thickness),
  };
}

export interface Hole {
  part: 'face' | 'cap';
  /** Number of the anchor in the package. */
  magnet: number;
  /** Thinnest material around the hole. 0 if the hole breaks through. */
  wallMm: number;
}

export interface PartMesh extends TriMesh {
  positions: Float32Array;
  /** For drawing: vertices are split at sharp edges and carry normals. */
  view: { positions: Float32Array; normals: Float32Array; indices: Uint32Array };
}

export interface MagnetResult {
  face: PartMesh;
  cap: PartMesh;
  holes: Hole[];
}

/** Center and axis of a hole. The axis points into the cap. */
export interface Frame {
  center: Vec3;
  axis: Vec3;
}

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => a.map((x) => x / Math.hypot(...a)) as Vec3;

/**
 * Where the holes go on the stretched head. Points follow the stretch S, but a
 * plane's normal follows its inverse, so the axis stays at right angles to the
 * interface. Local sliders never move the interface.
 */
export function magnetFrames({ interface: plane }: HeadRig, scale: Scale): Frame[] {
  if (!plane) return [];
  const axis = unit(plane.normal.map((n, k) => n / scale[k]!) as Vec3);
  return plane.magnets.map((c) => ({ center: c.map((x, k) => x * scale[k]!) as Vec3, axis }));
}

/** Farthest distance of the flat interface points from the stretched plane. */
export function interfaceError(rig: HeadRig, scale: Scale, base: Float64Array, positions: Float64Array): number {
  const { interface: plane } = rig;
  const [frame] = magnetFrames(rig, scale);
  if (!plane || !frame) return 0;
  let worst = 0;
  for (let i = 0; i < base.length; i += 3) {
    const rest: Vec3 = [base[i]!, base[i + 1]!, base[i + 2]!];
    if (Math.abs(dot(rest, plane.normal) - plane.offset) > 1e-5) continue;
    worst = Math.max(worst, Math.abs(dot(sub([positions[i]!, positions[i + 1]!, positions[i + 2]!], frame.center), frame.axis)));
  }
  return worst;
}

/** A true cylinder standing on the interface, from `from` to `to` along the axis. */
function cylinder(m: ManifoldToplevel, { center, axis }: Frame, radius: number, from: number, to: number): Manifold {
  const x = unit(cross([0, 0, 1], axis).some((c) => Math.abs(c) > 1e-6) ? cross([0, 0, 1], axis) : [1, 0, 0]);
  const y = cross(axis, x);
  const base = center.map((c, k) => c + axis[k]! * from) as Vec3;
  return m.Manifold.cylinder(to - from, radius, radius, SEGMENTS).transform([...x, 0, ...y, 0, ...axis, 0, ...base, 1]);
}

/** Squared distance from a point to a triangle (Ericson, Real-Time Collision Detection, 5.1.5). */
function distance2(p: Vec3, a: Vec3, b: Vec3, c: Vec3): number {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const at = (v: number, w: number): number => {
    const d = [0, 1, 2].map((k) => ap[k]! - v * ab[k]! - w * ac[k]!) as Vec3;
    return dot(d, d);
  };
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return at(0, 0);
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return at(1, 0);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(d1 / (d1 - d3), 0);
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return at(0, 1);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(0, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + d5 - d6);
    return at(1 - w, w);
  }
  const sum = va + vb + vc;
  return at(vb / sum, vc / sum);
}

/** Distance from the hole's wall and floor to the nearest other surface of the uncut part. */
function wallAround({ positions: p, indices }: TriMesh, frame: Frame, inward: Vec3, radius: number, depth: number): number {
  const { center } = frame;
  const x = unit(Math.abs(inward[0]) > 0.9 ? cross(inward, [0, 1, 0]) : cross(inward, [1, 0, 0]));
  const y = cross(inward, x);
  const samples: Vec3[] = [];
  const add = (r: number, along: number): void => {
    for (let i = 0; i < 48; i++) {
      const [c, s] = [r * Math.cos((i * Math.PI) / 24), r * Math.sin((i * Math.PI) / 24)];
      samples.push([0, 1, 2].map((k) => center[k]! + c * x[k]! + s * y[k]! + along * inward[k]!) as Vec3);
    }
  };
  for (let i = 0; i <= 6; i++) add(radius, (depth * i) / 6);
  for (let i = 0; i < 4; i++) add((radius * i) / 4, depth);
  // Farther surfaces cannot matter: anything thicker than this is safe.
  const far = Math.hypot(radius, depth) + 6;
  let best = 36;
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => {
      const i = indices[t + k]! * 3;
      return [p[i]!, p[i + 1]!, p[i + 2]!];
    }) as [Vec3, Vec3, Vec3];
    if ([a, b, c].every((q) => [0, 1, 2].some((k) => Math.abs(q[k]! - center[k]!) > far))) continue;
    // The hole opens through the interface itself.
    if ([a, b, c].every((q) => Math.abs(dot(sub(q, center), frame.axis)) < FLAT_MM)) continue;
    for (const s of samples) best = Math.min(best, distance2(s, a, b, c));
  }
  return Math.sqrt(best);
}

/** Cut the holes into fresh copies of both uncut parts. Nothing is kept between calls. */
export function cutMagnets(m: ManifoldToplevel, rig: HeadRig, scale: Scale, face: TriMesh, cap: TriMesh, magnets: Magnets): MagnetResult {
  const frames = magnetFrames(rig, scale);
  const radius = magnets.radius + magnets.gap;
  const depth = magnets.thickness + magnets.floor;
  const holes: Hole[] = [];
  const cut = (part: Hole['part'], mesh: TriMesh, side: 1 | -1): PartMesh => {
    let solid = new m.Manifold(new m.Mesh({ numProp: 3, vertProperties: new Float32Array(mesh.positions), triVerts: mesh.indices }));
    if (solid.status() !== 'NoError') throw new Error(`模型不是封闭实体：${solid.status()}`);
    const whole = solid;
    frames.forEach((frame, magnet) => {
      const span = (from: number, to: number): Manifold =>
        side === 1 ? cylinder(m, frame, radius, from, to) : cylinder(m, frame, radius, -to, -from);
      const core = span(FLAT_MM, depth);
      const missing = core.volume() - core.intersect(whole).volume();
      const inward = frame.axis.map((x) => x * side) as Vec3;
      let wallMm = missing > 0.01 ? 0 : wallAround(mesh, frame, inward, radius, depth);
      frames.forEach((other) => {
        if (other !== frame) wallMm = Math.max(0, Math.min(wallMm, Math.hypot(...sub(other.center, frame.center)) - 2 * radius));
      });
      holes.push({ part, magnet, wallMm });
      // Start just outside the part, so that no thin skin is left over the opening.
      solid = solid.subtract(span(-0.05, depth));
    });
    if (solid.status() !== 'NoError') throw new Error(`磁铁孔切割失败：${solid.status()}`);
    const out = solid.getMesh();
    const drawn = solid.calculateNormals(35).getMesh();
    const count = drawn.vertProperties.length / drawn.numProp;
    const positions = new Float32Array(count * 3);
    const normals = new Float32Array(count * 3);
    for (let v = 0; v < count; v++) {
      for (let k = 0; k < 3; k++) {
        positions[v * 3 + k] = drawn.vertProperties[v * drawn.numProp + k]!;
        normals[v * 3 + k] = drawn.vertProperties[v * drawn.numProp + 3 + k]!;
      }
    }
    return {
      positions: Float32Array.from(out.vertProperties), indices: Uint32Array.from(out.triVerts),
      view: { positions, normals, indices: Uint32Array.from(drawn.triVerts) },
    };
  };
  return { face: cut('face', face, -1), cap: cut('cap', cap, 1), holes };
}
