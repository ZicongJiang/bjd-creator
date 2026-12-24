import type { Manifold, ManifoldToplevel, Vec3 } from 'manifold-3d';
import type { TriMesh } from '../core/stl';
import { DistanceTree } from './distance';
import { nodePoint, sample, surface, blurred, type Grid } from './grid';
import { scaled, type HeadModel, type Scale } from './rig';
import { FILLET_MM, LATCH_CLEARANCE_MM, THIN_MM, WALL_MM, type Structure, type StructureKey } from './structure';

export interface PartMesh extends TriMesh {
  positions: Float32Array;
  /** For drawing: vertices are split at sharp edges and carry normals. */
  view: { positions: Float32Array; normals: Float32Array; indices: Uint32Array };
}

export interface StructureCheck {
  id: string;
  /** 'cut' must pass before the cut can be accepted. 'link' needs the connection. */
  stage: 'cut' | 'link';
  labelZh: string;
  status: 'pass' | 'warn' | 'fail';
  measured: string;
  /** Parameters to change when it does not pass. */
  by: StructureKey[];
}

export interface StructureResult {
  face: PartMesh;
  cap: PartMesh;
  checks: StructureCheck[];
  /** The connection has been built. */
  linked: boolean;
}

/** Center and axis of a magnet pair. The axis points into the cap. */
export interface Frame {
  center: Vec3;
  axis: Vec3;
}

const SEGMENTS = 128;
/** Grid of the inner wall, by subdivision level of the skin: a quick draft, and the exported shape. */
const GRID_MM: Record<number, number> = { 1: 1.6, 2: 1 };
const COARSE_MM = 3;
/** The grid rounds off the seats, so exact cylinders this much larger cover them. */
const INSET_MM = 0.05;
/** Accuracy of measured walls: the inner wall is a mesh, not an exact surface. */
const MEASURE_MM = 0.05;
/** The eyeball is not known yet. This is its assumed diameter relative to the eye opening. */
const EYEBALL_RATIO = 1.4;
/** Distance to keep from the eyes and the openings. */
const CLEAR_MM = 2;

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => a.map((x) => x / Math.hypot(...a)) as Vec3;
const along = (a: Vec3, d: Vec3, t: number): Vec3 => [a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t];

/**
 * The cutting plane. It starts as the plane between the original face and cap:
 * a straight line in side view. Points follow the head's stretch S, the normal its inverse.
 */
export function cutPlane({ rig }: HeadModel, scale: Scale, { offset, tilt }: Pick<Structure, 'offset' | 'tilt'>): Frame {
  const { normal, magnets } = rig.interface!;
  const [, y, z] = unit(normal.map((n, k) => n / scale[k]!) as Vec3);
  const [c, s] = [Math.cos((tilt * Math.PI) / 180), Math.sin((tilt * Math.PI) / 180)];
  const axis = unit([0, c * y - s * z, s * y + c * z]);
  const middle = [0, 1, 2].map((k) => (magnets.reduce((sum, at) => sum + at[k]!, 0) / magnets.length) * scale[k]!) as Vec3;
  return { center: along(middle, axis, offset), axis };
}

export interface Opening {
  loop: Vec3[];
  center: Vec3;
  size: Vec3;
}

/** The neck slot lies on the middle plane, the eyes beside it. */
const isEye = ({ center, size }: Opening): boolean => Math.abs(center[0]) > size[0] / 2;

