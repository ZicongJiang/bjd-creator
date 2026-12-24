import { createWorker } from './create-worker';
import type { Project } from '../core/project';
import type { HeadCheck } from '../head/check';
import type { RegionSet } from '../head/field';
import type { StructureResult } from '../head/build-structure';
import type { Structure } from '../head/structure';
import type { HeadRig, HeadValues, Stretch } from '../head/rig';
import type { PreviewResult, ProductionResult } from './run';

export type WorkerRequest =
  | { mode: 'preview' | 'production'; project: Project }
  | { mode: 'head'; rig: HeadRig; regions: RegionSet; values: HeadValues; heightMm: number; stretch: Stretch }
  | StructureRequest;

export interface StructureRequest {
  mode: 'structure';
  /** Echoed in the replies. */
  key: string;
  /** Left out when the worker already has it. */
  rig?: HeadRig;
  regions: RegionSet;
  values: HeadValues;
  heightMm: number;
  stretch: Stretch;
  structure: Structure;
}

export type WorkerReply =
  | { type: 'progress'; labelZh: string; fraction: number }
  | { type: 'preview'; result: PreviewResult }
  | { type: 'production'; result: ProductionResult }
  | { type: 'head'; result: HeadCheck }
  /** A draft is a quick, coarser version of the result that follows it. */
  | { type: 'structure'; key: string; draft: boolean; result: StructureResult }
  | { type: 'error'; message: string; key?: string };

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

/** Keeps one worker with its intermediate results. Only the newest request counts. */
export class StructureClient {
  private worker: Worker | null = null;
  private sent: HeadRig | null = null;

  constructor(private readonly onReply: (reply: WorkerReply) => void) {}

  request(rig: HeadRig, request: Omit<StructureRequest, 'mode' | 'rig'>): void {
    if (!this.worker) {
      this.worker = createWorker();
      this.worker.onmessage = (event: MessageEvent<WorkerReply>) => this.onReply(event.data);
      this.worker.onerror = (event) => {
        this.dispose();
        this.onReply({ type: 'error', message: event.message || 'worker failed to load' });
      };
    }
    this.worker.postMessage({ mode: 'structure', ...request, ...(this.sent === rig ? {} : { rig }) } satisfies StructureRequest);
    this.sent = rig;
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.sent = null;
  }
}
