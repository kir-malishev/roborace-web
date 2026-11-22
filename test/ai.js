"use strict";
const assert = require("assert");
const {createGame} = require("../game/headless");
const Field = require("../public/field-format");
const {makeGame} = require("./game-fixture");
const Search = require("../ai/search"), Sim = require("../ai/simulation");
const {complete} = require("../ai/match");
const {Scheduler} = require("../ai/scheduler");
const {Pool} = require("../ai/pool");
const Priorities = require("../ai/priorities");
const {simulateRegister} = require("../game/rules");

const clone = value => JSON.parse(JSON.stringify(value));
function scene() {
    const g = makeGame(undefined, 2);
    g.simulationOnly = true;
    g.room.phase = "programming"; g.room.round = 1;
    g.room.gameOptions.lastPlayerSeconds = null;
    g.room.course = {...g.room.course, customFeatures: {...Field.emptyGeometry(),
        pits: ["5,3"], walls: ["4,4,north"], conveyors: {"3,4": "east", "4,4": "south"},
        express: ["3,4"], conveyorConnections: ["3,4|4,4"], gears: {"4,5": -1},
        pushers: [{x: 5, y: 5, direction: "east", active: [1, 3, 5]}],
        lasers: [{x: 0, y: 6, direction: "east", count: 2}], repairs: ["6,5"]}};
    g.room.flags = [{x: 7, y: 5, number: 1}, {x: 8, y: 8, number: 2}];
    Object.assign(g.getRobot("runner"), {x: 3, y: 5, direction: "north"});
    Object.assign(g.getRobot("parked-1"), {x: 7, y: 6, direction: "west"});
    for (const id of g.room.playerSlots) {
        Object.assign(g.players[id], {hand: g.fullDeck().filter((c, i) => [1, 4, 18, 22, 30, 36, 42, 60, 80].includes(i)),
            poweredDown: false, locked: false, selected: Array(5).fill(null)});
    }
    return g;
}

function outcome(g) {
    return {robots: g.room.robots, phase: g.room.phase, winner: g.room.winnerId,
        stats: Object.fromEntries(Object.entries(g.players).map(([id, p]) => [id, [p.damage, p.lives, p.checkpoints, p.finished || false]]))};
}

function freeze(value) {
    if (value && typeof value === "object" && !Object.isFrozen(value)) {
        Object.values(value).forEach(freeze); Object.freeze(value);
    }
    return value;
}