/** The skin of face and cap as one closed surface. Its openings are closed with flat fans. */
export function outerSurface(model: HeadModel, level: number, face: Float64Array, cap: Float64Array): { mesh: TriMesh; openings: Opening[] } {
  const positions: number[] = [];
  const triangles: number[] = [];
  const ids = new Map<string, number>();
  const parts = [[model.mesh(level), model.rig.outer!, face], [model.cap!.mesh(level), model.rig.cap!.outer!, cap]] as const;
  for (const [mesh, outer, p] of parts) {
    const children = 4 ** level;
    const own = new Map<number, number>();
    const vertex = (v: number): number => {
      let id = own.get(v);
      if (id !== undefined) return id;
      const at = [p[v * 3]!, p[v * 3 + 1]!, p[v * 3 + 2]!];
      // Face and cap share the points along the seam.
      const key = at.map((x) => Math.round(x * 1e5)).join();
      id = ids.get(key);
      if (id === undefined) {
        id = positions.length / 3;
        ids.set(key, id);
        positions.push(...at);
      }
      own.set(v, id);
      return id;
    };
    for (const quad of outer) {
      for (let i = quad * children * 6; i < (quad + 1) * children * 6; i++) triangles.push(vertex(mesh.triangles[i]!));
    }
  }
  const count = positions.length / 3;
  const sides = new Set<number>();
  const each = (run: (a: number, b: number) => void): void => {
    for (let i = 0; i < triangles.length; i++) run(triangles[i]!, triangles[i % 3 === 2 ? i - 2 : i + 1]!);
  };
  each((a, b) => sides.add(a * count + b));
  // Walk each open border against the direction of its triangles.
  const next = new Map<number, number>();
  each((a, b) => { if (!sides.has(b * count + a)) next.set(b, a); });
  const openings: Opening[] = [];
  while (next.size > 0) {
    const loop: number[] = [];
    let v: number | undefined = next.keys().next().value!;
    while (v !== undefined) {
      loop.push(v);
      const to: number | undefined = next.get(v);
      next.delete(v);
      v = to !== undefined && next.has(to) ? to : undefined;
    }
    const points = loop.map((i) => positions.slice(i * 3, i * 3 + 3) as Vec3);
    const center = [0, 1, 2].map((k) => points.reduce((sum, q) => sum + q[k]!, 0) / points.length) as Vec3;
    const hub = positions.length / 3;
    positions.push(...center);
    loop.forEach((a, i) => triangles.push(a, loop[(i + 1) % loop.length]!, hub));
    openings.push({ loop: points, center, size: [0, 1, 2].map((k) => Math.max(...points.map((q) => q[k]!)) - Math.min(...points.map((q) => q[k]!))) as Vec3 });
  }
  return { mesh: { positions: Float64Array.from(positions), indices: Uint32Array.from(triangles) }, openings };
}

/**
 * How deep each grid point lies in the cavity, in mm, or negative inside the wall.
 *
 * The cavity holds every point around which an ellipsoid with half axes
 * (a1, a2, a2) still fits inside the skin. So the wall behind skin with normal n is
 * sqrt(a1² nx² + a2² (1 - nx²)): a1 at the sides, a2 at front and back, and
 * smooth in between. It is measured in space divided by the half axes, where
 * the ellipsoid is a ball of radius 1.
 */
