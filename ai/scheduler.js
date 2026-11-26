"use strict";
const {performance} = require("perf_hooks");

// One budget for the entire process, shared by every RoboRace room.
class Scheduler {
    constructor({sliceMs = 2, pauseMs = 10} = {}) {
        this.sliceMs = sliceMs;
        this.pauseMs = pauseMs;
        this.queue = [];
        this.timer = null;
        this.metrics = {jobs: 0, cancelled: 0, activeMs: 0, maxSliceMs: 0, queueMs: 0};
    }
    submit(iterator, {valid = () => true, progress = () => {}} = {}) {
        return new Promise((resolve, reject) => {
            this.queue.push({iterator, valid, progress, resolve, reject, queuedAt: performance.now(), started: false});
            this.schedule();
        });
    }
    schedule() {
        if (!this.timer && this.queue.length) this.timer = setTimeout(() => this.tick(), this.pauseMs);
    }
    tick() {
        this.timer = null;
        const start = performance.now();
        while (this.queue.length && performance.now() - start < this.sliceMs) {
            const job = this.queue.shift();
            try {
                if (!job.valid()) { this.metrics.cancelled++; job.iterator.return?.(); job.resolve(null); continue; }
                if (!job.started) { job.started = true; this.metrics.queueMs += performance.now() - job.queuedAt; }
                const result = job.iterator.next();
                if (result.done) { this.metrics.jobs++; job.resolve(result.value); }
                else { if (result.value) job.progress(result.value); this.queue.push(job); }
            } catch (error) { job.reject(error); }
        }
        const elapsed = performance.now() - start;
        this.metrics.activeMs += elapsed;
        this.metrics.maxSliceMs = Math.max(this.metrics.maxSliceMs, elapsed);
        this.schedule();
    }
}
const shared = new Scheduler();
module.exports = {Scheduler, shared};
