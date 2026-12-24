import { readFileSync } from 'node:fs';
import Module, { type ManifoldToplevel } from 'manifold-3d';
import { beforeAll, describe, expect, it } from 'vitest';
import { createProject, parseProject, productionKey, serializeProject } from '../web/src/core/project';
import { checkHead, type HeadCheck } from '../web/src/head/check';
import { defaultRegions, RegionField, regionsError, type RegionSet } from '../web/src/head/field';
import type { TriMesh } from '../web/src/core/stl';
import { cutMagnets, DEFAULT_MAGNETS, FLAT_MM, interfaceError, magnetFrames, magnetSizes, MIN_WALL_MM, type Magnets } from '../web/src/head/magnets';
import { linePoint, moveEnd, setStraight, weightField, type ControlLines } from '../web/src/head/lines';
import { deform, HEAD_CONTROLS, HeadModel, headScale, NO_STRETCH, parseRig, pointAt, RigError, scaled, toCage, toLevel, writeObj, zeroValues, type HeadRig, type HeadValues, type Scale } from '../web/src/head/rig';
import { blockRig } from './head-helper';

let m: ManifoldToplevel;
beforeAll(async () => {
  m = await Module();
  m.setup();
});

const set = (id: string, L: number, R = L): HeadValues => ({ ...zeroValues(), [id]: { L, R } });

const checkDefault = (rig: HeadRig, values: HeadValues): HeadCheck => checkHead(m, rig, defaultRegions(new HeadModel(rig)), values, 80, NO_STRETCH, magnetSizes(DEFAULT_MAGNETS, 80));

/** 80 mm per cage unit in every direction. */
const MM80: Scale = [80, 80, 80];

const both = (regions: RegionSet, change: (lines: ControlLines) => ControlLines): RegionSet =>
  Object.fromEntries(Object.entries(regions).map(([k, lines]) => [k, change(lines)]));

