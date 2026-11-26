"use strict";
const assert = require("assert/strict");
const Navigation = require("../ai/navigation"), Sim = require("../ai/simulation");
const {complete} = require("../ai/match"), {makeGame} = require("./game-fixture");
const {COURSE_CARDS} = require("../data/catalog"), Field = require("../public/field-format");
const DIRECTIONS = ["north", "east", "south", "west"];
const node = (g, x, y, direction, phase = 0) => ((phase * g.cells + y * g.width + x) * 4 + direction);

// The heuristic approximates damage, but its movement must match real registers.
let checked = 0;
for (const course of COURSE_CARDS.filter((_, i) => i % 3 === 0)) {
    const game = makeGame(course), before = JSON.stringify(game.getSnapshot());
    const g = complete(Navigation.graph(game));
    assert.equal(JSON.stringify(game.getSnapshot()), before, "navigation changed the live game");
    const oracle = Object.create(game);
    Object.defineProperty(oracle, "features", {value: {...game.features, lasers: []}});
    const base = Sim.observation(game, "runner"); base.room.flags = [];
    Object.assign(base.players.runner, {damage: 0, lives: 3, poweredDown: false, finished: false,
        checkpoints: 0, checkpointAvailable: 1, hand: [], registers: [], selected: Array(5).fill(null), lockedRegisters: []});
    const points = [...new Set([...game.features.pushers.map(p => `${p.x},${p.y}`),
        ...Object.keys(game.features.gears), ...Object.keys(game.features.conveyors).slice(0, 10), "1,12", "5,13", "0,0"])]
        .filter(key => !game.features.pits.has(key)).slice(0, 16);
    for (const point of points) {
        const [x, y] = point.split(",").map(Number);
        for (let phase = 0; phase < g.phases; phase++) for (let d = 0; d < 4; d++) for (let command = 0; command < g.types.length; command++) {
            const obs = structuredClone(base), robot = obs.room.robots.find(r => r.userId === "runner");
            Object.assign(robot, {x, y, direction: DIRECTIONS[d], headingTurns: d, destroyed: false, eliminated: false, withdrawn: false});
            const card = {id: "probe", type: g.types[command], label: g.types[command], priority: 1};
            const state = Sim.transition(oracle, obs, {runner: card}, phase + 1, "runner"), result = state.room.robots[0];
            const expected = result.destroyed || result.eliminated ? -1
                : node(g, result.x, result.y, DIRECTIONS.indexOf(result.direction), (phase + 1) % g.phases);
            assert.equal(g.forward[node(g, x, y, d, phase) * g.types.length + command], expected,
                `${course.id}, ${point}, register ${phase + 1}, ${DIRECTIONS[d]}, ${card.type}`);
            checked++;
        }
    }
}

function empty(geometry = Field.emptyGeometry()) {
    const game = makeGame();
    game.room.course = {...game.room.course, customFeatures: geometry};
    return game;
}
const floor = empty(), goal = [{x: 4, y: 4}], maps = complete(Navigation.distances(floor, goal)), map = maps[0];
assert.equal(map.commands[node(map, 1, 4, 1)], 1, "three steps should need one movement card");
assert.equal(map.commands[node(map, 1, 4, 3)], 2, "facing away requires another command");
for (let d = 0; d < 4; d++) assert.equal(map.commands[node(map, 4, 4, d)], 0);
const pusher = empty({...Field.emptyGeometry(), pushers: [{x: 1, y: 5, direction: "east", active: [1, 3, 5]}]});
const pushed = complete(Navigation.distances(pusher, [{x: 2, y: 5}]))[0];
assert.equal(pushed.commands[node(pushed, 1, 5, 0, 0)], 1, "active pusher omitted from distance");
assert(pushed.commands[node(pushed, 1, 5, 0, 1)] > 1, "pusher phase ignored");

// Count graph starts via the engine probe, without adding diagnostic hooks to AI.
function countBuilds(game) {
    let count = 0;
    const original = game.createPlayer.bind(game);
    game.createPlayer = () => { count++; return original(); };
    return () => count;
}
const shared = empty(), builds = countBuilds(shared);
const first = Navigation.distances(shared, goal), second = Navigation.distances(shared, goal);
assert.equal(first.next().done, false); assert.equal(second.next().done, false);
assert.equal(builds(), 1, "interleaved robots duplicated graph preparation");
first.return();
const ready = complete(second);
assert.equal(builds(), 1, "one cancellation discarded another robot's preparation");
assert.strictEqual(complete(Navigation.distances(shared, structuredClone(goal))), ready, "ready maps were regenerated");
const changedRoute = complete(Navigation.distances(shared, [{x: 3, y: 4}]));
assert.notStrictEqual(changedRoute, ready);
assert.equal(changedRoute[0].commands[node(changedRoute[0], 3, 4, 1)], 0);
shared.room.course = {...shared.room.course, customFeatures: {...Field.emptyGeometry(), walls: ["1,4,east"]}};
const changedGeometry = complete(Navigation.distances(shared, [{x: 3, y: 4}]));
assert.notStrictEqual(changedGeometry, changedRoute, "changed geometry used stale maps");
assert(changedGeometry[0].commands[node(changedGeometry[0], 1, 4, 1)] > 1);

const otherRoom = Object.create(shared); otherRoom.room = structuredClone(shared.room);
Object.defineProperty(otherRoom, "features", {value: shared.features});
assert.notStrictEqual(complete(Navigation.distances(otherRoom, [{x: 3, y: 4}])), changedGeometry,
    "separate rooms with shared geometry reused one cache");

const cancelled = empty(), cancelledBuilds = countBuilds(cancelled);
const a = Navigation.distances(cancelled, goal), b = Navigation.distances(cancelled, goal);
a.next(); b.next(); a.return(); b.return();
const restarted = Navigation.distances(cancelled, goal);
assert.equal(restarted.next().done, false);
assert.equal(cancelledBuilds(), 2, "unfinished preparation survived cancellation of all users");
complete(restarted);
const old = Navigation.distances(cancelled, [{x: 5, y: 4}]); old.next();
const current = Navigation.distances(cancelled, [{x: 6, y: 4}]); current.next(); old.return();
const currentMaps = complete(current);
assert.strictEqual(complete(Navigation.distances(cancelled, [{x: 6, y: 4}])), currentMaps,
    "cancellation of obsolete preparation removed the current entry");
console.log(`Navigation: ${checked} engine transitions, orientation, pusher phases, cache sharing/invalidation and cancellation passed`);
