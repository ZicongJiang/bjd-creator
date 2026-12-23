import { existsSync, readFileSync } from 'node:fs';
import Module, { type ManifoldToplevel } from 'manifold-3d';
import { beforeAll, describe, expect, it } from 'vitest';
import { createProject, parseProject, productionKey, serializeProject } from '../web/src/core/project';
import { checkHead } from '../web/src/head/check';
import { HEAD_CONTROLS, HeadMesh, parseRig, RigError, writeObj, zeroValues, type HeadRig, type HeadValues } from '../web/src/head/rig';
import { blockRig } from './head-helper';

let m: ManifoldToplevel;
beforeAll(async () => {
  m = await Module();
  m.setup();
});

const set = (id: string, L: number, R = L): HeadValues => ({ ...zeroValues(), [id]: { L, R } });

/** Checks that hold for any rig, synthetic or real. */
function behaves(load: () => HeadRig): void {
  it('returns the original shape at zero', () => {
    const mesh = new HeadMesh(load(), 1);
    expect(mesh.deform(zeroValues(), 80)).toEqual(mesh.base.map((x) => x * 80));
  });

  it('moves each vertex by weight times distance, along one axis only', () => {
    const mesh = new HeadMesh(load(), 1);
    const rest = mesh.deform({}, 80);
    for (const [id, axis, sign] of [['browUp', 2, 1], ['browOut', 0, 1], ['browForward', 1, -1]] as const) {
      const moved = mesh.deform(set(id, 2, 0), 80);
      for (let v = 0; v < mesh.count; v++) {
        for (let k = 0; k < 3; k++) {
          const expected = k === axis ? sign * 2 * mesh.weight('brow_ridge_L', v) : 0;
          expect(Math.abs(moved[v * 3 + k]! - rest[v * 3 + k]! - expected)).toBeLessThan(1e-9);
        }
      }
    }
  });

  it('gives the same fine mesh whether the cage moves before or after subdivision', () => {
    const rig = load();
    const values: HeadValues = { browUp: { L: 1.2, R: -0.4 }, browOut: { L: 0.7, R: 0.3 }, browForward: { L: 2, R: 1 } };
    const height = 80;
    const direct = new HeadMesh(rig, 2).deform(values, height);
    const movedCage = new HeadMesh(rig, 0).deform(values, height);
    const later = new HeadMesh({ ...rig, vertices: Array.from(movedCage) }, 2).deform({}, 1);
    let worst = 0;
    direct.forEach((x, i) => { worst = Math.max(worst, Math.abs(x - later[i]!)); });
    expect(worst).toBeLessThan(1e-9);
  });

  it('stays mirrored when both sides get the same value', () => {
    const mesh = new HeadMesh(load(), 1);
    const values: HeadValues = { browUp: { L: 1, R: 1 }, browOut: { L: 1.5, R: 1.5 }, browForward: { L: -1, R: -1 } };
    const p = mesh.deform(values, 80);
    const key = (x: number, y: number, z: number): string => [x, y, z].map((c) => Math.round(c * 1000) + 0).join();
    const seen = new Set<string>();
    for (let i = 0; i < p.length; i += 3) seen.add(key(p[i]!, p[i + 1]!, p[i + 2]!));
    let missing = 0;
    for (const v of mesh.moving) if (!seen.has(key(-p[v * 3]!, p[v * 3 + 1]!, p[v * 3 + 2]!))) missing++;
    // Rounding can split a coordinate that sits on a boundary.
    expect(missing).toBeLessThan(mesh.moving.length * 0.02);
  });
}

describe('head rig, synthetic block', () => {
  behaves(() => blockRig());

  it('blocks a brow pushed through the back wall', () => {
    expect(checkHead(m, blockRig(), set('browForward', 2), 80).ok).toBe(true);
    const through = checkHead(m, blockRig(), set('browForward', -200), 80);
    expect(through.ok).toBe(false);
    expect(through.crossings).toBeGreaterThan(0);
  });

  it('writes quads and triangles as OBJ', () => {
    const mesh = new HeadMesh(blockRig(), 0);
    const text = writeObj('x', mesh.deform({}, 80), mesh.quads, 4);
    expect(text.match(/^v /gm)).toHaveLength(mesh.count);
    expect(text.match(/^f \d+ \d+ \d+ \d+$/gm)).toHaveLength(mesh.quads.length / 4);
  });

  it.each([
    ['text that is not JSON', 'v 0 0 0'],
    ['null', 'null'],
    ['a missing group', JSON.stringify({ ...blockRig(), groups: {} })],
    ['an index out of range', JSON.stringify({ ...blockRig(), quads: [0, 1, 2, 99999] })],
    ['a weight above 1', JSON.stringify({ ...blockRig(), groups: { brow_ridge_L: [[0, 2]], brow_ridge_R: [[0, 1]] } })],
  ])('rejects %s', (_name, text) => {
    expect(() => parseRig(text)).toThrow(RigError);
  });

  it('saves and restores a head project, and ties the check to the real height', () => {
    const project = { ...createProject('LOCAL-HEAD'), rig: { id: 'block', heightMm: 80 } };
    project.controls.browUp_L = 0.4;
    expect(parseProject(serializeProject(project))).toEqual(project);
    expect(productionKey({ ...project, rig: { id: 'block', heightMm: 70 } })).not.toBe(productionKey(project));
    expect(() => parseProject(serializeProject(createProject('LOCAL-HEAD')))).toThrow('头模信息');
  });
});

/** Runs only where the private model exists. */
const PRIVATE_RIG = 'assets/qinglan_head.rig.json';
describe.skipIf(!existsSync(PRIVATE_RIG))('head rig, local model', () => {
  const load = (): HeadRig => parseRig(readFileSync(PRIVATE_RIG, 'utf8'));
  behaves(load);

  it('keeps every slider safe on its own over its full range', () => {
    for (const { id } of HEAD_CONTROLS) {
      for (const mm of [-2, 2]) expect(checkHead(m, load(), set(id, mm), 80)).toMatchObject({ ok: true });
    }
  });

  it('stops the one extreme combination that folds the skin', () => {
    const low = { L: -2, R: -2 };
    expect(checkHead(m, load(), { browUp: low, browOut: low, browForward: low }, 80).ok).toBe(false);
  });
});