/** Checks that hold for any rig, synthetic or real. */
function behaves(load: () => HeadRig): void {
  let model: HeadModel;
  let field: RegionField;
  let regions: RegionSet;
  beforeAll(() => {
    model = new HeadModel(load());
    field = new RegionField(model);
    regions = defaultRegions(model);
  });
  const weightAt = (set: RegionSet, side: 'L' | 'R', at: [number, number, number]): number => {
    const mesh = model.mesh(2);
    const group = Float64Array.from(field.weights(set, 2).groups[`brow_ridge_${side}`]!);
    const spread = new Float64Array(mesh.count * 3);
    group.forEach((w, v) => { spread[v * 3] = w; });
    return pointAt(mesh, spread, at)[0];
  };

  it('returns the original shape at zero, and leaves the cage as it was', () => {
    const mesh = model.mesh(1);
    const before = mesh.base.slice();
    deform(mesh, set('browUp', 2), MM80, field.weights(regions, 1));
    expect(deform(mesh, zeroValues(), MM80, field.weights(regions, 1))).toEqual(before.map((x) => x * 80));
    expect(Array.from(model.mesh(0).quads)).toEqual(model.rig.quads);
    expect(Array.from(model.mesh(0).base)).toEqual(model.rig.vertices);
  });

  it('moves each vertex by weight times distance, along one axis only', () => {
    const mesh = model.mesh(1);
    const weights = field.weights(regions, 1);
    const rest = deform(mesh, {}, MM80, weights);
    for (const [id, axis, sign] of [['browUp', 2, 1], ['browOut', 0, 1], ['browForward', 1, -1]] as const) {
      const moved = deform(mesh, set(id, 2, 0), MM80, weights);
      let worst = 0;
      for (let v = 0; v < mesh.count; v++) {
        for (let k = 0; k < 3; k++) {
          const expected = k === axis ? sign * 2 * weights.groups.brow_ridge_L![v]! : 0;
          worst = Math.max(worst, Math.abs(moved[v * 3 + k]! - rest[v * 3 + k]! - expected));
        }
      }
      expect(worst).toBeLessThan(1e-9);
    }
  });

  it('has weight 1 at the crossing and 0 at all four ends', () => {
    for (const side of ['L', 'R'] as const) {
      const lines = regions[`brow_ridge_${side}`]!;
      expect(weightAt(regions, side, lines.center)).toBeGreaterThan(0.999);
      for (const which of ['h', 'v'] as const) {
        const trace = field.trace(lines, side, which, 8);
        // An end lies between vertices, so this reads a mean over one small quad.
        for (const end of [trace[0], trace.at(-1)]) if (end) expect(weightAt(regions, side, end)).toBeLessThan(0.03);
      }
    }
  });

  it('spreads weight along one line without moving the border or the crossing', () => {
    const total = (set: RegionSet): number => field.weights(set, 2).groups.brow_ridge_L!.reduce((a, b) => a + b);
    for (const which of ['h', 'v'] as const) {
      let last = 0;
      for (const half of [0.25, 0.5, 0.75, 0.9]) {
        const changed = both(regions, (lines) => ({ ...lines, [which]: { ...lines[which], half } }));
        expect(weightAt(changed, 'L', changed.brow_ridge_L!.center)).toBeGreaterThan(0.99);
        const end = field.trace(changed.brow_ridge_L!, 'L', which, 8).at(-1);
        // The block's mesh is too coarse to resolve the steepest drop at 0.9.
        if (end && half < 0.9) expect(weightAt(changed, 'L', end)).toBeLessThan(0.05);
        expect(total(changed)).toBeGreaterThan(last);
        last = total(changed);
      }
    }
  });

  it('never moves locked vertices, wherever the lines go', () => {
    const wide = both(regions, (lines) => ({ ...lines, v: { ends: [[0, -0.3], [0, 0.3]], straight: true, half: 0.9 } }));
    const { groups } = field.weights(wide, 0);
    expect(model.rig.locked.length).toBeGreaterThan(0);
    for (const v of model.rig.locked) expect(groups.brow_ridge_L![v]! + groups.brow_ridge_R![v]!).toBe(0);
  });

  it('gives a vertex the same weight on every level up to the fine one', () => {
    const fine = field.weights(regions, 2).groups.brow_ridge_L!;
    for (const level of [0, 1]) {
      const coarse = field.weights(regions, level).groups.brow_ridge_L!;
      expect(coarse).toEqual(fine.slice(0, coarse.length));
    }
    expect(field.weights(regions, 3).groups.brow_ridge_L!.reduce((a, b) => Math.max(a, b))).toBeGreaterThan(0.99);
  });

  it('mirrors exactly when both sides use the same lines and values', () => {
    const mesh = model.mesh(2);
    const mirror = model.mirror(2);
    const p = deform(mesh, { browUp: { L: 1, R: 1 }, browOut: { L: 1.5, R: 1.5 }, browForward: { L: -1, R: -1 } }, MM80, field.weights(regions, 2));
    let worst = 0;
    mirror.forEach((w, v) => {
      worst = Math.max(worst, Math.abs(p[v * 3]! + p[w * 3]!), Math.abs(p[v * 3 + 1]! - p[w * 3 + 1]!), Math.abs(p[v * 3 + 2]! - p[w * 3 + 2]!));
    });
    expect(worst).toBeLessThan(0.001);
  });

  it('reads back the offset of a line end from its place on the surface', () => {
    const lines = regions.brow_ridge_R!;
    const end = field.trace(lines, 'R', 'h', 4)[0]!;
    const [x, y] = field.offset(lines, 'R', end)!;
    expect(Math.hypot(x - lines.h.ends[0][0], y - lines.h.ends[0][1])).toBeLessThan(0.002);
  });

  it('accepts its own regions and rejects damaged ones', () => {
    expect(regionsError(regions, model)).toBeNull();
    expect(regionsError({ brow_ridge_L: regions.brow_ridge_L! }, model)).not.toBeNull();
    expect(regionsError(both(regions, (l) => ({ ...l, center: [1e6, 0, 0] })), model)).not.toBeNull();
    expect(regionsError(both(regions, (l) => ({ ...l, v: l.h })), model)).not.toBeNull();
    expect(regionsError(both(regions, (l) => ({ ...l, h: { ...l.h, half: 1 } })), model)).not.toBeNull();
  });
}