(async () => {
    for (const level of Object.keys(Search.PROFILES)) {
        const g = scene(), before = clone(g.getSnapshot()), obs = Sim.observation(g, "runner");
        const result = complete(Search.plan(g, obs, {level, decisionSeed: "legal"}));
        assert(Search.legalProgram(g.players.runner, result.program));
        assert.deepStrictEqual(clone(g.getSnapshot()), before, "planning mutated the live room");
        let state = obs;
        for (let i = 0; i < 5; i++) state = Sim.transition(g, state, {runner: g.cardById(g.players.runner, result.program[i])}, i + 1, "runner");
        assert(!state.room.robots[0].destroyed, `${level} chose a certain fall with safe programs available`);
    }

    // Compare branch execution with a fully independent deep-cloned reference.
    // Frozen parents also detect writes through accidentally shared nested data.
    for (const kind of ["field", "powered-down", "fall", "flag"]) {
        const g = scene(), p = g.players.runner;
        if (kind === "powered-down") {
            p.poweredDown = true; p.damage = 5;
            g.room.course.customFeatures = {...Field.emptyGeometry(), lasers: [{x: 0, y: 5, direction: "east", count: 2}]};
        }
        if (kind === "fall") Object.assign(g.getRobot("runner"), {x: 5, y: 2, direction: "south"});
        if (kind === "flag") {
            Object.assign(g.getRobot("runner"), {x: 7, y: 5}); p.checkpointAvailable = 1;
        }
        let state = Sim.observation(g, "runner");
        if (kind === "powered-down") { state.discard = state.deck; state.deck = []; }
        for (let register = 1; register <= 5; register++) {
            freeze(state);
            const before = structuredClone(state);
            const type = kind === "flag" && register === 1 ? "left" : ["move1", "right", "move2", "left", "backup"][register - 1];
            const card = g.fullDeck().find(c => c.type === type);
            const programs = {runner: card, "parked-1": g.fullDeck().find(c => c.type === "left")};
            const reference = Sim.sandbox(g, state);
            Object.assign(reference, structuredClone(Sim.capture(reference)));
            simulateRegister(reference, programs, register);
            const next = Sim.transition(g, state, programs, register);
            assert.deepStrictEqual(next, Sim.capture(reference), `${kind}: copying changed register ${register}`);
            assert.deepStrictEqual(state, before, `${kind}: a branch changed its parent`);
            if (register === 1) {
                if (kind === "powered-down") {
                    assert(next.players.runner.lockedRegisters.length > 0, "powered-down scenario did not draw locked cards");
                    assert.notDeepStrictEqual(next.randomStreams, state.randomStreams, "deck reshuffle was not exercised");
                }
                if (kind === "fall") assert(next.room.robots.find(r => r.userId === "runner").destroyed);
                if (kind === "flag") assert.equal(next.players.runner.checkpoints, 1);
            }
            state = next;
            if (state.room.phase === "finished") break;
        }
    }

    const hidden = scene(), firstObs = Sim.observation(hidden, "runner");
    hidden.players["parked-1"].hand = hidden.fullDeck().reverse().slice(0, 9);
    hidden.players["parked-1"].selected = hidden.players["parked-1"].hand.slice(0, 5).map(c => c.id);
    hidden.deck.reverse();
    const secondObs = Sim.observation(hidden, "runner");
    assert.deepStrictEqual(firstObs, secondObs, "opponent secrets leaked into AI observations");
    const options = {level: "experienced", decisionSeed: "hidden"};
    const first = complete(Search.plan(hidden, firstObs, options));
    assert.deepStrictEqual(first.program, complete(Search.plan(hidden, secondObs, options)).program);

    const scheduler = new Scheduler({sliceMs: 1, pauseMs: 1});
    let ticks = 0;
    const timer = setInterval(() => ticks++, 1);
    const scheduled = await scheduler.submit(Search.plan(hidden, firstObs, options));
    clearInterval(timer);
    assert(ticks > 2, "AI search blocked timers instead of yielding to the event loop");
    assert.deepStrictEqual(scheduled, first, "partitioning changed the seeded AI result");
    let valid = false;
    assert.equal(await scheduler.submit(Search.plan(hidden, firstObs), {valid: () => valid}), null);

    const pool = new Pool(2);
    try {
        const parallel = await Promise.all([1, 2].map(() => pool.submit({kind: "plan", observation: firstObs, options})));
        parallel.forEach(result => assert.deepStrictEqual(result, first, "worker scheduling changed a program"));
    } finally { await pool.close(); }

    const locks = scene(), p = locks.players.runner;
    p.damage = 7; p.registers = p.hand.slice(-3); p.hand = p.hand.slice(0, 2);
    p.lockedRegisters = [2, 3, 4]; p.selected = [null, null, ...p.registers.map(c => c.id)];
    const locked = complete(Search.plan(locks, Sim.observation(locks, "runner"), {level: "cautious"}));
    assert(Search.legalProgram(p, locked.program));
    assert.deepStrictEqual(locked.program.slice(2), p.selected.slice(2));
    p.registers = locks.fullDeck().slice(0, 5); p.hand = []; p.lockedRegisters = [0, 1, 2, 3, 4]; p.selected = p.registers.map(c => c.id);
    assert.deepStrictEqual(complete(Search.plan(locks, Sim.observation(locks, "runner"))).program, p.selected);

    const duplicate = scene(), dp = duplicate.players.runner;
    dp.hand = duplicate.fullDeck().filter(c => c.type === "left").slice(0, 9);
    const oneType = complete(Search.plan(duplicate, Sim.observation(duplicate, "runner"), {level: "cautious"}));
    assert(Search.legalProgram(dp, oneType.program));
    assert(oneType.metrics.transitions <= 10 && oneType.metrics.duplicateCommands > 0, "identical commands repeated movement search");
    const cardMap = new Map([500, 650, 400, 300, 200, 100].map((priority, i) => [`p${i}`, {id: `p${i}`, type: i < 2 ? "move1" : "left", priority}]));
    const priorityPlayer = {hand: [...cardMap.values()], selected: Array(5).fill(null), lockedRegisters: []};
    const priorityCandidate = {program: ["p0", "p1", "p2", "p3", "p4"], positions: Array(5).fill({x: 4, y: 5})};
    const samples = [{programs: {other: [{type: "move1", priority: 600}, null, null, null, null]}, positions: {other: Array(5).fill({x: 5, y: 5})}}];
    const close = complete(Priorities.variants(priorityCandidate, priorityPlayer, cardMap, samples, {x: 4, y: 5}, {other: {x: 5, y: 5}}));
    assert.equal(close.length, 2, "priority order was discarded at a possible collision");
    const distant = complete(Priorities.variants(priorityCandidate, priorityPlayer, cardMap, samples, {x: 0, y: 0}, {other: {x: 10, y: 10}}));
    assert.equal(distant.length, 1, "irrelevant priorities expanded into duplicate simulations");
    const crossing = scene(); crossing.room.course.customFeatures = Field.emptyGeometry();
    Object.assign(crossing.getRobot("runner"), {x: 4, y: 5, direction: "east"});
    Object.assign(crossing.getRobot("parked-1"), {x: 5, y: 4, direction: "south"});
    const crossingObs = Sim.observation(crossing, "runner");
    const low = Sim.transition(crossing, crossingObs, {runner: {type: "move1", priority: 500}, "parked-1": {type: "move1", priority: 600}}, 1);
    const high = Sim.transition(crossing, crossingObs, {runner: {type: "move1", priority: 650}, "parked-1": {type: "move1", priority: 600}}, 1);
    assert.notDeepStrictEqual(low.room.robots.map(r => [r.x, r.y]), high.room.robots.map(r => [r.x, r.y]), "priority variants failed to change a real crossing collision");

    const live = scene();
    live.startRound = () => {};
    for (const id of live.room.playerSlots) { live.players[id].selected = live.players[id].hand.slice(0, 5).map(c => c.id); live.players[id].locked = true; }
    let simulated = Sim.observation(live, "runner");
    for (let i = 0; i < 5; i++) {
        simulated = Sim.transition(live, simulated, Object.fromEntries(live.room.playerSlots.map(id => [id, live.cardById(live.players[id], live.players[id].selected[i])])), i + 1);
        if (simulated.room.phase === "finished") break;
    }
    const saves = [];
    live.showStage = async stage => {
        live.room.stage = stage;
        if (stage.includes("лазеры") || stage.includes("шаг 2/") || stage.includes("Конец раунда")) saves.push(clone(live.getSnapshot()));
    };
    await live.resolveRound();
    assert.deepStrictEqual(outcome(live).stats, outcome({room: simulated.room, players: simulated.players}).stats, "simulation and live damage/progress differ");
    assert.deepStrictEqual(live.room.robots, simulated.room.robots, "simulation and live robot movement differ");
    assert(saves.length);
    for (const save of saves) {
        const restored = scene(); restored.startRound = () => {}; restored.setSnapshot(save);
        restored.room.paused = false; await restored.resolveRound();
        assert.deepStrictEqual(outcome(restored), outcome(live), "restore repeated or skipped an execution operation");
    }
    const restarting = scene();
    for (const player of Object.values(restarting.players)) { player.selected = player.hand.slice(0, 5).map(c => c.id); player.locked = true; }
    let releaseOld;
    restarting.showStage = () => new Promise(resolve => { releaseOld = resolve; });
    const oldRun = restarting.resolveRound();
    await Promise.resolve();
    restarting.userEvent("runner", "restart-game", []);
    restarting.startGame();
    for (const player of Object.values(restarting.players)) { player.selected = player.hand.slice(0, 5).map(c => c.id); player.locked = true; }
    let releaseNew;
    restarting.showStage = () => new Promise(resolve => { releaseNew = resolve; });
    const newRun = restarting.resolveRound();
    await Promise.resolve();
    assert(releaseNew, "an old animation prevented the next game from executing");
    const newPromise = restarting.resolvingPromise;
    releaseOld(); await oldRun;
    assert.strictEqual(restarting.resolvingPromise, newPromise, "previous game cleared the new execution guard");
    restarting.showStage = async () => {}; restarting.startRound = () => {};
    releaseNew(); await newRun;

    const control = createGame();
    control.userJoin({userId: "simulation", userName: "Host"}); control.userEvent("simulation", "join-game", []);
    control.userEvent("stranger", "add-bot", [{difficulty: "tactical"}]);
    assert.equal(control.room.playerSlots.filter(Boolean).length, 1);
    const bot = control.addBot("cautious");
    assert(bot && !control.room.onlinePlayers.has(bot) && !control.room.spectators.has(bot));
    control.startGame();
    control.players.simulation.selected[0] = control.players.simulation.hand[0].id;
    control.setController("simulation", "ai");
    const selected = [...control.players.simulation.selected];
    control.userEvent("simulation", "clear-register", [0]);
    assert.deepStrictEqual(control.players.simulation.selected, selected, "human changed an AI-controlled program");
    control.userEvent("simulation", "reclaim-control", []);
    assert.equal(control.room.controllers.simulation.type, "human");
    control.players.simulation.locked = true;
    control.setController("simulation", "ai");
    assert.equal(control.room.controllers.simulation.type, "human");
    assert.equal(control.room.controllers.simulation.pending.type, "ai");
    control.players.simulation.locked = false;
    control.room.aiOptions.autoReplace = true;
    control.userLeft("simulation"); control.disconnectedAt.simulation = Date.now() - 61000;
    control.tickAI();
    assert.equal(control.room.controllers.simulation.type, "ai");
    control.userJoin({userId: "simulation"});
    assert.equal(control.room.controllers.simulation.type, "ai", "reconnection reclaimed control implicitly");
    control.setPaused(true); control.removeBot(bot);
    assert(!control.room.spectators.has(bot), "removed virtual bot became a spectator");
    control.stopAI(); control.cancelProgrammingTimer();

    const pacing = scene();
    pacing.headless = false; pacing.room.onlinePlayers.add("runner");
    pacing.room.controllers.runner = {type: "ai", bot: false, difficulty: "cautious"};
    const plan = pacing.players.runner.hand.slice(0, 5).map(c => c.id), now = Date.now();
    const readyLogs = []; pacing.addLog = text => readyLogs.push(text);
    pacing.aiDecisions = {runner: {key: pacing.decisionKey("runner", "programming"), plan, nextAt: now + 5000, metrics: {wallMs: 12345}}};
    pacing.setPaused(true);
    const pausedSelection = [...pacing.players.runner.selected]; pacing.tickAI();
    assert.deepStrictEqual(pacing.players.runner.selected, pausedSelection);
    const savedPacing = clone(pacing.getSnapshot()), resumed = scene(); resumed.setSnapshot(savedPacing);
    assert.deepStrictEqual(resumed.aiDecisions.runner.plan, plan);
    assert.equal(resumed.aiDecisions.runner.remainingMs, savedPacing.aiDecisions.runner.remainingMs);
    pacing.setPaused(false);
    pacing.programAI("runner", pacing.room.controllers.runner, now);
    assert.deepStrictEqual(pacing.players.runner.selected, plan, "AI did not fill all registers immediately");
    assert(pacing.players.runner.locked, "AI delayed confirming its finished calculation");
    assert(readyLogs.includes("runner готов. Расчёт: 12,3 с."), "readiness log omitted planning duration");
    pacing.stopAI(); resumed.stopAI();

    const recharge = scene();
    recharge.room.course.customFeatures = Field.emptyGeometry();
    recharge.players.runner.damage = 7;
    Object.assign(recharge.getRobot("parked-1"), {x: 10, y: 10, direction: "east"});
    const beforeRecharge = clone(recharge.getSnapshot());
    assert(Search.shouldRecharge(recharge, "runner"), "damaged robot refused safe recharging");
    assert.deepStrictEqual(clone(recharge.getSnapshot()), beforeRecharge, "recharge evaluation changed the live state");
    recharge.room.course = {...recharge.room.course, customFeatures: {...Field.emptyGeometry(), lasers: [{x: 0, y: 5, direction: "east", count: 3}]}};
    assert(!Search.shouldRecharge(recharge, "runner"), "AI chose to stay under lethal repeated laser fire");

    const powerChoice = scene();
    powerChoice.players.runner.poweredDown = powerChoice.players["parked-1"].poweredDown = true;
    powerChoice.preparePowerDownChoice(); powerChoice.choosePowerDownContinuation("runner", true);
    const restoredChoice = scene(); restoredChoice.setSnapshot(clone(powerChoice.getSnapshot()));
    assert.strictEqual(restoredChoice.powerDownChoices.get("runner"), true);
    restoredChoice.choosePowerDownContinuation("parked-1", false);
    assert.equal(restoredChoice.room.phase, "programming", "restored recharge decision was stuck");

    const recovery = scene(), robot = recovery.getRobot("runner");
    recovery.room.phase = "reentry"; robot.destroyed = true; robot.archive = {x: 4, y: 8}; robot.x = robot.y = null;
    Object.assign(recovery.getRobot("parked-1"), {x: 4, y: 8});
    const choice = Search.chooseReentry(recovery, "runner");
    assert(recovery.reentryCandidates("runner").some(c => c.x === choice.x && c.y === choice.y && c.directions.includes(choice.direction)), "AI bypassed nearest-robot reentry restrictions");
    recovery.room.reentryQueue = ["runner"]; recovery.room.reentryUserId = "runner";
    recovery.players.runner.powerDownReentryChoiceRequired = true;
    const restoredReentry = scene(); restoredReentry.setSnapshot(clone(recovery.getSnapshot()));
    const restoredReentryChoice = Search.chooseReentry(restoredReentry, "runner");
    assert.equal(typeof restoredReentryChoice.poweredDown, "boolean");
    restoredReentry.chooseReentry("runner", restoredReentryChoice);
    assert(!restoredReentry.getRobot("runner").destroyed && restoredReentry.room.phase === "programming", "restored AI reentry did not resume the game");
    console.log("AI: full programs, hidden information, shared physics, locks, yielding, workers, restore, controllers and legal reentry passed.");
})().catch(error => { console.error(error); process.exitCode = 1; });
