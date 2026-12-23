import Module from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import type { Project } from '../core/project';
import { runPreview, runProduction } from './run';
import type { WorkerReply, WorkerRequest } from './client';

const post = (reply: WorkerReply, transfer: Transferable[] = []): void => {
  (self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(reply, transfer);
};

/** One worker serves one job. Ending the worker cancels it and frees all WASM memory. */
self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const { mode, project }: { mode: string; project: Project } = event.data;
  try {
    const m = await Module({ locateFile: () => wasmUrl });
    m.setup();
    if (mode === 'preview') {
      post({ type: 'preview', result: runPreview(m, project) });
    } else {
      const result = runProduction(m, project, (labelZh, fraction) => post({ type: 'progress', labelZh, fraction }));
      post({ type: 'production', result });
    }
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
