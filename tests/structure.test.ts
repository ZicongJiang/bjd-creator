import { readFileSync } from 'node:fs';
import Module, { type ManifoldToplevel, type Vec3 } from 'manifold-3d';
import { beforeAll, describe, expect, it } from 'vitest';
import { blend, cutPlane, outerSurface, StructureBuilder, type StructureResult } from '../web/src/head/build-structure';
import { DistanceTree } from '../web/src/head/distance';
import { defaultRegions, RegionField } from '../web/src/head/field';
import { surface, type Grid } from '../web/src/head/grid';
import { deform, HeadModel, headScale, NO_STRETCH, parseRig, scaled, type Stretch } from '../web/src/head/rig';
import { DEFAULT_STRUCTURE, limits, STRUCTURE_KEYS, structureError, type Structure } from '../web/src/head/structure';
import type { TriMesh } from '../web/src/core/stl';

const D = DEFAULT_STRUCTURE;

describe('structure parameters', () => {
  it('accept the defaults, which sit on several limits', () => {
    expect(structureError(D)).toBeNull();
    expect(limits('r2', D)).toEqual({ min: { value: 4.5, by: ['r1', 'c1'] }, max: { value: 4.5, by: ['a2', 'c2'] } });
    expect(limits('r1', D).max.value).toBe(3);
    expect(limits('a2', D).min.value).toBe(6);
    expect(limits('c2', D).max.value).toBe(0.1);
  });

  it('open up when the front wall grows, and stay inside every rule at both ends', () => {
    const wide = { ...D, a2: 8 };
    expect(limits('r2', wide).max.value).toBe(6.5);
    for (const key of STRUCTURE_KEYS) {
      for (const end of ['min', 'max'] as const) {
        const p = { ...wide, [key]: limits(key, wide)[end].value };
        expect(structureError(p)).toBeNull();
        expect(Math.min(p.a2 - p.r2 - p.c2, p.r2 - p.r1 - p.c1)).toBeGreaterThan(1.4 - 1e-6);
        expect(p.a2 >= p.a1 && p.a1 >= 3 && p.r1 >= 1).toBe(true);
      }
    }
  });

  it('refuse values that break a rule', () => {
    for (const bad of [{ r1: 3.2 }, { a1: 7 }, { c2: 0.5 }, { h1: 6 }, { h2: 0.5 }, { s: 3 }]) expect(structureError({ ...D, ...bad })).not.toBeNull();
  });
});

it('blends over the given width and not beyond it', () => {
  expect(blend(-1, 0, 1)).toBe(0);
  expect(blend(-0.5, 0, 1)).toBeGreaterThan(0);
  expect(blend(-0.5, 0, 0)).toBe(0);
});

it('meshes a grid into a closed surface that faces outward', async () => {
  const m = await Module();
  m.setup();
  const grid: Grid = { min: [-12, -12, -12], step: 1, size: [25, 25, 25], values: new Float32Array(25 ** 3) };
  grid.values.forEach((_, i) => { grid.values[i] = 9.3 - Math.hypot((i % 25) - 12, (Math.floor(i / 25) % 25) - 12, Math.floor(i / 625) - 12); });
  const { positions, indices } = surface(grid);
  const ball = new m.Manifold(new m.Mesh({ numProp: 3, vertProperties: new Float32Array(positions), triVerts: indices }));
  expect(ball.status()).toBe('NoError');
  expect(ball.genus()).toBe(0);
  expect(ball.volume() / ((4 / 3) * Math.PI * 9.3 ** 3)).toBeCloseTo(1, 1);
});

