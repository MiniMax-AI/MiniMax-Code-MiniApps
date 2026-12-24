export class HeadlessJobExecutor {
    run;
    constructor(run) {
        this.run = run;
    }
    start(job) {
        if (job.kind !== 'headless')
            throw new Error('HeadlessJobExecutor only accepts headless jobs');
        return this.run(job);
    }
}
//# sourceMappingURL=headless.js.map