function cavityField(skin: Manifold, mesh: TriMesh, { a1, a2 }: Pick<Structure, 'a1' | 'a2'>, step: number): Grid {
  const stretch: Vec3 = [1 / a1, 1 / a2, 1 / a2];
  const tree = new DistanceTree(mesh, stretch);
  const { min, max } = skin.boundingBox();
  const gridOf = (step: number): Grid => {
    // One extra layer on each side stays outside the skin.
    const size = [0, 1, 2].map((k) => Math.ceil((max[k]! - min[k]!) / step) + 3) as Vec3;
    return { min: min.map((x) => x - step) as Vec3, step, size, values: new Float32Array(size[0] * size[1] * size[2]) };
  };
  const each = (grid: Grid, run: (at: number, p: Vec3, i: number) => number): void => {
    let at = 0;
    for (let k = 0; k < grid.size[2]; k++) for (let j = 0; j < grid.size[1]; j++) for (let i = 0; i < grid.size[0]; i++) {
      grid.values[at] = run(at, nodePoint(grid, i, j, k), i);
      at++;
    }
  };
  // Exact signed distances on a coarse grid settle most points of the fine one.
  const coarse = gridOf(COARSE_MM);
  const points: Vec3[] = [];
  each(coarse, (_, p) => { points.push(p); return 0; });
  const winding = skin.windingNumber(points);
  let last = Infinity;
  each(coarse, (at, [x, y, z], i) => {
    // Neighbours in a row differ by one step at most.
    last = tree.distance(x * stretch[0], y * stretch[1], z * stretch[2], i === 0 ? Infinity : last + (1.001 * COARSE_MM) / a1);
    return Math.round(winding[at]!) === 1 ? last : -last;
  });
  const fine = gridOf(step);
  each(fine, (_, [x, y, z]) => {
    const near = sample(coarse, x, y, z);
    if (Math.abs(near - 1) > (2 * step) / a1) return (near - 1) * a2;
    return (tree.distance(x * stretch[0], y * stretch[1], z * stretch[2], near + (2 * COARSE_MM) / a1) - 1) * a2;
  });
  // Round the creases that an offset surface has. The smaller value wins, so the wall never gets thinner.
  const round = blurred(fine, Math.round(4 / step ** 2));
  fine.values.forEach((v, i) => { if (round[i]! < v) fine.values[i] = round[i]!; });
  return fine;
}

/** Smooth maximum. The blend starts where the two values are `width` apart. */
export function blend(a: number, b: number, width: number): number {
  if (width <= 0) return Math.max(a, b);
  const h = Math.max(width - Math.abs(a - b), 0) / width;
  return Math.max(a, b) + (h * h * width) / 4;
}

/** A solid of revolution around the frame's axis, from (radius, height) points. */
function turned(m: ManifoldToplevel, { center, axis }: Frame, profile: [number, number][]): Manifold {
  const x: Vec3 = [1, 0, 0];
  const y = cross(axis, x);
  return m.Manifold.revolve([profile], SEGMENTS).transform([...x, 0, ...y, 0, ...axis, 0, ...center, 1]);
}
const cylinder = (m: ManifoldToplevel, frame: Frame, radius: number, from: number, to: number): Manifold =>
  turned(m, frame, [[0, from], [radius, from], [radius, to], [0, to]]);

/** Points on the wall and both ends of a cylinder. */
function cylinderPoints({ center, axis }: Frame, radius: number, from: number, to: number, ends = true): Vec3[] {
  const y = cross(axis, [1, 0, 0]);
  const out: Vec3[] = [];
  const ring = (r: number, h: number): void => {
    for (let i = 0; i < 48; i++) {
      const t = (i * Math.PI) / 24;
      out.push(along(along(along(center, axis, h), [1, 0, 0], r * Math.cos(t)), y, r * Math.sin(t)));
    }
  };
  for (let i = 0; i <= 6; i++) ring(radius, from + ((to - from) * i) / 6);
  if (ends) for (let i = 0; i < 4; i++) for (const h of [from, to]) ring((radius * i) / 4, h);
  return out;
}

export function toPart(solid: Manifold): PartMesh {
  const out = solid.getMesh();
  const drawn = solid.calculateNormals(35).getMesh();
  const count = drawn.vertProperties.length / drawn.numProp;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  for (let v = 0; v < count; v++) for (let k = 0; k < 3; k++) {
    positions[v * 3 + k] = drawn.vertProperties[v * drawn.numProp + k]!;
    normals[v * 3 + k] = drawn.vertProperties[v * drawn.numProp + 3 + k]!;
  }
  return {
    positions: Float32Array.from(out.vertProperties), indices: Uint32Array.from(out.triVerts),
    view: { positions, normals, indices: Uint32Array.from(drawn.triVerts) },
  };
}

const mm = (x: number): string => `${x.toFixed(2)} mm`;

/** Work that later edits can reuse: it only depends on the skin, or on the skin and the wall. */
interface Kept {
  key: string;
  mesh: TriMesh;
  openings: Opening[];
  skin: Manifold;
  exact: DistanceTree;
  wall: { key: string; field: Grid; wallMm: number; open: Manifold } | null;
}

