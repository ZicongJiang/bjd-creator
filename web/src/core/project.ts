import Ajv from 'ajv';
import type { RegionSet } from '../head/field';
import type { MagnetSettings } from '../head/magnets';
import type { Stretch } from '../head/rig';
import schema from '../../../schemas/project.schema.json';
import assetsJson from '../../../schemas/assets.json';

export interface ControlSpec {
  labelZh: string;
  min: number;
  max: number;
  pos?: string;
  neg?: string;
}

export interface AssetSpec {
  version: string;
  kind: 'fixture' | 'local' | 'head';
  available: boolean;
  nameZh: string;
  reasonZh?: string;
  engine: 'morph' | 'solid' | 'cage';
  mouthMode: 'sculpted' | 'none';
  template: string | null;
  glb: string | null;
  controls: Record<string, ControlSpec>;
}

export type AssetId = keyof typeof assetsJson;

export interface Fit {
  eyeDiameter: number | null;
  neckProfile: string | null;
  neckBallDiameter: number | null;
  keyWidth: number | null;
  wallMin: number | null;
  gapPerSide: number | null;
}

export interface Project {
  schemaVersion: 1;
  assetId: AssetId;
  assetVersion: string;
  eyeMode: 'open';
  mouthMode: 'sculpted' | 'none';
  profileId: string | null;
  unit: 'mm';
  controls: Record<string, number>;
  symmetry: boolean;
  fit: Fit;
  /** Set only for LOCAL-HEAD. */
  rig?: { id: string; heightMm: number; regions?: RegionSet; stretch?: Stretch; magnets?: MagnetSettings };
  view: {
    camera: 'front' | 'side' | 'back' | 'three-quarter';
    projection: 'ortho' | 'perspective';
  };
}

export const ASSETS = assetsJson as unknown as Record<AssetId, AssetSpec>;

const EMPTY_FIT: Fit = {
  eyeDiameter: null,
  neckProfile: null,
  neckBallDiameter: null,
  keyWidth: null,
  wallMin: null,
  gapPerSide: null,
};

/** Values for the synthetic T03 shell only. They are not print tolerances. */
export const SHELL_TEST_FIT: Fit = {
  eyeDiameter: 14,
  neckProfile: 'TEST-BALL',
  neckBallDiameter: 20,
  keyWidth: 6,
  wallMin: 1.5,
  gapPerSide: 0.15,
};

export function createProject(assetId: AssetId): Project {
  const asset = ASSETS[assetId];
  return {
    schemaVersion: 1,
    assetId,
    assetVersion: asset.version,
    eyeMode: 'open',
    mouthMode: asset.mouthMode,
    profileId: assetId === 'T03-SHELL' ? 'TEST-PROFILE' : null,
    unit: 'mm',
    controls: Object.fromEntries(Object.keys(asset.controls).map((k) => [k, 0])),
    symmetry: true,
    fit: assetId === 'T03-SHELL' ? { ...SHELL_TEST_FIT } : { ...EMPTY_FIT },
    view: { camera: 'three-quarter', projection: 'ortho' },
  };
}

export class ProjectError extends Error {}

const validateSchema = new Ajv({ allErrors: true, strict: true, allowUnionTypes: true }).compile(schema);

const MAX_PROJECT_BYTES = 256 * 1024;

/** Parse untrusted text. Throws ProjectError and never returns a partial project. */
export function parseProject(text: string): Project {
  if (text.length > MAX_PROJECT_BYTES) throw new ProjectError('工程文件过大');
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ProjectError('不是有效的 JSON 文件');
  }
  if (!validateSchema(data)) {
    const detail = (validateSchema.errors ?? [])
      .slice(0, 3)
      .map((e) => `${e.instancePath || '/'} ${e.message}`)
      .join('；');
    throw new ProjectError(`工程字段不合法：${detail}`);
  }
  const project = data as unknown as Project;
  const asset = ASSETS[project.assetId];
  if (!asset.available) throw new ProjectError(`${project.assetId} 尚未开放：${asset.reasonZh ?? ''}`);
  if (project.assetVersion !== asset.version) {
    throw new ProjectError(
      `资产版本不匹配：工程需要 ${project.assetId} ${project.assetVersion}，当前为 ${asset.version}`,
    );
  }
  if ((asset.engine === 'cage') !== (project.rig !== undefined)) throw new ProjectError('工程的头模信息不完整');
  if (project.mouthMode !== asset.mouthMode) throw new ProjectError(`${project.assetId} 的嘴部模式不匹配`);
  for (const [name, value] of Object.entries(project.controls)) {
    const spec = Object.hasOwn(asset.controls, name) ? asset.controls[name] : undefined;
    if (!spec) throw new ProjectError(`${project.assetId} 不支持参数 ${name}`);
    if (value < spec.min || value > spec.max) throw new ProjectError(`参数 ${name} 超出范围`);
  }
  const controls = Object.fromEntries(
    Object.keys(asset.controls).map((k) => [k, project.controls[k] ?? 0]),
  );
  return { ...project, controls };
}

export function serializeProject(project: Project): string {
  return `${JSON.stringify(project, null, 2)}\n`;
}

/** Only fields that change printed geometry. View and camera are left out on purpose. */
export function productionKey(project: Project): string {
  const { assetId, assetVersion, eyeMode, mouthMode, profileId, controls, fit, rig } = project;
  const sorted = Object.fromEntries(Object.entries(controls).sort(([a], [b]) => (a < b ? -1 : 1)));
  return JSON.stringify({ assetId, assetVersion, eyeMode, mouthMode, profileId, controls: sorted, fit, rig });
}

/** Split each signed control into its positive and negative shape-key weights. */
export function morphWeights(project: Project): Record<string, number> {
  const weights: Record<string, number> = {};
  for (const [name, spec] of Object.entries(ASSETS[project.assetId].controls)) {
    const value = project.controls[name] ?? 0;
    if (spec.pos) weights[spec.pos] = Math.max(value, 0);
    if (spec.neg) weights[spec.neg] = Math.max(-value, 0);
  }
  return weights;
}
