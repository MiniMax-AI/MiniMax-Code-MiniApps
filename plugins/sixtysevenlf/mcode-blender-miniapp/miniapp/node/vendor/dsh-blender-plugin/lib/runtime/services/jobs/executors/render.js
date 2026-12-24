import { SupervisedJobExecutor } from './spawn.js';
export class RenderJobExecutor {
    inner;
    constructor(opts = {}) {
        this.inner = new SupervisedJobExecutor(opts);
    }
    start(job) {
        if (job.kind !== 'render')
            throw new Error('RenderJobExecutor only accepts render jobs');
        return this.inner.start(job);
    }
}
//# sourceMappingURL=render.js.map