describe('control lines', () => {
  const lines: ControlLines = {
    center: [0, 0.5, 0.5],
    h: { ends: [[-0.15, 0], [0.17, -0.05]], straight: false, half: 0.8 },
    v: { ends: [[0, -0.07], [0, 0.12]], straight: true, half: 0.4 },
  };

  it('fall from 1 to 0 along each line, straight or curved', () => {
    const weight = weightField(lines);
    for (const which of ['h', 'v'] as const) {
      for (const sign of [-1, 1]) {
        let last = 1;
        for (let s = 0; s <= 1.0001; s += 0.05) {
          const w = weight(...linePoint(lines[which], sign * s));
          expect(w).toBeLessThanOrEqual(last + 1e-9);
          expect(last - w).toBeLessThan(0.25);
          last = w;
        }
        expect(last).toBeLessThan(1e-6);
      }
    }
    expect(weight(0.4, 0.4)).toBe(0);
    // The two directions have their own distribution.
    expect(weight(...linePoint(lines.h, 0.8))).toBeCloseTo(0.5, 9);
    expect(weight(...linePoint(lines.v, -0.4))).toBeCloseTo(0.5, 9);
  });

  it('pass through both ends of a curve', () => {
    lines.h.ends.forEach((end, i) => linePoint(lines.h, i * 2 - 1).forEach((x, k) => expect(x).toBeCloseTo(end[k]!, 12)));
  });

  it('turn as a whole when straight, keep the other end when curved, and refuse to cross', () => {
    const turned = moveEnd(lines, 'v', 1, [0.03, 0.1]);
    expect(turned.v.ends[0][0]).toBeLessThan(0);
    expect(Math.hypot(...turned.v.ends[0])).toBeCloseTo(0.07, 9);
    expect(moveEnd(lines, 'h', 1, [0.15, 0.03]).h.ends[0]).toEqual([-0.15, 0]);
    expect(moveEnd(lines, 'v', 1, [0.2, 0])).toBe(lines);
    const { ends } = setStraight(lines, 'h', true).h;
    expect(ends[0][0] * ends[1][1] - ends[0][1] * ends[1][0]).toBeCloseTo(0, 12);
  });

  it('keep the same surface point on every level', () => {
    for (const at of [[3, 0.2, 0.3], [3, 0.8, 0.1], [3, 0.7, 0.9], [3, 0.1, 0.6]] as [number, number, number][]) {
      toCage(toLevel(at, 3), 3).forEach((x, k) => expect(x).toBeCloseTo(at[k]!, 12));
    }
  });
});

describe('head rig, synthetic block', () => {
  behaves(() => blockRig(12));

  it('blocks a brow pushed through the back wall', () => {
    expect(checkDefault(blockRig(), set('browForward', 2)).ok).toBe(true);
    const through = checkDefault(blockRig(), set('browForward', -200));
    expect(through.ok).toBe(false);
    expect(through.crossings).toBeGreaterThan(0);
  });

  it('writes quads and triangles as OBJ', () => {
    const model = new HeadModel(blockRig());
    const mesh = model.mesh(0);
    const text = writeObj([{ name: 'x', positions: deform(mesh, {}, MM80, new RegionField(model).weights({}, 0)), faces: mesh.quads }], 4);
    expect(text.match(/^v /gm)).toHaveLength(mesh.count);
    expect(text.match(/^f \d+ \d+ \d+ \d+$/gm)).toHaveLength(mesh.quads.length / 4);
  });

  it.each([
    ['text that is not JSON', 'v 0 0 0'],
    ['null', 'null'],
    ['missing control lines', JSON.stringify({ ...blockRig(), regions: {} })],
    ['an index out of range', JSON.stringify({ ...blockRig(), quads: [0, 1, 2, 99999] })],
    ['a mating quad out of range', JSON.stringify({ ...blockRig(), mate: [99999] })],
    ['a magnet outside the interface', JSON.stringify({ ...blockRig(), cap: { ...blockRig(), open: [0, 1, 0] }, interface: { normal: [0, 1, 0], offset: 0, magnets: [[0, 1, 0]] } })],
    ['the older package format', JSON.stringify({ ...blockRig(), version: 1 })],
  ])('rejects %s', (_name, text) => {
    expect(() => parseRig(text)).toThrow(RigError);
  });

  it('saves and restores a head project, and ties the check to the real height', () => {
    const regions = defaultRegions(new HeadModel(blockRig()));
    const project = { ...createProject('LOCAL-HEAD'), rig: { id: 'block', heightMm: 80, regions } };
    project.controls.browUp_L = 0.4;
    expect(parseProject(serializeProject(project))).toEqual(project);
    expect(productionKey({ ...project, rig: { ...project.rig, heightMm: 70 } })).not.toBe(productionKey(project));
    const wider = both(regions, (l) => ({ ...l, h: { ...l.h, half: 0.7 } }));
    expect(productionKey({ ...project, rig: { ...project.rig, regions: wider } })).not.toBe(productionKey(project));
    expect(() => parseProject(serializeProject(createProject('LOCAL-HEAD')))).toThrow('头模信息');
  });
});

