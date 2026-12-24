import { createWorker } from './create-worker';
import type { Project } from '../core/project';
import type { HeadCheck } from '../head/check';
import type { RegionSet } from '../head/field';
import type { Magnets } from '../head/magnets';
import type { HeadRig, HeadValues, Stretch } from '../head/rig';
import type { PreviewResult, ProductionResult } from './run';

export type WorkerRequest =
  | { mode: 'preview' | 'production'; project: Project }
  | { mode: 'head'; rig: HeadRig; regions: RegionSet; values: HeadValues; heightMm: number; stretch: Stretch; magnets: Magnets };

export type WorkerReply =
  | { type: 'progress'; labelZh: string; fraction: number }
  | { type: 'preview'; result: PreviewResult }
  | { type: 'production'; result: ProductionResult }
  | { type: 'head'; result: HeadCheck }
  | { type: 'error'; message: string };

/**
 * Start a job and return a cancel function. After cancel, no callback runs,
 * so a late result can never overwrite newer edits.
 */
export function startJob(request: WorkerRequest, onReply: (reply: WorkerReply) => void): () => void {
  const worker = createWorker();
  let active = true;
  const stop = (): void => {
    active = false;
    worker.terminate();
  };
  worker.onmessage = (event: MessageEvent<WorkerReply>) => {
    if (!active) return;
    if (event.data.type !== 'progress') stop();
    onReply(event.data);
  };
  worker.onerror = (event) => {
    if (!active) return;
    stop();
    onReply({ type: 'error', message: event.message || 'worker failed to load' });
  };
  worker.postMessage(request);
  return stop;
}
