"use strict";
const {parentPort} = require("worker_threads");
const {createGame} = require("../game/headless");
const {plan} = require("./search");
const {simulate} = require("./match");
parentPort.on("message", async ({task, cancellation}) => {
    try {
        let result;
        if (task.kind === "match") result = await simulate(task.options);
        else {
            const game = createGame(); Object.assign(game, task.observation);
            const iterator = plan(game, task.observation, task.options);
            let step;
            do {
                if (Atomics.load(new Int32Array(cancellation), 0)) { iterator.return(); parentPort.postMessage({result: null}); return; }
                step = iterator.next();
                if (!step.done && step.value) parentPort.postMessage({progress: step.value});
            } while (!step.done);
            result = step.value;
        }
        parentPort.postMessage({result});
    } catch (error) { parentPort.postMessage({error: error.stack}); }
});