/** Builds hollow heads. Every result starts from the uncut skin, so nothing adds up between calls. */
export class StructureBuilder {
  private kept: Kept | null = null;
  private readonly trash = new Set<Manifold>();

  /** `level` is the number of subdivision steps of the skin. */
  constructor(private readonly m: ManifoldToplevel, private readonly level: number) {
    // Solids live in WASM memory, which JavaScript does not free by itself.
    const track = (owner: object, names: string[]): void => {
      const methods = owner as Record<string, (...args: unknown[]) => unknown>;
      for (const name of names) {
        const original = methods[name]!;
        const { trash } = this;
        methods[name] = function (this: unknown, ...args: unknown[]): unknown {
          const result = original.apply(this, args);
          for (const solid of Array.isArray(result) ? result : [result]) trash.add(solid as Manifold);
          return result;
        };
      }
    };
    track(m.Manifold, ['cylinder', 'extrude', 'revolve', 'union', 'difference']);
    track(m.Manifold.prototype as object, ['add', 'subtract', 'intersect', 'translate', 'rotate', 'scale', 'transform', 'splitByPlane', 'trimByPlane', 'decompose', 'calculateNormals']);
  }

  private solid({ positions, indices }: TriMesh, what: string): Manifold {
    const { m } = this;
    const solid = new m.Manifold(new m.Mesh({ numProp: 3, vertProperties: new Float32Array(positions), triVerts: indices }));
    this.trash.add(solid);
    if (solid.status() !== 'NoError') throw new Error(`${what}不是封闭实体：${solid.status()}`);
    return solid;
  }

  /** `face` is the deformed face shell at this builder's level, in mm. */
  build(model: HeadModel, face: Float64Array, scale: Scale, p: Structure): StructureResult {
    try {
      return this.run(model, face, scale, p);
    } finally {
      for (const used of [this.kept?.skin, this.kept?.wall?.open]) if (used) this.trash.delete(used);
      for (const solid of this.trash) solid.delete();
      this.trash.clear();
    }
  }

  private skinOf(model: HeadModel, face: Float64Array, scale: Scale): Kept {
    let sum = 0;
    for (let i = 0; i < face.length; i++) sum = (sum * 31 + face[i]! * 1e4) % 1e12;
    const key = `${model.rig.id} ${scale.join()} ${sum}`;
    if (this.kept?.key !== key) {
      const old = this.kept;
      this.kept = null;
      for (const solid of [old?.skin, old?.wall?.open]) if (solid) this.trash.add(solid);
      const { mesh, openings } = outerSurface(model, this.level, face, scaled(model.cap!.mesh(this.level), scale));
      this.kept = { key, mesh, openings, skin: this.solid(mesh, '头部外表面'), exact: new DistanceTree(mesh), wall: null };
    }
    return this.kept!;
  }

  private wallOf(kept: Kept, model: HeadModel, face: Float64Array, { a1, a2 }: Structure): NonNullable<Kept['wall']> {
    const key = `${a1} ${a2}`;
    if (kept.wall?.key === key) return kept.wall;
    const { m } = this;
    const { skin, mesh, openings, exact } = kept;
    if (kept.wall) this.trash.add(kept.wall.open);
    kept.wall = null;
    const field = cavityField(skin, mesh, { a1, a2 }, GRID_MM[this.level]!);
    let wallMm = Infinity;
    const { positions } = surface(field);
    for (let i = 0; i < positions.length; i += 3) wallMm = Math.min(wallMm, exact.distance(positions[i]!, positions[i + 1]!, positions[i + 2]!, wallMm));
    // Skin with its openings cut through, but not hollow yet.
    const original = this.solid({ positions: face, indices: model.mesh(this.level).triangles }, '面壳');
    let open = skin;
    for (const opening of openings) {
      const { loop, center, size } = opening;
      if (isEye(opening)) {
        // Keep the original lids and the hollow behind them, until the eye socket gets its own tool.
        const back = Math.max(-center[1], a2 + 4);
        const zone = m.Manifold.cylinder(back + 20, 1, 1, 64).rotate(-90, 0, 0)
          .scale([size[0] / 2 + 3, 1, size[2] / 2 + 4]).translate(center[0], center[1] - 20, center[2]);
        open = open.subtract(skin.intersect(zone).subtract(original));
      } else {
        // The neck slot goes straight up through the wall.
        const outline = m.CrossSection.hull(loop.map(([x, y]) => [x, y] as [number, number]) as never);
        const from = Math.min(...loop.map((q) => q[2])) - 0.5;
        open = open.subtract(m.Manifold.extrude(outline, size[2] + a2 + 1).translate(0, 0, from));
        outline.delete();
      }
    }
    open.status();
    kept.wall = { key, field, wallMm, open };
    return kept.wall;
  }

