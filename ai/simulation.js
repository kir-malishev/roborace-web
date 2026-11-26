"use strict";
const {simulateRegister} = require("../game/rules");
const DIRECTIONS = ["north", "east", "south", "west"];
const VECTORS = [[0, -1], [1, 0], [0, 1], [-1, 0]];
const clone = value => structuredClone(value);

function copyState(state) {
    // Register execution mutates these containers, robots and random streams.
    // Cards, geometry, flags and options stay shared and must remain immutable.
    const players = Object.fromEntries(Object.entries(state.players).map(([id, p]) => [id, {...p,
        hand: [...p.hand], selected: [...p.selected], registers: [...p.registers],
        lockedRegisters: [...p.lockedRegisters], autoFilledRegisters: [...(p.autoFilledRegisters || [])]}]));
    const room = {...state.room,
        robots: state.room.robots.map(r => ({...r, ...(r.archive ? {archive: {...r.archive}} : {})})),
        playerSlots: [...state.room.playerSlots], finishOrder: [...state.room.finishOrder],
        log: [...state.room.log], boardEvents: [...state.room.boardEvents], laserShots: [...state.room.laserShots],
        resolution: [...state.room.resolution]};
    return {...state, players, room, discard: [...state.discard], randomStreams: clone(state.randomStreams)};
}

function observation(game, userId) {
    const publicPrograms = game.publicPrograms();
    const players = {};
    for (const id of game.room.playerSlots.filter(Boolean)) {
        if (id === userId) players[id] = clone(game.players[id]);
        else {
            const stats = game.publicPlayerStats()[id], program = publicPrograms[id];
            players[id] = {...game.createPlayer(), ...stats, checkpointAvailable: stats.checkpoints + 1,
                registers: clone(program.cards), selected: program.cards.map(c => c?.id || null),
                lockedRegisters: [...program.lockedRegisters]};
        }
    }
    return {userId, room: {course: clone(game.room.course), flags: clone(game.room.flags),
        gameOptions: clone(game.room.gameOptions), activePowerDownMode: game.room.activePowerDownMode,
        playerSlots: game.room.playerSlots.filter(Boolean), playerNames: {},
        robots: clone(game.room.robots), round: game.room.round, phase: "resolving", register: 0,
        finishOrder: [...game.room.finishOrder], winnerId: null, log: [], boardEvents: [], laserShots: [], resolution: []},
        players, deck: game.fullDeck(), discard: [], randomStreams: {deal: {value: 1}, pace: {value: 2}}, destructionCounter: game.destructionCounter || 0};
}

function sandbox(game, state, soloId) {
    const sim = Object.create(Object.getPrototypeOf(game));
    const players = soloId ? {[soloId]: state.players[soloId]} : state.players;
    const robots = soloId ? state.room.robots.filter(r => r.userId === soloId) : state.room.robots;
    Object.assign(sim, copyState({players, room: {...state.room, course: null, robots,
        playerSlots: soloId ? [soloId] : state.room.playerSlots}, discard: state.discard,
        destructionCounter: state.destructionCounter, randomStreams: state.randomStreams}));
    // Geometry and card objects are immutable during register execution. Copy
    // the deck container because powered-down robots may draw locked cards.
    sim.room.course = state.room.course;
    sim.deck = [...state.deck];
    Object.defineProperty(sim, "features", {value: game.features});
    sim.laserEventCounter = 0; sim.boardEventCounter = 0;
    sim.addLog = sim.update = sim.addBoardEvent = () => {};
    return sim;
}

function capture(sim) {
    return {room: sim.room, players: sim.players, deck: sim.deck, discard: sim.discard,
        destructionCounter: sim.destructionCounter, randomStreams: sim.randomStreams};
}

function transition(game, state, programs, register, soloId) {
    const sim = sandbox(game, state, soloId);
    simulateRegister(sim, programs, register);
    return capture(sim);
}

function distances(game, goals) {
    return goals.map(goal => {
        const result = new Map([[`${goal.x},${goal.y}`, 0]]), queue = [goal];
        for (let i = 0; i < queue.length; i++) {
            const current = queue[i], cost = result.get(`${current.x},${current.y}`) + 1;
            for (let d = 0; d < 4; d++) {
                const [dx, dy] = VECTORS[d], x = current.x + dx, y = current.y + dy, key = `${x},${y}`;
                if (result.has(key) || !game.isInside(x, y) || game.features.pits.has(key)
                    || game.wallBetween(current.x, current.y, DIRECTIONS[d])) continue;
                result.set(key, cost); queue.push({x, y});
            }
        }
        return result;
    });
}

function evaluate(state, id, maps, level, recent = []) {
    const robot = state.room.robots.find(r => r.userId === id), player = state.players[id];
    if (player.finished || state.room.winnerId === id) return 1000000;
    const progress = player.checkpoints * 10000;
    if (!robot || robot.destroyed || robot.eliminated || robot.withdrawn) return progress - 100000;
    const map = maps[player.checkpoints];
    const distance = map?.commands
        ? .5 * (map.get(`${robot.x},${robot.y}`) ?? 200) + .5 * Math.min(200, 2 * map.commands[
            ((state.room.register % map.phaseCount) * map.cells + robot.y * map.width + robot.x) * 4 + DIRECTIONS.indexOf(robot.direction)])
        : map?.get(`${robot.x},${robot.y}`) ?? 200;
    const [dx, dy] = VECTORS[DIRECTIONS.indexOf(robot.direction)];
    const facing = map?.commands
        ? (map.has(`${robot.x + dx},${robot.y + dy}`) ? 2 * map.commands[
            ((state.room.register % map.phaseCount) * map.cells + (robot.y + dy) * map.width + robot.x + dx) * 4 + DIRECTIONS.indexOf(robot.direction)] : undefined)
        : map?.get(`${robot.x + dx},${robot.y + dy}`);
    const damageCost = level === "novice" ? 12 : level === "cautious" ? 55 : 40;
    const repeats = recent.filter(p => p === `${robot.x},${robot.y},${robot.direction}`).length;
    return progress - distance * 30 + (facing < distance ? 6 : -2) - player.damage * damageCost
        - Math.max(0, player.damage - 4) * 25 - repeats * 18;
}

module.exports = {observation, sandbox, capture, transition, distances, evaluate, DIRECTIONS};
