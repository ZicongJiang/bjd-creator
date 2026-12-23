import type { Manifold, ManifoldToplevel, Vec3 } from 'manifold-3d';
import type { Bounds, TriMesh } from '../core/stl';
import { SPEC, type Shell } from './shell';

export type CheckStatus = 'pass' | 'fail';

export interface CheckResult {
  id: string;
  group: 'mesh' | 'size' | 'collision' | 'clearance' | 'motion' | 'thickness' | 'readback';
  labelZh: string;
  status: CheckStatus;
  measured: string;
  required: string;
  detailZh?: string;
  /** Where to look, in millimetres. */
  at?: Vec3;
}

export interface CheckOutput {
  results: CheckResult[];
  /** Overlap volumes to paint in the viewer. */
  overlaps: TriMesh[];
}

/** Numerical tolerances of the calculation. These are not print tolerances. */
const VOLUME_EPS = 1e-4;
const GAP_EPS = 0.01;
const SIZE_EPS = 0.05;
const GAP_SEARCH = 3;

const mm = (value: number): string => `${value.toFixed(3)} mm`;
const mm3 = (value: number): string => `${value.toFixed(3)} mm³`;

export function toMesh(solid: Manifold): TriMesh {
  const mesh = solid.getMesh64();
  const { numProp, vertProperties } = mesh;
  const positions = new Float64Array((vertProperties.length / numProp) * 3);
  for (let i = 0; i < positions.length / 3; i++) {
    for (let k = 0; k < 3; k++) positions[i * 3 + k] = vertProperties[i * numProp + k]!;
  }
  return { positions, indices: new Uint32Array(mesh.triVerts) };
}

function centerOf(solid: Manifold): Vec3 {
  const { min, max } = solid.boundingBox();
  return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
}

export function checkMesh(shell: Shell): CheckResult[] {
  const parts: [string, string, Manifold, number][] = [
    // Two eye channels and one cord channel give the face shell genus 3.
    ['mesh.face', '面壳实体', shell.face, 3],
    ['mesh.cap', '后盖实体', shell.cap, 0],
  ];
  return parts.map(([id, labelZh, solid, genus]) => {
    const status = solid.status();
    const pieces = solid.decompose().length;
    const ok = status === 'NoError' && pieces === 1 && solid.genus() === genus && solid.volume() > 0;
    return {
      id, labelZh, group: 'mesh', status: ok ? 'pass' : 'fail',
      measured: `${status}，${pieces} 个连通体，${solid.genus()} 个贯通孔`,
      required: `封闭，1 个连通体，${genus} 个贯通孔`,
    };
  });
}

export function checkChannels(m: ManifoldToplevel, shell: Shell): CheckOutput {
  const out: CheckOutput = { results: [], overlaps: [] };
  const pin = (radius: number, length: number): Manifold => m.Manifold.cylinder(length, radius, radius, 48);
  const eyePin = SPEC.eye.holeRadius - 0.1;
  const cordPin = SPEC.neck.cordRadius - 0.1;
  const probes: [string, string, Manifold, number][] = (['left', 'right'] as const).map((side) => {
    const [x, y, z] = shell.eyeCenters[side];
    return [
      `channel.eye.${side}`, side === 'left' ? '左眼孔畅通' : '右眼孔畅通',
      pin(eyePin, y + 80).rotate(-90, 0, 0).translate(x, -80, z), eyePin,
    ];
  });
  probes.push([
    'channel.cord', '筋线孔畅通',
    pin(cordPin, 60).translate(0, SPEC.neck.y, -70), cordPin,
  ]);
  for (const [id, labelZh, probe, radius] of probes) {
    const hit = shell.face.intersect(probe);
    const volume = hit.volume();
    const ok = volume <= VOLUME_EPS;
    out.results.push({
      id, labelZh, group: 'mesh', status: ok ? 'pass' : 'fail',
      measured: `阻挡体积 ${mm3(volume)}`, required: `直径 ${(radius * 2).toFixed(1)} mm 探针可通过`,
      ...(ok ? {} : { at: centerOf(hit) }),
    });
    if (!ok) out.overlaps.push(toMesh(hit));
  }
  return out;
}

export function checkSize(shell: Shell): CheckResult[] {
  const face = shell.face.boundingBox();
  const cap = shell.cap.boundingBox();
  const axes: [string, string, number, number][] = [
    ['size.width', '总宽', 0, 2 * shell.params.halfWidth],
    ['size.depth', '总深', 1, 2 * (SPEC.halfDepth + SPEC.belt)],
    ['size.height', '总高', 2, 2 * SPEC.halfHeight],
  ];
  return axes.map(([id, labelZh, axis, target]) => {
    const size = Math.max(face.max[axis]!, cap.max[axis]!) - Math.min(face.min[axis]!, cap.min[axis]!);
    return {
      id, labelZh, group: 'size', status: Math.abs(size - target) <= SIZE_EPS ? 'pass' : 'fail',
      measured: mm(size), required: `${mm(target)} ± ${SIZE_EPS}`,
    };
  });
}