  private run(model: HeadModel, face: Float64Array, scale: Scale, p: Structure): StructureResult {
    const { m } = this;
    const kept = this.skinOf(model, face, scale);
    const { skin, exact, openings } = kept;
    const { field, wallMm, open } = this.wallOf(kept, model, face, p);
    const depth = (at: Vec3): number => sample(field, ...at);
    const plane = cutPlane(model, scale, p);
    const checks: StructureCheck[] = [];
    const check = (stage: StructureCheck['stage'], id: string, labelZh: string, status: boolean | StructureCheck['status'], measured: string, by: StructureKey[]): void => {
      checks.push({ id, stage, labelZh, status: typeof status === 'boolean' ? (status ? 'pass' : 'fail') : status, measured, by });
    };

    // The seats sit where the inner wall, the cutting plane and the head's middle plane meet.
    const across = cross(plane.axis, [1, 0, 0]);
    const toFront = across.map((x) => x * -Math.sign(across[1])) as Vec3;
    const ends = wallCrossings((t) => depth(along(plane.center, toFront, t)));
    const linked = p.confirmed && ends !== null;
    const frames: Frame[] = linked ? ends.map((t) => ({ center: along(plane.center, toFront, t), axis: plane.axis })) : [];

    // Seat ends along the axis: latch, magnet and a floor behind it on each side.
    const recess = p.h2 + LATCH_CLEARANCE_MM;
    const low = -(recess + p.h1 + WALL_MM);
    const high = Math.max(p.h1 - p.h2, 0) + WALL_MM;
    const cavityMesh = surface(linked ? withSeats(field, frames, p, low, high) : field);
    if (cavityMesh.indices.length === 0) throw new Error('壁厚过大，头部里没有内腔');
    // Narrow spots can pinch off closed bubbles. They stay filled.
    const cavity = this.solid(cavityMesh, '内腔').decompose().reduce((a, b) => (b.volume() > a.volume() ? b : a));
    const shell = frames.reduce((solid, frame) => solid.add(cylinder(m, frame, p.r2, low, high).intersect(skin)), open.subtract(cavity));
    const [upper, lower] = shell.splitByPlane(plane.axis, dot(plane.center, plane.axis));
    let [top, bottom] = [upper, lower];
    const count = (solid: Manifold): number => solid.decompose().filter((x) => x.volume() > 0.01).length;

    // ---- cut ----
    check('cut', 'hollow', '内腔完整，双眼和颈部开口贯通', shell.genus() === openings.length - 1 && count(shell) === 1,
      `${count(shell)} 个连通体，${shell.genus() + 1} 个开口，应为 ${openings.length} 个`, ['a1', 'a2']);
    check('cut', 'wall', '最小壁厚（眼眶和颈口边缘除外）', wallMm >= p.a1 - MEASURE_MM, `${mm(wallMm)}，要求 ≥ ${mm(p.a1)}`, ['a1', 'a2']);
    const parts = [bottom, top].map(count);
    check('cut', 'pieces', '切成面壳和后盖两件', parts.every((n) => n === 1), `面壳 ${parts[0]} 块，后盖 ${parts[1]} 块`, ['offset', 'tilt', 'a2']);
    check('cut', 'closed', '网格封闭，无非流形边', [shell, top, bottom].every((x) => x.status() === 'NoError' && !x.isEmpty()), '封闭实体', ['a1', 'a2', 'offset', 'tilt']);
    check('cut', 'seats', '切割面前后都穿过内壁', ends !== null && ends[0] - ends[1] > 4 * p.r2,
      ends ? `内腔前后相距 ${mm(ends[0] - ends[1])}` : '没有穿过内腔', ['offset', 'tilt', 'a2']);
    const clear = Math.min(...openings.flatMap(({ loop }) => loop.map((q) => -dot(sub(q, plane.center), plane.axis))));
    check('cut', 'openings', '切割面避开双眼和颈部开口', clear >= CLEAR_MM, `最近 ${mm(clear)}，要求 ≥ ${mm(CLEAR_MM)}`, ['offset', 'tilt']);
    if (!linked) return { face: toPart(bottom), cap: toPart(top), checks, linked };

    // ---- connection ----
    const { r1, c1, h1, h2, c2, r2 } = p;
    const latch = r2 - c2;
    const hole = r1 + c1;
    const round: [number, number][] = Array.from({ length: 9 }, (_, i) => {
      const t = (i * Math.PI) / 16;
      return [latch - FILLET_MM + FILLET_MM * Math.sin(t), -h2 + FILLET_MM - FILLET_MM * Math.cos(t)];
    });
    const cuts: Manifold[] = [];
    const slots: Manifold[] = [];
    const latches: Manifold[] = [];
    frames.forEach((frame, i) => {
      const name = ['前侧', '后侧'][i]!;
      const wall = (label: string, value: number, by: StructureKey[]): void =>
        check('link', `wall-${label}-${i}`, `${name}${label}`, value >= WALL_MM - MEASURE_MM ? 'pass' : value >= THIN_MM ? 'warn' : 'fail',
          value === 0 ? '磁铁槽穿透' : `${mm(value)}，要求 ≥ ${mm(WALL_MM)}`, by);
      wall('凹面到外壁', Math.min(...cylinderPoints(frame, r2, -recess, 0).map((q) => exact.distance(...q))), ['a2', 'r2']);
      // Material around a hole, measured in the solid before the hole is cut.
      const around = (body: Manifold, from: number, to: number): number => {
        const points = cylinderPoints(frame, hole, from, to);
        if (body.windingNumber(points).some((w) => Math.round(w) !== 1)) return 0;
        const tree = new DistanceTree(nearby(body.getMesh(), frame, hole + to - from + 8));
        return Math.min(...points.map((q) => tree.distance(...q, 8)));
      };
      wall('面壳磁铁槽四周', around(lower, -recess - h1, -recess), ['a2', 'r2', 'r1', 'c1', 'h1']);
      // The part of the slot inside the latch has the latch's own wall around it.
      wall('后盖磁铁槽四周', Math.min(latch - hole, h1 > h2 ? around(upper, 0.01, h1 - h2) : Infinity), ['a2', 'r2', 'c2', 'r1', 'c1', 'h1']);
      cuts.push(cylinder(m, frame, r2, -recess, 0.05), cylinder(m, frame, hole, -recess - h1, -recess + 0.05));
      slots.push(cylinder(m, frame, hole, -h2 - 0.05, h1 - h2));
      latches.push(turned(m, frame, [[0, -h2], ...round, [latch, 0.5], [0, 0.5]]).intersect(skin));
    });
    bottom = m.Manifold.difference([bottom, ...cuts]);
    top = m.Manifold.difference([m.Manifold.union([top, ...latches]), ...slots]);
    // How far the seat reaches into the wall at its weakest height.
    const grip = Math.min(...frames.flatMap(({ center, axis }) => [low, low / 2, 0, high].map((h) => r2 - depth(along(center, axis, h)))));
    check('link', 'fused', '磁铁座与内壁融合', grip >= THIN_MM, `最少嵌入 ${mm(grip)}，要求 ≥ ${mm(THIN_MM)}`, ['r2', 'h1', 'h2', 'tilt']);
    const solid = [bottom, top].map((x) => x.status() === 'NoError' && count(x) === 1);
    check('link', 'solid', '两件各为一个封闭实体，无非流形边', solid.every(Boolean), solid.map((ok, i) => `${['面壳', '后盖'][i]}${ok ? '正常' : '异常'}`).join('，'), ['r2', 's', 'h1', 'h2']);
    // Only the latches reach past the cutting plane, so only they can hit the face while the cap comes off.
    const reach = dot(plane.center, plane.axis);
    const moving = top.trimByPlane(plane.axis.map((x) => -x) as Vec3, -reach);
    const around = m.Manifold.union(frames.map((frame) => cylinder(m, frame, r2 + 2, -recess - 1, 1))).intersect(bottom);
    const stray = bottom.trimByPlane(plane.axis, reach + 0.001).volume();
    const clash = Math.max(stray, ...Array.from({ length: 9 }, (_, i) => around.intersect(moving.translate(plane.axis.map((x) => (x * h2 * i) / 8) as Vec3)).volume()));
    check('link', 'clash', '装配和取下后盖时不干涉', clash < 0.01, `最大重叠 ${clash.toFixed(3)} mm³`, ['c2', 'h2']);
    const fits = frames.map((frame, i) => measureLatch(frame, toFront.map((x) => (i === 0 ? x : -x)) as Vec3, top, bottom, p));
    const side = Math.min(...fits.map((f) => f.side));
    check('link', 'latch', '卡扣与凹槽匹配', Math.abs(side - c2) < 0.01, `径向间隙 ${mm(side)}，设定 ${mm(c2)}`, ['c2', 'h2']);
    const apart = fits.map((f) => f.magnets);
    const off = Math.max(...fits.map((f) => f.off));
    check('link', 'magnets', '磁铁槽同轴，接触面对齐', off < 0.01 && apart.every((x) => Math.abs(x - LATCH_CLEARANCE_MM) < 0.01),
      `前后两组磁铁各相距 ${apart.map(mm).join('、')}，槽半径 ${mm(hole)}，误差 ${off.toFixed(3)} mm`, ['h1', 'h2', 'r1', 'c1']);
    const eyes = openings.filter(isEye).map(({ center, size }) => {
      const radius = (EYEBALL_RATIO * size[0]) / 2;
      return { center: along(center, [0, 1, 0], radius), radius };
    });
    if (eyes.length > 0) {
      const room = Math.min(...eyes.flatMap(({ center, radius }) => frames.flatMap((frame) =>
        cylinderPoints(frame, r2 + p.s, low, high).map((q) => Math.hypot(...sub(q, center)) - radius))));
      check('link', 'eyes', `避开眼珠空间（眼珠直径按 ${(eyes[0]!.radius * 2).toFixed(1)} mm 估算）`, room >= CLEAR_MM, `最近 ${mm(room)}，要求 ≥ ${mm(CLEAR_MM)}`, ['r2', 's', 'offset', 'tilt']);
    }
    return { face: toPart(bottom), cap: toPart(top), checks, linked };
  }
}

