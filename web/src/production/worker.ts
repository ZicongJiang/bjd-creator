import Module from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { StructureBuilder } from '../head/build-structure';
import { checkHead } from '../head/check';
import { RegionField } from '../head/field';
import { deform, EXPORT_LEVEL, HeadModel, headScale } from '../head/rig';
import { runPreview, runProduction } from './run';
import type { StructureRequest, WorkerReply, WorkerRequest } from './client';

const post = (reply: WorkerReply, transfer: Transferable[] = []): void => {
  (self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(reply, transfer);
};

let head: { model: HeadModel; field: RegionField; builders: StructureBuilder[] } | null = null;
let waiting: StructureRequest | null = null;
let busy = false;

/** Answer the newest structure request, first with a draft. A newer request replaces whatever has not started. */
async function serveStructure(): Promise<void> {
  if (busy) return;
  busy = true;
  while (waiting) {
    const { key, rig, regions, values, heightMm, stretch, structure } = waiting;
    waiting = null;
    try {
      if (rig) {
        const model = new HeadModel(rig);
        head = { model, field: new RegionField(model), builders: [] };
      }
      const { model, field, builders } = head!;
      const scale = headScale(model.rig, heightMm, stretch);
      for (const level of [1, EXPORT_LEVEL]) {
        if (!builders[level]) {
          // Each builder tracks its own solids, so each gets its own module.
          const m = await Module({ locateFile: () => wasmUrl });
          m.setup();
          builders[level] = new StructureBuilder(m, level);
        }
        const face = deform(model.mesh(level), values, scale, field.weights(regions, level));
        post({ type: 'structure', key, draft: level !== EXPORT_LEVEL, result: builders[level].build(model, face, scale, structure) });
        // Let a newer request in before the slow step.
        await new Promise((resolve) => setTimeout(resolve));
        if (waiting) break;
      }
    } catch (error) {
      post({ type: 'error', key, message: error instanceof Error ? error.message : String(error) });
    }
  }
  busy = false;
}

/** Except for structures, one worker serves one job. Ending it cancels the job and frees all WASM memory. */
self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  if (request.mode === 'structure') {
    // The rig is only sent once, so it must survive when its request is replaced.
    const rig = request.rig ?? waiting?.rig;
    waiting = rig ? { ...request, rig } : request;
    await serveStructure();
    return;
  }
  try {
    const m = await Module({ locateFile: () => wasmUrl });
    m.setup();
    if (request.mode === 'head') {
      const { rig, regions, values, heightMm, stretch } = request;
      post({ type: 'head', result: checkHead(m, rig, regions, values, heightMm, stretch) });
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
