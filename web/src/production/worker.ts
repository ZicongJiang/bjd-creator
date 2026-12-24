import Module from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { checkHead } from '../head/check';
import { runPreview, runProduction } from './run';
import type { WorkerReply, WorkerRequest } from './client';

const post = (reply: WorkerReply, transfer: Transferable[] = []): void => {
  (self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(reply, transfer);
};

/** One worker serves one job. Ending the worker cancels it and frees all WASM memory. */
self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  try {
    const m = await Module({ locateFile: () => wasmUrl });
    m.setup();
    if (request.mode === 'head') {
      const { rig, regions, values, heightMm, stretch, magnets } = request;
      post({ type: 'head', result: checkHead(m, rig, regions, values, heightMm, stretch, magnets) });
    } else if (request.mode === 'preview') {
      post({ type: 'preview', result: runPreview(m, request.project) });
    } else {
      const result = runProduction(m, request.project, (labelZh, fraction) => post({ type: 'progress', labelZh, fraction }));
      post({ type: 'production', result });
    }
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
