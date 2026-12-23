import type { HeadRig } from '../web/src/head/rig';

/**
 * A synthetic closed quad block, 1 unit tall, with a brow-like band of weights
 * on its front (-Y). It stands in for real head models, which are not published.
 */
export function blockRig(n = 6): HeadRig {
  const ids = new Map<string, number>();
  const vertices: number[] = [];
  const quads: number[] = [];
  const at = (x: number, y: number, z: number): number => {
    const key = [x, y, z].join();
    let id = ids.get(key);
    if (id === undefined) {
      id = vertices.length / 3;
      ids.set(key, id);
      vertices.push(x / n - 0.5, y / n - 0.5, z / n);
    }
    return id;
  };
  for (let a = 0; a < n; a++) {
    for (let b = 0; b < n; b++) {
      quads.push(at(a, 0, b), at(a + 1, 0, b), at(a + 1, 0, b + 1), at(a, 0, b + 1));
      quads.push(at(a, n, b), at(a, n, b + 1), at(a + 1, n, b + 1), at(a + 1, n, b));
      quads.push(at(0, a, b), at(0, a, b + 1), at(0, a + 1, b + 1), at(0, a + 1, b));
      quads.push(at(n, a, b), at(n, a + 1, b), at(n, a + 1, b + 1), at(n, a, b + 1));
      quads.push(at(a, b, 0), at(a, b + 1, 0), at(a + 1, b + 1, 0), at(a + 1, b, 0));
      quads.push(at(a, b, n), at(a + 1, b, n), at(a + 1, b + 1, n), at(a, b + 1, n));
    }
  }
  const L: [number, number][] = [];
  const R: [number, number][] = [];
  for (let i = 1; i < n; i++) {
    const v = at(i, 0, n / 2);
    const x = i / n - 0.5;
    if (x >= 0) L.push([v, x === 0 ? 0.5 : 1]);
    if (x <= 0) R.push([v, x === 0 ? 0.5 : 1]);
  }
  return {
    format: 'bjd-head-rig', version: 1, id: 'block', nameZh: '测试方块头', defaultHeightMm: 80,
    vertices, quads, groups: { brow_ridge_L: L, brow_ridge_R: R },
  };
}