/** Leave room for the magnet seats in the cavity, blended into its wall over the width s. */
function withSeats(field: Grid, frames: Frame[], { r2, s }: Structure, low: number, high: number): Grid {
  const values = field.values.slice();
  const { min, step, size } = field;
  const reach = Math.hypot(r2, Math.max(-low, high)) + s + 2 * step;
  for (const { center, axis } of frames) {
    const [from, to] = [-1, 1].map((d) => center.map((c, k) => Math.min(size[k]! - 1, Math.max(0, Math.round((c + d * reach - min[k]!) / step)))) as Vec3) as [Vec3, Vec3];
    for (let k = from[2]; k <= to[2]; k++) for (let j = from[1]; j <= to[1]; j++) for (let i = from[0]; i <= to[0]; i++) {
      const d = sub(nodePoint(field, i, j, k), center);
      const h = dot(d, axis);
      const r = Math.sqrt(Math.max(dot(d, d) - h * h, 0));
      const at = (k * size[1] + j) * size[0] + i;
      values[at] = -blend(-values[at]!, Math.min(r2 - r, high - h, h - low) - INSET_MM, s);
    }
  }
  return { ...field, values };
}

/** Both ends of the longest stretch with positive depth: front first. */
function wallCrossings(depth: (t: number) => number): [number, number] | null {
  let best: [number, number] | null = null;
  let from: number | null = null;
  for (let t = -150; t <= 150; t += 0.25) {
    const open = depth(t) > 0;
    if (open && from === null) from = t;
    if (!open && from !== null) {
      if (!best || t - from > best[0] - best[1]) best = [t, from];
      from = null;
    }
  }
  const refine = (inside: number, outside: number): number => {
    let [a, b] = [inside, outside];
    for (let i = 0; i < 20; i++) {
      const c = (a + b) / 2;
      if (depth(c) > 0) a = c; else b = c;
    }
    return (a + b) / 2;
  };
  return best && [refine(best[0] - 0.25, best[0]), refine(best[1], best[1] - 0.25)];
}

