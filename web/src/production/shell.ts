import type { CrossSection, Manifold, ManifoldToplevel, Mat4 } from 'manifold-3d';
import type { Project } from '../core/project';

/**
 * T03 test shell. Every size below is a synthetic test value in millimetres,
 * not a doll dimension. Axes: Z up, face toward -Y, cap opens toward +Y.
 */
export const SPEC = {
  halfWidth: 32,
  halfWidthRange: 4,
  halfDepth: 34,
  halfHeight: 38,
  belt: 12,
  wall: 4,
  lipDepth: 4,
  seamGap: 0.1,
  splitTopY: 0,
  splitBottomY: 11,
  eye: { x: 13, xRange: 2, z: 2, holeRadius: 5.5, seatDiameter: 14, lid: 2.5, boss: 3 },
  neck: { y: -6, z: -40, seatDiameter: 20, bossRadius: 14, bossTop: -26, cordRadius: 4 },
  key: { nominalWidth: 6, zLow: 29, zHigh: 35, reach: 10, root: 6, housing: 3 },
} as const;

const QUALITY = 96;
const FAR = 200;

export interface ShellParams {
  halfWidth: number;
  eyeX: number;
  gap: number;
  keyWidth: number;
  eyeDiameter: number;
  neckBallDiameter: number;
  wallMin: number;
}

export interface FaultInjection {
  /** Leave the seat membrane in place so one eye channel stays closed. */
  blockLeftEye?: boolean;
}

export interface Shell {
  params: ShellParams;
  face: Manifold;
  cap: Manifold;
  /** The part of the cap that enters the face: lip and key. */
  insert: Manifold;
  eyes: { left: Manifold; right: Manifold };
  neck: Manifold;
  eyeCenters: { left: [number, number, number]; right: [number, number, number] };
}

export class MissingFitError extends Error {
  constructor(readonly fields: string[]) {
    super(`缺少实测尺寸 ${fields.join('、')}`);
  }
}

export function shellParams(project: Project): ShellParams {
  const { fit, controls } = project;
  const required = ['eyeDiameter', 'neckBallDiameter', 'keyWidth', 'wallMin', 'gapPerSide'] as const;
  const missing = required.filter((field) => fit[field] === null);
  if (missing.length > 0) throw new MissingFitError(missing);
  return {
    halfWidth: SPEC.halfWidth + SPEC.halfWidthRange * (controls.headWidth ?? 0),
    eyeX: SPEC.eye.x + SPEC.eye.xRange * (controls.eyeSpacing ?? 0),
    gap: fit.gapPerSide!,
    keyWidth: fit.keyWidth!,
    eyeDiameter: fit.eyeDiameter!,
    neckBallDiameter: fit.neckBallDiameter!,
    wallMin: fit.wallMin!,
  };
}

/** Seam position along Y at a given height. Face and cap share this one curve. */
export function seamY(z: number): number {
  const t = Math.min(1, Math.max(0, (SPEC.halfHeight - z) / (2 * SPEC.halfHeight)));
  const smooth = t * t * (3 - 2 * t);
  return SPEC.splitTopY + (SPEC.splitBottomY - SPEC.splitTopY) * smooth;
}