/** Any solid overlap between two parts at rest means they pass through each other. */
export function checkCollisions(shell: Shell): CheckOutput {
  const { face, cap, eyes, neck } = shell;
  const pairs: [string, string, Manifold, Manifold][] = [
    ['face-cap', '面壳 × 后盖', face, cap],
    ['face-eyeL', '面壳 × 左眼珠', face, eyes.left],
    ['face-eyeR', '面壳 × 右眼珠', face, eyes.right],
    ['cap-eyeL', '后盖 × 左眼珠', cap, eyes.left],
    ['cap-eyeR', '后盖 × 右眼珠', cap, eyes.right],
    ['eyeL-eyeR', '左眼珠 × 右眼珠', eyes.left, eyes.right],
    ['face-neck', '面壳 × 颈部', face, neck],
    ['cap-neck', '后盖 × 颈部', cap, neck],
    ['eyeL-neck', '左眼珠 × 颈部', eyes.left, neck],
    ['eyeR-neck', '右眼珠 × 颈部', eyes.right, neck],
  ];
  const out: CheckOutput = { results: [], overlaps: [] };
  for (const [id, labelZh, a, b] of pairs) {
    const hit = a.intersect(b);
    const volume = hit.volume();
    const ok = volume <= VOLUME_EPS;
    out.results.push({
      id: `collision.${id}`, labelZh, group: 'collision', status: ok ? 'pass' : 'fail',
      measured: `重叠 ${mm3(volume)}`, required: '重叠 0',
      ...(ok ? {} : { at: centerOf(hit) }),
    });
    if (!ok) out.overlaps.push(toMesh(hit));
  }
  return out;
}

export function checkClearance(shell: Shell): CheckResult[] {
  const { face, insert, eyes, neck, params } = shell;
  const rows: [string, string, Manifold, Manifold, number][] = [
    ['seam', '接缝间隙', face, insert, Math.min(SPEC.seamGap, params.gap)],
    // Sliding out 0.5 mm opens every axial gap, so only the side gap is left.
    ['key', '止口与定位键单边间隙', face, insert.translate(0, 0.5, 0), params.gap],
    ['eyeL', '左眼珠单边间隙', face, eyes.left, params.gap],
    ['eyeR', '右眼珠单边间隙', face, eyes.right, params.gap],
    ['neck', '颈球单边间隙', face, neck, params.gap],
  ];
  return rows.map(([id, labelZh, a, b, required]) => {
    const gap = a.minGap(b, GAP_SEARCH);
    return {
      id: `clearance.${id}`, labelZh, group: 'clearance',
      status: gap >= required - GAP_EPS ? 'pass' : 'fail',
      measured: gap >= GAP_SEARCH ? `≥ ${mm(GAP_SEARCH)}` : mm(gap), required: `≥ ${mm(required)}`,
    };
  });
}

interface Motion {
  id: string;
  labelZh: string;
  requiredZh: string;
  steps: { labelZh: string; moving: Manifold; fixed: Manifold[] }[];
}

export function motions(shell: Shell): Motion[] {
  const { face, cap, eyes, neck } = shell;
  const travel = (length: number): number[] => {
    const values: number[] = [];
    for (let d = 0; d <= length; d += d < 14 ? 0.5 : 2) values.push(d);
    return values;
  };
  const poses: { labelZh: string; moving: Manifold; fixed: Manifold[] }[] = [];
  const c = SPEC.neck;
  for (const pitch of [-15, -10, -5, 0, 5, 10, 15]) {
    for (const yaw of [-30, -15, 0, 15, 30]) {
      for (const roll of [-10, 0, 10]) {
        poses.push({
          labelZh: `俯仰 ${pitch}°，转头 ${yaw}°，侧倾 ${roll}°`,
          // Turning the head on the ball equals turning the body the other way.
          moving: neck.translate(0, -c.y, -c.z).rotate(pitch, roll, yaw).translate(0, c.y, c.z),
          fixed: [face, cap],
        });
      }
    }
  }
  return [
    ...(['left', 'right'] as const).map((side) => ({
      id: `motion.eye.${side}`,
      labelZh: side === 'left' ? '左眼珠从后方装入' : '右眼珠从后方装入',
      requiredZh: '沿 Y 轴全程无碰撞',
      steps: travel(30).reverse().map((d) => ({
        labelZh: `距到位 ${d} mm`,
        moving: eyes[side].translate(0, d, 0),
        fixed: [face, eyes[side === 'left' ? 'right' : 'left']],
      })),
    })),
    {
      id: 'motion.cap',
      labelZh: '后盖向后拆下',
      requiredZh: '沿 Y 轴全程无碰撞',
      steps: travel(40).map((d) => ({
        labelZh: `后移 ${d} mm`,
        moving: cap.translate(0, d, 0),
        fixed: [face, eyes.left, eyes.right, neck],
      })),
    },
    {
      id: 'motion.head',
      labelZh: '头部活动',
      requiredZh: '俯仰 ±15°，转头 ±30°，侧倾 ±10° 无碰撞',
      steps: poses,
    },
  ];
}