/** Triangles close to a hole, without the cutting plane, which it opens through. */
function nearby({ vertProperties: p, triVerts, numProp }: { vertProperties: Float32Array; triVerts: Uint32Array; numProp: number }, { center, axis }: Frame, reach: number): TriMesh {
  const indices: number[] = [];
  for (let t = 0; t < triVerts.length; t += 3) {
    let [flat, close] = [true, false];
    for (let c = 0; c < 3; c++) {
      const v = triVerts[t + c]! * numProp;
      const d = sub([p[v]!, p[v + 1]!, p[v + 2]!], center);
      flat &&= Math.abs(dot(d, axis)) < 0.01;
      close ||= Math.hypot(...d) < reach;
    }
    if (close && !flat) indices.push(triVerts[t]!, triVerts[t + 1]!, triVerts[t + 2]!);
  }
  return { positions: p, indices: Uint32Array.from(indices) };
}

/**
 * Measure the finished parts with rays: the gap beside the latch, the distance between
 * two magnets that rest on the bottoms of their slots, and how far a slot is off its radius.
 */
function measureLatch({ center, axis }: Frame, outward: Vec3, cap: Manifold, face: Manifold, { r1, c1, r2, h1, h2 }: Structure): { side: number; magnets: number; off: number } {
  const hit = (solid: Manifold, from: Vec3, way: Vec3, reach: number): number => {
    const first = solid.rayCast(from, along(from, way, reach))[0];
    return first ? Math.hypot(...sub(first.position, from)) : Infinity;
  };
  const back = (v: Vec3): Vec3 => v.map((x) => -x) as Vec3;
  // Toward the outside of the head, where the recess has a wall.
  const middle = along(center, axis, -(h2 - FILLET_MM) / 2);
  const recess = hit(face, middle, outward, r2 + 1);
  const side = recess - (r2 + 1 - hit(cap, along(middle, outward, r2 + 1), back(outward), r2 + 1));
  const between = along(center, axis, -h2 - LATCH_CLEARANCE_MM / 2);
  const magnets = hit(cap, between, axis, 20) + hit(face, between, back(axis), 20) - 2 * h1;
  const off = Math.max(...([[cap, h1 / 2], [face, -h1 / 2]] as const).flatMap(([solid, h]) =>
    [outward, back(outward), [1, 0, 0] as Vec3, [-1, 0, 0] as Vec3].map((way) => Math.abs(hit(solid, along(between, axis, h), way, r2) - r1 - c1))));
  return { side, magnets, off };
}
