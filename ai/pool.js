"use strict";
const {Worker} = require("worker_threads");
const {availableParallelism} = require("os");

class Pool {
    constructor(size = availableParallelism()) {
        if (!Number.isSafeInteger(size) || size < 1) throw new Error("Worker count must be positive");
        this.size = size; this.workers = []; this.queue = []; this.closed = false;
    }
    submit(task, {valid = () => true, progress = () => {}} = {}) {
        if (this.closed) return Promise.reject(new Error("Worker pool is closed"));
        return new Promise((resolve, reject) => { this.queue.push({task, valid, progress, resolve, reject}); this.dispatch(); });
    }
    dispatch() {
        while (this.queue.length) {
            let slot = this.workers.find(s => !s.job);
            if (!slot && this.workers.length < this.size) slot = this.spawn();
            if (!slot) break;
            const job = this.queue.shift();
            if (!job.valid()) { job.resolve(null); continue; }
            slot.job = job;
            slot.cancellation = new SharedArrayBuffer(4);
            slot.worker.ref();
            slot.worker.postMessage({task: job.task, cancellation: slot.cancellation});
        }
    }
    spawn() {
        const slot = {worker: new Worker(require.resolve("./worker")), job: null};
        const fail = error => {
            if (!this.workers.includes(slot)) return;
            slot.job?.reject(error);
            this.workers.splice(this.workers.indexOf(slot), 1);
            slot.worker.terminate();
            if (!this.closed) this.dispatch();
        };
        slot.worker.on("error", fail);
        slot.worker.on("exit", code => { if (!this.closed) fail(new Error(`AI worker exited (${code})`)); });
        slot.worker.on("message", message => {
            const job = slot.job;
            if (!job) return;
            if (Object.hasOwn(message, "progress")) { if (job.valid()) job.progress(message.progress); return; }
            slot.job = null;
            if (message.error) job.reject(new Error(message.error));
            else job.resolve(job.valid() ? message.result : null);
            slot.worker.unref(); this.dispatch();
        });
        slot.worker.unref(); this.workers.push(slot);
        return slot;
    }
    cancelInvalid() {
        for (const slot of this.workers) if (slot.job && !slot.job.valid()) Atomics.store(new Int32Array(slot.cancellation), 0, 1);
    }
    async close() {
        this.closed = true;
        this.queue.splice(0).forEach(job => job.resolve(null));
        await Promise.all(this.workers.map(slot => { slot.job?.resolve(null); return slot.worker.terminate(); }));
        this.workers = [];
    }
}
let localPool;
function configuredPool() {
    const setting = process.env.ROBORACE_AI_WORKERS;
    if (!setting || setting === "0") return null;
    return localPool ||= new Pool(setting === "auto" ? availableParallelism() : Number(setting));
}
module.exports = {Pool, configuredPool};
