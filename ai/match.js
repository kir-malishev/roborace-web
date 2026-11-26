"use strict";
const {createGame} = require("../game/headless");
const {plan, legalProgram, chooseReentry, shouldRecharge, PROFILES} = require("./search");
const Sim = require("./simulation");
const {performance} = require("perf_hooks");
const {Pool} = require("./pool");

function complete(iterator) {
    let result;
    do { result = iterator.next(); } while (!result.done);
    return result.value;
}

async function simulate({course, field, players = 4, levels = ["experienced"], seed = "1", maxRounds = 200, gameOptions = {}, trace = false, planningWorkers = 1}) {
    const start = performance.now(), cpu = process.cpuUsage(), game = createGame();
    if (!Number.isInteger(players) || players < 2 || players > 8 || !levels.length || levels.some(l => !PROFILES[l])) throw new Error("Invalid players or levels");
    game.setAISeed(seed);
    Object.assign(game.room.gameOptions, gameOptions, {lastPlayerSeconds: null});
    if (field) {
        game.userEvent("simulation", "set-authored-course", [field]);
    } else game.selectCourse({...course, min: 2, max: 8});
    const courseName = game.room.course.name;
    // Stable seat identifiers make seeded runs independent of worker assignment.
    for (let i = 0; i < players; i++) {
        const id = `robot-${i + 1}`;
        game.room.playerSlots[i] = id;
        game.room.playerNames[id] = id;
        game.room.playerColors[id] = game.room.robotColors[i];
    }
    const events = [], planning = [], recent = {};
    const originalLog = game.addLog.bind(game);
    game.addLog = text => { originalLog(text); if (trace) events.push({round: game.room.round, register: game.room.register, text}); };
    let deaths = 0, damage = 0, mistakes = 0, stagnantRounds = 0, lastProgress = "";
    const originalReboot = game.reboot.bind(game), originalDamage = game.damageRobot.bind(game);
    game.reboot = (...args) => { deaths++; return originalReboot(...args); };
    game.damageRobot = (robot, amount, source) => { if (robot && !robot.destroyed && !robot.eliminated) damage += amount; return originalDamage(robot, amount, source); };
    game.startGame(); game.cancelProgrammingTimer();
    let reason = "round-limit";
    const planners = planningWorkers > 1 ? new Pool(Math.min(planningWorkers, players)) : null;
    try {
        while (game.room.phase !== "finished" && game.room.round <= maxRounds) {
            if (game.room.phase === "programming") {
                const decisions = await Promise.all(game.room.playerSlots.filter(Boolean).map(async (id, seat) => {
                    if (game.players[id].locked) return null;
                    const before = performance.now();
                    const obs = Sim.observation(game, id), options = {level: levels[seat % levels.length], decisionSeed: `${seed}:${game.room.round}:${seat}`, recent: recent[id] || []};
                    const result = planners ? await planners.submit({kind: "plan", observation: obs, options}) : complete(plan(game, obs, options));
                    return {id, seat, result, wallMs: performance.now() - before};
                }));
                for (const decision of decisions.filter(Boolean)) {
                    const {id, seat, result, wallMs} = decision, player = game.players[id];
                    if (!legalProgram(player, result.program)) throw new Error("Invalid simulated AI program");
                    planning.push({...result.metrics, wallMs, round: game.room.round, seat});
                    mistakes += Number(result.mistake);
                    player.selected = result.program; player.locked = true;
                    player.powerDownIntent = shouldRecharge(game, id, false, result.program);
                    const r = game.getRobot(id);
                    recent[id] = [...(recent[id] || []), `${r.x},${r.y},${r.direction}`].slice(-6);
                    if (trace) events.push({round: game.room.round, seat, program: result.program, mistake: result.mistake});
                }
                await game.resolveRound();
                const progress = JSON.stringify(game.room.playerSlots.filter(Boolean).map(id => [game.players[id].checkpoints, game.getRobot(id).x, game.getRobot(id).y]));
                if (progress === lastProgress) stagnantRounds++;
                lastProgress = progress;
            } else if (game.room.phase === "reentry") {
                const id = game.room.reentryUserId, choice = chooseReentry(game, id);
                if (!choice) { reason = "no-reentry-candidates"; break; }
                game.chooseReentry(id, choice);
            } else if (game.room.phase === "power-down-choice") {
                const ids = [...game.powerDownChoiceUsers];
                ids.forEach(id => game.choosePowerDownContinuation(id, shouldRecharge(game, id, true)));
            } else throw new Error(`Unexpected phase ${game.room.phase}`);
            // Yield between rounds for cancellation, progress messages and local tools.
            await new Promise(resolve => setImmediate(resolve));
        }
    } finally { await planners?.close(); game.stopAI(); game.cancelProgrammingTimer(); }
    if (game.room.phase === "finished") reason = game.room.winnerReason;
    const used = process.cpuUsage(cpu);
    return {course: courseName, courseId: game.room.course.id, seed, players, levels, reason,
        gameOptions: {...game.room.gameOptions}, maxRounds, ...(field ? {field} : {}),
        winner: game.room.winnerId, rounds: Math.min(game.room.round, maxRounds), deaths, damage, mistakes, stagnantRounds,
        progress: game.room.playerSlots.filter(Boolean).map(id => ({id, checkpoints: game.players[id].checkpoints, lives: game.players[id].lives})),
        wallMs: performance.now() - start, cpuMs: (used.user + used.system) / 1000, planning,
        ...(trace ? {events} : {})};
}
module.exports = {simulate, complete};
