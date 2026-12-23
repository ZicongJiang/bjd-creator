import { readFileSync } from 'node:fs';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { applyWeights, bakeToProduction, readMorphAsset, type MorphAsset } from '../web/src/core/morph';
import { createProject, morphWeights, type Project } from '../web/src/core/project';
import { boundsOf, readBinaryStl, writeBinaryStl } from '../web/src/core/stl';

export function cube(controls: Record<string, number>): Project {
  const base = createProject('T02-CUBE');
  return { ...base, controls: { ...base.controls, ...controls } };
}

export async function loadCube(): Promise<MorphAsset> {
  const file = readFileSync('web/public/assets/T02-CUBE.glb');
  const gltf = await new GLTFLoader().parseAsync(new Uint8Array(file).buffer, '');
  return readMorphAsset(gltf.scene, Object.keys(morphWeights(cube({}))));
}

/** The same path the page takes: GLB, weights, bake, STL bytes. */
export async function webStl(project: Project): Promise<Uint8Array> {
  const asset = await loadCube();
  applyWeights(asset.mesh, morphWeights(project));
  return writeBinaryStl(bakeToProduction(asset), project.assetId);
}

export function sizes(stl: Uint8Array): number[] {
  const { min, max } = boundsOf(readBinaryStl(stl).positions);
  return [0, 1, 2].map((k) => max[k]! - min[k]!);
}

/** Largest distance from any vertex in one set to its nearest vertex in the other. */
export function vertexDistance(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const oneWay = (from: ArrayLike<number>, to: ArrayLike<number>): number => {
    let worst = 0;
    for (let i = 0; i < from.length; i += 3) {
      let best = Infinity;
      for (let j = 0; j < to.length; j += 3) {
        best = Math.min(best, Math.hypot(from[i]! - to[j]!, from[i + 1]! - to[j + 1]!, from[i + 2]! - to[j + 2]!));
      }
      worst = Math.max(worst, best);
    }
    return worst;
  };
  return Math.max(oneWay(a, b), oneWay(b, a));
}