describe('Qinglan with a structure', () => {
  let m: ManifoldToplevel;
  let builder: StructureBuilder;
  const model = new HeadModel(parseRig(readFileSync(new URL('../web/public/assets/heads/qinglan.rig.json', import.meta.url), 'utf8')));
  const field = new RegionField(model);
  const raised = { browForward: { L: 2, R: 2 } };
  const faceAt = (level: number, stretch: Stretch): Float64Array =>
    deform(model.mesh(level), raised, headScale(model.rig, 80, stretch), field.weights(defaultRegions(model), level));
  const build = (change: Partial<Structure> = {}, stretch = NO_STRETCH): StructureResult =>
    builder.build(model, faceAt(2, stretch), headScale(model.rig, 80, stretch), { ...D, confirmed: true, ...change });
  const bad = (r: StructureResult): string[] => r.checks.filter((c) => c.status === 'fail').map((c) => c.id);
  const solid = ({ positions, indices }: TriMesh) => new m.Manifold(new m.Mesh({ numProp: 3, vertProperties: new Float32Array(positions), triVerts: indices }));

  beforeAll(async () => {
    m = await Module();
    m.setup();
    builder = new StructureBuilder(m, 2);
  });

  it('passes every check with the default values, and warns about the 1.3 mm latch wall', () => {
    const result = build();
    expect(bad(result)).toEqual([]);
    expect(result.linked).toBe(true);
    const thin = result.checks.filter((c) => c.status === 'warn');
    expect(thin.map((c) => c.labelZh)).toEqual(['前侧后盖磁铁槽四周', '后侧后盖磁铁槽四周']);
    expect(thin[0]!.measured).toContain('1.30');
  }, 60_000);

  it('keeps the outside unchanged and the wall at its set thickness', () => {
    const result = build({ confirmed: false });
    expect(result.linked).toBe(false);
    const scale = headScale(model.rig, 80, NO_STRETCH);
    const { mesh } = outerSurface(model, 2, faceAt(2, NO_STRETCH), scaled(model.cap!.mesh(2), scale));
    const skin = new DistanceTree(mesh);
    // Straight up from the middle of the head, and out to the side above the ears.
    const [face, cap] = [solid(result.face), solid(result.cap)];
    const inside: Vec3 = [0, 5, 62];
    const wall = (part: ReturnType<typeof solid>, way: Vec3): number => {
      const [inner, outer] = part.rayCast(inside, inside.map((x, k) => x + way[k]! * 100) as Vec3);
      return Math.hypot(...outer!.position.map((x, k) => x - inner!.position[k]!));
    };
    expect(wall(cap, [0, 0, 1])).toBeCloseTo(6, 0);
    expect(Math.abs(wall(face, [1, 0, 0]) - 4.5)).toBeLessThan(0.4);
    // No point of the result lies outside the skin.
    const { positions } = result.face;
    let nearest = 0;
    for (let i = 0; i < positions.length; i += 300) nearest += +(skin.distance(positions[i]!, positions[i + 1]!, positions[i + 2]!, 1) < 1e-3);
    expect(nearest).toBeGreaterThan(positions.length / 300 / 4);
    expect(face.volume() + cap.volume()).toBeLessThan(solid(mesh).volume());
  }, 60_000);

  it('cuts round slots at real size whatever the proportions', () => {
    const stretch = { length: 0.8, width: 1.2, depth: 1.1 };
    const result = build({}, stretch);
    const { axis, center } = cutPlane(model, headScale(model.rig, 80, stretch), D);
    // Vertices on the bottoms of the face slots: 1.6 + 3 mm below the cut, 3.1 mm around the axis.
    const p = result.face.positions;
    const rim: Vec3[] = [];
    for (let i = 0; i < p.length; i += 3) {
      const d = [0, 1, 2].map((k) => p[i + k]! - center[k]!);
      if (Math.abs(d.reduce((sum, x, k) => sum + x * axis[k]!, 0) + 4.6) < 1e-3 && Math.abs(p[i]!) < 3.2) rim.push([p[i]!, p[i + 1]!, p[i + 2]!]);
    }
    const front = rim.filter((q) => q[1] < 0);
    const back = rim.filter((q) => q[1] >= 0);
    for (const slot of [front, back]) {
      expect(slot.length).toBeGreaterThanOrEqual(128);
      const middle = [0, 1, 2].map((k) => (Math.min(...slot.map((q) => q[k]!)) + Math.max(...slot.map((q) => q[k]!))) / 2);
      for (const q of slot) expect(Math.abs(Math.hypot(...q.map((x, k) => x - middle[k]!)) - 3.1)).toBeLessThan(2e-3);
    }
    expect(result.checks.find((c) => c.id === 'magnets')!.status).toBe('pass');
  }, 60_000);

  it('gives the same parts again after other parameters were tried', () => {
    const first = build();
    build({ a2: 7, r2: 5, h1: 2, offset: 1 });
    const again = build();
    for (const part of ['face', 'cap'] as const) expect(solid(again[part]).volume()).toBeCloseTo(solid(first[part]).volume(), 3);
  }, 60_000);

  it('reports a cut through the eyes and does not call it sound', () => {
    expect(bad(build({ confirmed: false, offset: -10, tilt: -15 }))).toContain('openings');
  }, 60_000);
});
