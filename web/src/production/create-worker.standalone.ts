import InlineWorker from './worker.ts?worker&inline';

/** A page opened from disk cannot load a worker file, so the code travels inside the page. */
export const createWorker = (): Worker => new InlineWorker();