export function checkMotion(motion: Motion, onStep: (done: number, total: number) => void): CheckOutput {
  const total = motion.steps.length;
  for (let i = 0; i < total; i++) {
    const step = motion.steps[i]!;
    for (const fixed of step.fixed) {
      const hit = fixed.intersect(step.moving);
      const volume = hit.volume();
      if (volume > VOLUME_EPS) {
        return {
          results: [{
            id: motion.id, labelZh: motion.labelZh, group: 'motion', status: 'fail',
            measured: `${step.labelZh}时重叠 ${mm3(volume)}`, required: motion.requiredZh, at: centerOf(hit),
          }],
          overlaps: [toMesh(hit)],
        };
      }
    }
    onStep(i + 1, total);
  }
  return {
    results: [{
      id: motion.id, labelZh: motion.labelZh, group: 'motion', status: 'pass',
      measured: `${total} 个位置无重叠`, required: motion.requiredZh,
    }],
    overlaps: [],
  };
}

/**
 * Cast rays inward from about one sample per square millimetre of surface.
 * A ray that starts beside an edge leaves through the neighbouring side face.
 * That is a corner, not a wall, so only exits within 45 degrees of the ray count.
 */
export function measureThickness(solid: Manifold): { thickness: number; at: Vec3; samples: number } {
  const { positions: p, indices } = toMesh(solid);
  let best = { thickness: Infinity, at: [0, 0, 0] as Vec3 };
  let samples = 0;
  const reach = 60;
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t]! * 3, indices[t + 1]! * 3, indices[t + 2]! * 3];
    const u = [0, 1, 2].map((k) => p[b + k]! - p[a + k]!);
    const v = [0, 1, 2].map((k) => p[c + k]! - p[a + k]!);
    const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    const twiceArea = Math.hypot(...n);
    if (twiceArea < 1e-3) continue; // slivers have no reliable normal
    const d = n.map((value) => -value / twiceArea) as Vec3;
    const count = Math.min(200, Math.max(1, Math.round(twiceArea / 2)));
    for (let i = 0; i < count; i++) {
      // Deterministic low-discrepancy points, starting at the centroid.
      let r = (1 / 3 + i * 0.7548776662466927) % 1;
      let s = (1 / 3 + i * 0.5698402909980532) % 1;
      if (r + s > 1) { r = 1 - r; s = 1 - s; }
      const o = [0, 1, 2].map((k) => p[a + k]! + r * u[k]! + s * v[k]!) as Vec3;
      const start = o.map((value, k) => value + d[k]! * 1e-4) as Vec3;
      const end = o.map((value, k) => value + d[k]! * reach) as Vec3;
      const hit = solid.rayCast(start, end)[0];
      samples++;
      if (!hit) continue;
      const facing = hit.normal[0] * d[0] + hit.normal[1] * d[1] + hit.normal[2] * d[2];
      if (facing < Math.SQRT1_2) continue;
      const thickness = Math.hypot(...hit.position.map((value, k) => value - o[k]!));
      if (thickness < best.thickness) best = { thickness, at: o };
    }
  }
  return { ...best, samples };
}

export function checkThickness(id: string, labelZh: string, solid: Manifold, wallMin: number): CheckResult {
  const { thickness, at, samples } = measureThickness(solid);
  return {
    id: `thickness.${id}`, labelZh, group: 'thickness', status: thickness >= wallMin ? 'pass' : 'fail',
    measured: `最薄 ${mm(thickness)}（${samples} 点抽样）`, required: `≥ ${mm(wallMin)}`, at,
  };
}

/** Rebuild the solid from exported STL bytes and compare it with the source. */
export function checkReadback(
  m: ManifoldToplevel, id: string, labelZh: string, source: Manifold, read: TriMesh, bounds: Bounds,
): CheckResult {
  const mesh = new m.Mesh({
    numProp: 3, vertProperties: new Float32Array(read.positions), triVerts: read.indices,
  });
  let measured = '无法重建封闭实体';
  let ok = false;
  try {
    const back = new m.Manifold(mesh);
    const drift = Math.abs(back.volume() - source.volume()) / source.volume();
    const box = source.boundingBox();
    const shift = Math.max(...[0, 1, 2].flatMap((k) => [
      Math.abs(box.min[k]! - bounds.min[k]!), Math.abs(box.max[k]! - bounds.max[k]!),
    ]));
    ok = back.status() === 'NoError' && back.decompose().length === 1
      && back.genus() === source.genus() && drift < 1e-4 && shift < 1e-3;
    measured = `${back.status()}，体积偏差 ${(drift * 100).toFixed(4)}%，边界偏差 ${mm(shift)}`;
  } catch (error) {
    measured = `无法重建封闭实体：${error instanceof Error ? error.message : String(error)}`;
  }
  return {
    id: `readback.${id}`, labelZh, group: 'readback', status: ok ? 'pass' : 'fail',
    measured, required: '封闭，体积偏差 < 0.01%，边界偏差 < 0.001 mm',
  };
}

