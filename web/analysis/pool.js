import { WorkerPool } from './worker-pool.js';

const analyzerPool = new WorkerPool(new URL('../../src/analysis.js', import.meta.url));

export { analyzerPool };