describe('head rig, published model', () => {
  const load = (): HeadRig => parseRig(readFileSync('web/public/assets/heads/qinglan.rig.json', 'utf8'));
  behaves(load);

  it('keeps every slider safe on its own over its full range', () => {
    for (const { id } of HEAD_CONTROLS) {
      for (const mm of [-2, 2]) expect(checkDefault(load(), set(id, mm))).toMatchObject({ ok: true });
    }
  });

  it('stops the one extreme combination that folds the skin', () => {
    const low = { L: -2, R: -2 };
    expect(checkDefault(load(), { browUp: low, browOut: low, browForward: low }).ok).toBe(false);
  });

  describe('with its cap', () => {
    const extreme: HeadValues = { browUp: { L: 2, R: 2 }, browOut: { L: 2, R: 2 }, browForward: { L: 2, R: 2 } };
    const stretched = headScale(load(), 80, { width: 0.9, depth: 1.15, length: 1.1 });

    it('keeps the two mating surfaces identical at every level, edited and stretched', () => {
      const model = new HeadModel(load());
      const field = new RegionField(model);
      const wide = both(defaultRegions(model), (l) => ({ ...l, v: { ends: [[0, -0.3], [0, 0.3]], straight: true, half: 0.9 } }));
      for (const level of [0, 1, 2]) {
        const [face, cap] = [model.mesh(level), model.cap!.mesh(level)];
        const faceMm = deform(face, extreme, stretched, field.weights(wide, level));
        const capMm = scaled(cap, stretched);
        const corners = (mesh: typeof face, p: Float64Array): Set<string> => {
          const out = new Set<string>();
          mesh.quads.forEach((v, i) => { if (mesh.mate[i >> 2]) out.add([0, 1, 2].map((k) => Math.round(p[v * 3 + k]! * 1e4) + 0).join()); });
          return out;
        };
        const a = corners(face, faceMm);
        const b = corners(cap, capMm);
        expect(b.size).toBe(a.size);
        // Rounding may split a few coordinates that sit on a boundary.
        expect([...b].filter((key) => !a.has(key)).length).toBeLessThan(a.size * 0.01);
      }
    });

    it('closes without overlap and comes off along the opening direction', () => {
      const model = new HeadModel(load());
      const field = new RegionField(model);
      const solid = (positions: Float64Array, triangles: Uint32Array) => {
        const out = new m.Manifold(new m.Mesh({ numProp: 3, vertProperties: new Float32Array(positions), triVerts: triangles }));
        expect(out.status()).toBe('NoError');
        return out;
      };
      const [face, cap] = [model.mesh(1), model.cap!.mesh(1)];
      const shell = solid(deform(face, extreme, stretched, field.weights(defaultRegions(model), 1)), face.triangles);
      const lid = solid(scaled(cap, stretched), cap.triangles);
      const { open } = load().cap!;
      for (const mm of [0, 0.5, 2, 5, 15, 40]) {
        const moved = lid.translate(open.map((x) => x * mm) as [number, number, number]);
        expect(shell.intersect(moved).volume()).toBeLessThan(0.05);
      }
    });

    describe('magnet holes', () => {
      const model = new HeadModel(load());
      const field = new RegionField(model);
      const regions = defaultRegions(model);
      const lengths = { length: 0.8, width: 1.2, depth: 1.1 };
      const parts = (stretch: typeof lengths) => {
        const scale = headScale(model.rig, 80, stretch);
        const [face, cap] = [model.mesh(2), model.cap!.mesh(2)];
        return {
          scale,
          face: { positions: deform(face, extreme, scale, field.weights(regions, 2)), indices: face.triangles },
          cap: { positions: scaled(cap, scale), indices: cap.triangles },
        };
      };
      const exact: Magnets = { enabled: true, radius: 2.5, thickness: 2, gap: 0, floor: 0.5 };
      const cases = [{ length: 1, width: 1, depth: 1 }, lengths, { length: 1.2, width: 0.8, depth: 0.8 }];

      it('sit in an interface that stays flat under edits and stretch', () => {
        for (const stretch of cases) {
          const { scale, face, cap } = parts(stretch);
          expect(interfaceError(model.rig, scale, model.mesh(2).base, face.positions)).toBeLessThan(FLAT_MM / 10);
          expect(interfaceError(model.rig, scale, model.cap!.mesh(2).base, cap.positions)).toBeLessThan(FLAT_MM / 10);
        }
      });

      it('stay round at 5 mm, at right angles to the interface and in line, whatever the proportions', () => {
        for (const stretch of cases) {
          const { scale, face, cap } = parts(stretch);
          const result = cutMagnets(m, model.rig, scale, face, cap, exact);
          magnetFrames(model.rig, scale).forEach(({ center, axis }, magnet) => {
            // Measure the finished meshes: gather the new vertices on the floor of each hole.
            const centers = (['face', 'cap'] as const).map((part) => {
              const p = result[part].positions;
              const rim: [number, number, number][] = [];
              for (let i = 0; i < p.length; i += 3) {
                const d = [0, 1, 2].map((k) => p[i + k]! - center[k]!);
                const along = d.reduce((sum, x, k) => sum + x * axis[k]!, 0) * (part === 'cap' ? 1 : -1);
                const out = Math.hypot(...d.map((x, k) => x - axis[k]! * along * (part === 'cap' ? 1 : -1)));
                if (Math.abs(along - 2.5) < 1e-3 && out < 4) {
                  expect(Math.abs(out * 2 - 5)).toBeLessThan(1e-3);
                  rim.push([p[i]!, p[i + 1]!, p[i + 2]!]);
                }
              }
              expect(rim.length).toBeGreaterThanOrEqual(128);
              return [0, 1, 2].map((k) => rim.reduce((sum, v) => sum + v[k]!, 0) / rim.length);
            });
            // The line between the two floors is the common axis.
            const line = centers[1]!.map((x, k) => x - centers[0]![k]!);
            expect(Math.hypot(...line)).toBeCloseTo(5, 2);
            line.forEach((x, k) => expect(x / 5).toBeCloseTo(axis[k]!, 3));
            expect(magnet).toBeLessThan(2);
          });
        }
      });

      it('remove exactly their own volume, and cutting again gives the same parts', () => {
        const { scale, face, cap } = parts(lengths);
        const volume = (mesh: TriMesh): number =>
          new m.Manifold(new m.Mesh({ numProp: 3, vertProperties: new Float32Array(mesh.positions), triVerts: mesh.indices })).volume();
        const first = cutMagnets(m, model.rig, scale, face, cap, exact);
        const again = cutMagnets(m, model.rig, scale, face, cap, exact);
        const hole = 0.5 * 128 * Math.sin((2 * Math.PI) / 128) * 2.5 ** 2 * 2.5;
        for (const part of ['face', 'cap'] as const) {
          expect(volume({ face, cap }[part]) - volume(first[part])).toBeCloseTo(2 * hole, 0);
          expect(volume(again[part])).toBeCloseTo(volume(first[part]), 6);
        }
      });

      it('follow the face height until the user sets a size', () => {
        const size = (settings: object, height: number): number[] => {
          const { radius, thickness } = magnetSizes({ ...DEFAULT_MAGNETS, ...settings }, height);
          return [radius, thickness];
        };
        expect(size({}, 80)).toEqual([2.5, 2]);
        expect(size({}, 160)).toEqual([5, 4]);
        expect(size({}, 10)).toEqual([0.5, 0.5]);
        expect(size({ radius: 3 }, 160)).toEqual([3, 4]);
      });

      it('report thin walls and holes that break through', () => {
        const { scale, face, cap } = parts({ length: 1, width: 1, depth: 1 });
        const walls = (magnets: Partial<Magnets>): number[] =>
          cutMagnets(m, model.rig, scale, face, cap, { ...exact, ...magnets }).holes.map((h) => h.wallMm);
        const small = walls({ radius: 1, thickness: 1 });
        const normal = walls({});
        small.forEach((w, i) => expect(w).toBeGreaterThan(normal[i]!));
        expect(Math.min(...walls({ radius: 4.3 }))).toBeLessThan(MIN_WALL_MM);
        expect(Math.min(...walls({ thickness: 10 }))).toBe(0);
      });
    });
  });
});