export function buildShell(m: ManifoldToplevel, p: ShellParams, faults: FaultInjection = {}): Shell {
  const { Manifold: M, CrossSection: C } = m;
  const { eye, neck, key, belt, wall, lipDepth, seamGap } = SPEC;

  const capsule = (inset: number): Manifold => {
    const half = M.sphere(1, QUALITY).scale([
      p.halfWidth - inset, SPEC.halfDepth - inset, SPEC.halfHeight - inset,
    ]);
    return M.hull([half.translate(0, -belt, 0), half.translate(0, belt, 0)]);
  };
  const outer = capsule(0);
  const inner = capsule(wall);

  // Everything in front of the seam, shifted by dy along the opening direction.
  const inFrontOfSeam = (dy: number): Manifold => {
    const steps = 48;
    const points: [number, number][] = [[-FAR, -FAR], [seamY(-FAR) + dy, -FAR]];
    for (let i = 0; i <= steps; i++) {
      const z = -SPEC.halfHeight + (2 * SPEC.halfHeight * i) / steps;
      points.push([seamY(z) + dy, z]);
    }
    points.push([seamY(FAR) + dy, FAR], [-FAR, FAR]);
    // (u, v, w) -> (w, u, v): the profile lies in YZ and extrudes along X.
    const toYZ: Mat4 = [0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 1];
    return new C([points]).extrude(2 * FAR, 0, 0, 1, true).transform(toYZ);
  };
  // Straight prism along Y, so the lip can slide out without an undercut.
  const alongY = (section: CrossSection): Manifold =>
    section.extrude(2 * FAR, 0, 0, 1, true).rotate(90, 0, 0);
  const cylinderY = (radius: number, x: number, z: number, y0: number, y1: number): Manifold =>
    M.cylinder(y1 - y0, radius, radius, QUALITY).rotate(-90, 0, 0).translate(x, y0, z);
  const box = (x: [number, number], y: [number, number], z: [number, number]): Manifold =>
    M.cube([x[1] - x[0], y[1] - y[0], z[1] - z[0]]).translate(x[0], y[0], z[0]);

  const beltSection = C.circle(1, QUALITY).scale([p.halfWidth, SPEC.halfHeight]);
  const lipSection = beltSection.offset(-wall / 2, 'Round', 2, QUALITY);

  // Eye seats follow the outer surface so the eyelid keeps its thickness.
  const outerX = p.eyeX + eye.holeRadius;
  const surface = 1 - (outerX / p.halfWidth) ** 2 - (eye.z / SPEC.halfHeight) ** 2;
  if (surface <= 0) throw new Error('眼孔超出壳体');
  const seatRadius = eye.seatDiameter / 2;
  const eyeY = -belt - SPEC.halfDepth * Math.sqrt(surface) + eye.lid
    + Math.sqrt(seatRadius ** 2 - eye.holeRadius ** 2);

  const bosses: Manifold[] = [];
  const cuts: Manifold[] = [];
  for (const side of [1, -1]) {
    const x = side * p.eyeX;
    bosses.push(cylinderY(seatRadius + eye.boss, x, eye.z, -FAR, eyeY));
    cuts.push(M.sphere(seatRadius + p.gap, QUALITY).translate(x, eyeY, eye.z));
    cuts.push(cylinderY(seatRadius + p.gap, x, eye.z, eyeY, eyeY + 25));
    if (!(faults.blockLeftEye && side === 1)) cuts.push(cylinderY(eye.holeRadius, x, eye.z, -FAR, eyeY));
  }

  bosses.push(M.cylinder(neck.bossTop - neck.z, neck.bossRadius, neck.bossRadius, QUALITY)
    .translate(0, neck.y, neck.z));
  cuts.push(M.sphere(neck.seatDiameter / 2 + p.gap, QUALITY).translate(0, neck.y, neck.z));
  cuts.push(M.cylinder(FAR, neck.cordRadius, neck.cordRadius, QUALITY)
    .translate(0, neck.y, neck.bossTop + 1 - FAR));

  const slotHalf = key.nominalWidth / 2 + p.gap;
  bosses.push(box(
    [-slotHalf - key.housing, slotHalf + key.housing],
    [-key.reach - seamGap - key.housing, belt],
    [key.zLow - p.gap - key.housing, key.zHigh + 1],
  ));
  cuts.push(box(
    [-slotHalf, slotHalf], [-key.reach - seamGap, belt], [key.zLow - p.gap, key.zHigh + p.gap],
  ));

  const front = inFrontOfSeam(0);
  const wallSolid = outer.subtract(inner);
  const lipRecess = alongY(lipSection).subtract(inFrontOfSeam(-lipDepth - seamGap));
  const face = wallSolid.add(M.union(bosses).intersect(outer))
    .intersect(front)
    .subtract(M.union([...cuts, lipRecess]));

  const lip = alongY(lipSection.offset(-p.gap, 'Round', 2, QUALITY))
    .subtract(inner)
    .subtract(inFrontOfSeam(-lipDepth))
    .intersect(inFrontOfSeam(seamGap + 1));
  const keyBody = box(
    [-p.keyWidth / 2, p.keyWidth / 2], [-key.reach, key.root], [key.zLow, key.zHigh],
  );
  const cap = M.union([wallSolid.subtract(inFrontOfSeam(seamGap)), lip, keyBody]);

  const eyeball = (side: number): Manifold =>
    M.sphere(p.eyeDiameter / 2, QUALITY).translate(side * p.eyeX, eyeY, eye.z);
  // Stand-in for the doll body: neck ball, neck column and a shoulder plate.
  const neckBody = M.union([
    M.sphere(p.neckBallDiameter / 2, QUALITY),
    M.cylinder(25, 6, 6, QUALITY).translate(0, 0, -25),
    M.cylinder(5, 22, 22, QUALITY).translate(0, 0, -30),
  ]).translate(0, neck.y, neck.z);

  return {
    params: p,
    face,
    cap,
    insert: cap.intersect(front),
    eyes: { left: eyeball(1), right: eyeball(-1) },
    neck: neckBody,
    eyeCenters: { left: [p.eyeX, eyeY, eye.z], right: [-p.eyeX, eyeY, eye.z] },
  };
}
