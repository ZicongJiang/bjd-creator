import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Group } from 'three';
import { describe, expect, it } from 'vitest';
import manifest from '../schemas/asset-manifest.json';
import { bakeToProduction } from '../web/src/core/morph';
import { boundsOf, readBinaryStl } from '../web/src/core/stl';
import { cube, loadCube, sizes, webStl } from './morph-helper';

describe('T02 shape keys reach the STL', () => {
  it.each([
    [{}, [20, 20, 20]],
    [{ width: 0.5 }, [22, 20, 20]],
    [{ width: 1 }, [24, 20, 20]],
    [{ width: -1 }, [16, 20, 20]],
    [{ width: 1, frontDepth: 1 }, [24, 22, 20]],
    [{ width: -0.4, frontDepth: -0.5 }, [18.4, 19, 20]],
  ] as [Record<string, number>, number[]][])('%o gives %o mm', async (controls, expected) => {
    const actual = sizes(await webStl(cube(controls)));
    actual.forEach((value, k) => expect(Math.abs(value - expected[k]!)).toBeLessThan(0.01));
  });

  it('moves only the front (-Y) side for frontDepth', async () => {
    const { min, max } = boundsOf(readBinaryStl(await webStl(cube({ frontDepth: 1 }))).positions);
    expect(min[1]).toBeCloseTo(-12, 3);
    expect(max[1]).toBeCloseTo(10, 3);
  });

  it('keeps the cut corner at +X, -Y, +Z, so no axis is swapped or mirrored', async () => {
    const { positions: p } = readBinaryStl(await webStl(cube({})));
    const corners = new Set<string>();
    for (let i = 0; i < p.length; i += 3) {
      const v = [p[i]!, p[i + 1]!, p[i + 2]!];
      if (v.every((c) => Math.abs(Math.abs(c) - 10) < 1e-3)) corners.add(v.map(Math.sign).join());
    }
    expect(corners.size).toBe(7);
    expect(corners.has('1,-1,1')).toBe(false);
  });

  it('writes outward-facing triangles', async () => {
    const { positions: p, indices } = readBinaryStl(await webStl(cube({ width: 0.5 })));
    let volume = 0;
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => Array.from(p.slice(indices[i + k]! * 3, indices[i + k]! * 3 + 3)));
      volume += (a![0]! * (b![1]! * c![2]! - b![2]! * c![1]!) - a![1]! * (b![0]! * c![2]! - b![2]! * c![0]!)
        + a![2]! * (b![0]! * c![1]! - b![1]! * c![0]!)) / 6;
    }
    // 8 mm corner cut removes 8^3 / 6 mm3 before the 1.1x width change.
    expect(volume).toBeCloseTo((8000 - 512 / 6) * 1.1, 1);
  });

  it('ignores the scale the viewer applies for display', async () => {
    const asset = await loadCube();
    const holder = new Group();
    holder.scale.setScalar(1000);
    holder.add(asset.mesh);
    holder.updateMatrixWorld(true);
    const { min, max } = boundsOf(bakeToProduction(asset).positions);
    expect(max[0] - min[0]).toBeCloseTo(20, 3);
  });

  it('ships the GLB recorded in the manifest', () => {
    const digest = createHash('sha256').update(readFileSync('web/public/assets/T02-CUBE.glb')).digest('hex');
    expect(digest).toBe(manifest['T02-CUBE'].glbSha256);
  });
});
