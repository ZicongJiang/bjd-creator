import type { ManifoldToplevel } from 'manifold-3d';
import { productionKey, type Project } from '../core/project';
import { boundsOf, readBinaryStl, writeBinaryStl, type TriMesh } from '../core/stl';
import {
  checkChannels, checkClearance, checkCollisions, checkMesh, checkMotion, checkReadback,
  checkSize, checkThickness, motions, toMesh, type CheckOutput, type CheckResult,
} from './checks';
import { buildShell, shellParams, type FaultInjection, type Shell } from './shell';

export interface PartMeshes {
  face: TriMesh;
  cap: TriMesh;
  eyeL: TriMesh;
  eyeR: TriMesh;
  neck: TriMesh;
}

export interface ProductionReport {
  schemaVersion: 1;
  status: 'blocked' | 'digital-pass';
  statusZh: string;
  notice: string;
  assetId: string;
  assetVersion: string;
  unit: 'mm';
  axes: string;
  productionKey: string;
  checkedAt: string;
  durationMs: number;
  checks: CheckResult[];
}

export interface ProductionResult {
  report: ProductionReport;
  parts: PartMeshes;
  overlaps: TriMesh[];
  /** Present only when every check passed. */
  stl: { face: Uint8Array<ArrayBuffer>; cap: Uint8Array<ArrayBuffer> } | null;
}

export interface PreviewResult {
  parts: PartMeshes;
  overlaps: TriMesh[];
}

export type Progress = (labelZh: string, fraction: number) => void;

function partMeshes(shell: Shell): PartMeshes {
  return {
    face: toMesh(shell.face), cap: toMesh(shell.cap),
    eyeL: toMesh(shell.eyes.left), eyeR: toMesh(shell.eyes.right), neck: toMesh(shell.neck),
  };
}

/** Real geometry and static overlaps only, fast enough to follow a slider. */
export function runPreview(m: ManifoldToplevel, project: Project): PreviewResult {
  const shell = buildShell(m, shellParams(project));
  return { parts: partMeshes(shell), overlaps: checkCollisions(shell).overlaps };
}

export function runProduction(
  m: ManifoldToplevel, project: Project, progress: Progress = () => {}, faults: FaultInjection = {},
): ProductionResult {
  const started = performance.now();
  progress('生成面壳和后盖', 0);
  const shell = buildShell(m, shellParams(project), faults);
  const checks: CheckResult[] = [];
  const overlaps: TriMesh[] = [];
  const collect = (out: CheckOutput): void => {
    checks.push(...out.results);
    overlaps.push(...out.overlaps);
  };

  progress('检查实体、孔道和尺寸', 0.1);
  checks.push(...checkMesh(shell));
  collect(checkChannels(m, shell));
  checks.push(...checkSize(shell));
  progress('检查静态碰撞和间隙', 0.15);
  collect(checkCollisions(shell));
  checks.push(...checkClearance(shell));

  const paths = motions(shell);
  paths.forEach((motion, i) => {
    collect(checkMotion(motion, (done, total) => {
      progress(`检查${motion.labelZh}`, 0.2 + (0.5 * (i + done / total)) / paths.length);
    }));
  });

  progress('抽样测量壁厚', 0.7);
  checks.push(checkThickness('face', '面壳壁厚', shell.face, shell.params.wallMin));
  progress('抽样测量壁厚', 0.85);
  checks.push(checkThickness('cap', '后盖壁厚', shell.cap, shell.params.wallMin));

  progress('写出 STL 并回读', 0.95);
  const parts = partMeshes(shell);
  const stl = {
    face: writeBinaryStl(parts.face, `${project.assetId} face`),
    cap: writeBinaryStl(parts.cap, `${project.assetId} cap`),
  };
  for (const [id, labelZh] of [['face', '面壳 STL 回读'], ['cap', '后盖 STL 回读']] as const) {
    const read = readBinaryStl(stl[id]);
    checks.push(checkReadback(m, id, labelZh, shell[id], read, boundsOf(read.positions)));
  }

  const passed = checks.every((check) => check.status === 'pass');
  progress('完成', 1);
  return {
    report: {
      schemaVersion: 1,
      status: passed ? 'digital-pass' : 'blocked',
      statusZh: passed ? '数字检查通过，待试装' : '存在阻断项',
      notice: '合成几何测试件，不是头模。尺寸为测试值，未经实物验证。',
      assetId: project.assetId,
      assetVersion: project.assetVersion,
      unit: 'mm',
      axes: 'Z up, face -Y, cap opens +Y',
      productionKey: productionKey(project),
      checkedAt: new Date().toISOString(),
      durationMs: Math.round(performance.now() - started),
      checks,
    },
    parts,
    overlaps,
    stl: passed ? stl : null,
  };
}
