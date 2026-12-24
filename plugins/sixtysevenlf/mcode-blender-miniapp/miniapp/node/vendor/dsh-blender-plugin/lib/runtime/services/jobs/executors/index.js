import { HeadlessJobExecutor } from './headless.js';
import { RenderJobExecutor } from './render.js';
export class SpawnJobExecutor {
    render;
    headless;
    constructor(opts = {}) {
        this.render = new RenderJobExecutor(opts);
        this.headless = new HeadlessJobExecutor(opts.headlessRun ??
            (() => {
                throw new Error('headless jobs require the shared headlessRun adapter');
            }));
    }
    start(job) {
        return job.kind === 'render' ? this.render.start(job) : this.headless.start(job);
    }
}
export { HeadlessJobExecutor, RenderJobExecutor };
//# sourceMappingURL=index.js.map