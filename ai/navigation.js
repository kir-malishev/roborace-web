"use strict";
const Rules = require("../game/rules");
const Sim = require("./simulation");

const DIRECTIONS = ["north", "east", "south", "west"];
const TYPES = ["left", "right", "uturn", "backup", "move1", "move2", "move3"];
const rooms = new WeakMap();

// A node describes a cell, heading and the next register's pusher phase.
// Movement uses the engine; lasers and other robots belong to program simulation.
function* graph(game) {
    const width = game.room.board?.size || 12, height = width + 4, cells = width * height;
    const phases = game.features.pushers.length ? 5 : 1, total = cells * 4 * phases, id = "navigation-probe";
    const room = {course: game.room.course, flags: [], gameOptions: game.room.gameOptions,
        activePowerDownMode: game.room.activePowerDownMode, playerSlots: [id], playerNames: {},
        robots: [{userId: id, x: 0, y: 0, direction: "north", headingTurns: 0, archive: {x: 0, y: 12}, eliminated: false}],
        round: 1, phase: "resolving", register: 0, finishOrder: [], winnerId: null,
        log: [], boardEvents: [], laserShots: [], resolution: []};
    const sim = Sim.sandbox(game, {room, players: {[id]: game.createPlayer()}, deck: [], discard: [],
        randomStreams: {deal: {value: 1}, pace: {value: 2}}, destructionCounter: 0}, id);
    const robot = sim.getRobot(id), player = sim.players[id];
    const cards = TYPES.map(type => ({id: `navigation-${type}`, type, label: type, priority: 1}));
    const incoming = Array.from({length: total}, () => []), forward = new Int32Array(total * TYPES.length);
    forward.fill(-1);
    const masks = Array.from({length: phases}, (_, phase) => game.features.pushers
        .map((p, i) => !p.active || p.active.includes(phase + 1) ? i : -1).filter(i => i >= 0).join(","));
    const outcomes = new Map();
    for (const mask of masks) if (!outcomes.has(mask)) {
        const table = new Int32Array(cells * 4 * TYPES.length);
        table.fill(-2); outcomes.set(mask, table);
    }
    const index = (x, y, d, phase) => ((phase * cells + y * width + x) * 4 + d);
    let edges = 0;
    for (let phase = 0; phase < phases; phase++) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        if (game.features.pits.has(`${x},${y}`)) continue;
        for (let d = 0; d < 4; d++) for (let command = 0; command < cards.length; command++) {
            const table = outcomes.get(masks[phase]), slot = ((y * width + x) * 4 + d) * cards.length + command;
            if (table[slot] === -2) {
                Object.assign(robot, {x, y, direction: DIRECTIONS[d], headingTurns: d,
                    destroyed: false, eliminated: false, withdrawn: false, death: null, destroyedOrder: 0});
                Object.assign(player, {lives: 3, damage: 0, poweredDown: false, powerDownNextRound: false,
                    powerDownDamage: 0, finished: false, checkpoints: 0, checkpointAvailable: 1});
                sim.room.phase = "resolving"; sim.room.winnerId = null;
                sim.room.register = phase + 1; sim.room.finishOrder = [];
                const context = {};
                for (const step of Rules.cardSteps(id, cards[command])) Rules.applyStep(sim, step, context);
                sim.moveConveyors(true); sim.moveConveyors(false); sim.activatePushers(); sim.activateGears();
                table[slot] = robot.destroyed || robot.eliminated ? -1
                    : index(robot.x, robot.y, DIRECTIONS.indexOf(robot.direction), 0);
            }
            if (table[slot] >= 0) {
                const from = index(x, y, d, phase), to = ((phase + 1) % phases) * cells * 4 + table[slot];
                forward[from * cards.length + command] = to;
                incoming[to].push(from);
            }
            if (++edges % 16 === 0) yield null;
        }
    }
    return {width, height, cells, phases, total, incoming, forward, types: TYPES};
}

function* buildDistances(game, goals) {
    const maps = Sim.distances(game, goals), g = yield* graph(game);
    for (let i = 0; i < goals.length; i++) {
        const distance = new Uint16Array(g.total);
        distance.fill(1000);
        const queue = [];
        for (let phase = 0; phase < g.phases; phase++) for (let d = 0; d < 4; d++) {
            const node = ((phase * g.cells + goals[i].y * g.width + goals[i].x) * 4 + d);
            distance[node] = 0; queue.push(node);
        }
        for (let j = 0; j < queue.length; j++) {
            const node = queue[j];
            for (const from of g.incoming[node]) if (distance[from] > distance[node] + 1) {
                distance[from] = distance[node] + 1; queue.push(from);
            }
            if (j % 64 === 0) yield null;
        }
        maps[i].commands = distance;
        maps[i].width = g.width; maps[i].phaseCount = g.phases; maps[i].cells = g.cells;
    }
    return maps;
}

function* distances(game, goals) {
    const features = game.features, room = game.room, key = goals.map(g => `${g.x},${g.y}`).join(";");
    let entry = rooms.get(room);
    if (entry?.key !== key || entry.features !== features) {
        entry = {key, features, maps: null, builder: buildDistances(game, goals), users: 0};
        rooms.set(room, entry);
    }
    if (entry.maps) return entry.maps;
    entry.users++;
    try {
        // Interleaved planners share preparation without retaining simulation states.
        while (!entry.maps) {
            const next = entry.builder.next();
            if (next.done) { entry.maps = next.value; entry.builder = null; }
            else yield null;
        }
        return entry.maps;
    } finally {
        entry.users--;
        if (!entry.users && !entry.maps && rooms.get(room) === entry) {
            rooms.delete(room); entry.builder?.return(); entry.builder = null;
        }
    }
}

module.exports = {graph, distances};
