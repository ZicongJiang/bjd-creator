import Module, { type ManifoldToplevel } from 'manifold-3d';
import { beforeAll } from 'vitest';
import { createProject, type Fit, type Project } from '../web/src/core/project';
import { runProduction, type ProductionResult } from '../web/src/production/run';
import type { FaultInjection } from '../web/src/production/shell';

let m: ManifoldToplevel;
beforeAll(async () => {
  m = await Module();
  m.setup();
});

export function shell(fit: Partial<Fit> = {}, controls: Record<string, number> = {}): Project {
  const base = createProject('T03-SHELL');
  return { ...base, fit: { ...base.fit, ...fit }, controls: { ...base.controls, ...controls } };
}
export const run = (p: Project, faults?: FaultInjection): ProductionResult => runProduction(m, p, undefined, faults);
export const failed = (r: ProductionResult): string[] => r.report.checks.filter((c) => c.status === 'fail').map((c) => c.id);
