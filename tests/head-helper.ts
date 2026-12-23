import type { HeadRig } from '../web/src/head/rig';

/**
 * A synthetic closed quad block, 1 unit tall, with a brow region on its front (-Y)
 * and a locked back wall. Its simple shape makes faults easy to provoke.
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
  const locked = Array.from({ length: vertices.length / 3 }, (_, v) => v).filter((v) => vertices[v * 3 + 1]! === 0.5);
  // Front quad right of the middle, halfway up.
  const corner = at(n / 2 + 1, 0, n / 2);
  const front = quads.findIndex((v, i) => i % 4 === 0 && v === corner && quads[i + 1] === at(n / 2 + 2, 0, n / 2)) / 4;
  return {
    format: 'bjd-head-rig', version: 2, id: 'block', nameZh: '测试方块头', defaultHeightMm: 80,
    vertices, quads, locked, guard: 0.05,
    regions: {
      brow_ridge: {
        center: [front, 0.25, 0.5],
        h: { ends: [[-0.18, 0], [0.18, -0.03]], straight: false, half: 0.6 },
        v: { ends: [[0, -0.15], [0, 0.18]], straight: true, half: 0.5 },
      },
    },
  };
}
