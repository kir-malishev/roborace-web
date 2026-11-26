"use strict";
const Sim = require("./simulation");
const Navigation = require("./navigation");
const {seed, random, shuffled} = require("./random");
const Priorities = require("./priorities");
const PROFILES = Object.freeze({novice: {width: 4}, cautious: {width: 16}, experienced: {width: 64}, tactical: {width: Infinity}});

function legalProgram(player, program) {
    return Array.isArray(program) && program.length === 5 && new Set(program).size === 5
        && program.every((id, i) => id && (player.lockedRegisters.includes(i) ? id === player.selected[i] : player.hand.some(c => c.id === id)));
}

function* candidates(game, obs, level, width, maps, recent, metrics) {
    const id = obs.userId, player = obs.players[id];
    const cards = [...player.hand, ...player.registers].filter(Boolean);
    const byId = new Map(cards.map(c => [c.id, c]));
    const fixed = player.selected.map((id, i) => id && (player.lockedRegisters.includes(i) || player.hand.some(c => c.id === id)) ? id : null);
    const reserved = new Set(fixed.filter(Boolean));
    const initial = Sim.capture(Sim.sandbox(game, obs, id));
    const nextNodes = function*(node, register) {
        const options = fixed[register] ? [byId.get(fixed[register])] : player.hand.filter(c => !reserved.has(c.id) && !node.program.includes(c.id));
        const seenTypes = new Set();
        for (const card of options.filter(Boolean)) {
            if (seenTypes.has(card.type)) { metrics.duplicateCommands = (metrics.duplicateCommands || 0) + 1; continue; }
            seenTypes.add(card.type);
            const robot = node.state.room.robots.find(r => r.userId === id);
            const terminal = robot.destroyed || robot.eliminated || node.state.room.phase === "finished";
            const state = terminal ? node.state : Sim.transition(game, node.state, {[id]: card}, register + 1, id);
            if (terminal) metrics.pruned = (metrics.pruned || 0) + 1;
            else metrics.transitions++;
            const value = Sim.evaluate(state, id, maps, level, recent);
            const trail = node.trail + value / 100;
            const pose = state.room.robots.find(r => r.userId === id);
            yield {state, program: [...node.program, card.id], score: value + trail / 5, trail,
                positions: [...(node.positions || []), {x: pose.x, y: pose.y, direction: pose.direction}]};
            if (terminal) break;
        }
    };
    if (width === Infinity) {
        const stack = [{state: initial, program: [], trail: 0}];
        while (stack.length) {
            const node = stack.pop(), register = node.program.length;
            if (register === 5) { yield {candidate: node}; continue; }
            const children = [];
            for (const child of nextNodes(node, register)) { children.push(child); yield null; }
            children.sort((a, b) => a.score - b.score);
            stack.push(...children);
        }
    } else {
        let beam = [{state: initial, program: [], trail: 0}];
        for (let register = 0; register < 5; register++) {
            const expanded = [];
            for (const node of beam) for (const child of nextNodes(node, register)) { expanded.push(child); yield null; }
            expanded.sort((a, b) => b.score - a.score);
            beam = expanded.slice(0, width);
        }
        for (const node of beam) yield {candidate: node};
    }
}

function shortlistAdd(list, candidate, id, cards) {
    const r = candidate.state.room.robots.find(r => r.userId === id);
    const key = `${r?.x},${r?.y},${r?.direction},${cards.get(candidate.program[0])?.type},${cards.get(candidate.program[1])?.type}`;
    const index = list.findIndex(c => c.diversity === key);
    if (index >= 0 && list[index].score >= candidate.score) return;
    if (index >= 0) list.splice(index, 1);
    list.push({...candidate, diversity: key});
    list.sort((a, b) => b.score - a.score);
    if (list.length > 64) list.length = 64;
}

function* scenarios(game, obs, maps, rng, count, metrics) {
    const result = [], own = new Set(obs.players[obs.userId].hand.map(c => c.id));
    for (let sample = 0; sample < count; sample++) {
        const programs = {}, positions = {}, used = new Set(own);
        Object.values(obs.players).forEach(p => p.registers.filter(Boolean).forEach(c => used.add(c.id)));
        for (const id of obs.room.playerSlots.filter(id => id !== obs.userId)) {
            const player = structuredClone(obs.players[id]);
            const publicCards = player.registers;
            const robot = obs.room.robots.find(r => r.userId === id);
            if (player.poweredDown || robot?.eliminated || robot?.destroyed || robot?.withdrawn) {
                programs[id] = Array(5).fill(null);
                positions[id] = [];
                let state = obs;
                for (let register = 1; register <= 5; register++) {
                    state = Sim.transition(game, state, {}, register, id);
                    const r = state.room.robots[0];
                    positions[id].push({x: r.x, y: r.y, direction: r.direction});
                    metrics.transitions++; yield null;
                }
                continue;
            }
            player.hand = shuffled(obs.deck.filter(c => !used.has(c.id)), rng).slice(0, Math.max(0, 9 - player.damage));
            player.hand.forEach(c => used.add(c.id));
            player.selected = publicCards.map(c => c?.id || null);
            const otherObs = {...obs, userId: id, players: {...obs.players, [id]: player}};
            let choices = [];
            for (const item of candidates(game, otherObs, "cautious", sample % 3 === 0 ? 4 : 1, maps, [], metrics)) {
                if (item?.candidate) choices.push(item.candidate);
                yield null;
            }
            choices.sort((a, b) => b.score - a.score);
            const chosen = choices[Math.min(choices.length - 1, Math.floor(random(rng) * Math.min(3, choices.length)))];
            programs[id] = chosen ? chosen.program.map(cardId => [...player.hand, ...publicCards].find(c => c?.id === cardId)) : publicCards;
            positions[id] = chosen?.positions || [];
        }
        result.push({programs, positions});
    }
    return result;
}

function* plan(game, obs, {level = "experienced", decisionSeed = 1, recent = []} = {}) {
    if (!PROFILES[level]) throw new Error("Unknown AI difficulty");
    const rng = {value: seed(decisionSeed)}, id = obs.userId, player = obs.players[id];
    const maps = level === "tactical" ? yield* Navigation.distances(game, obs.room.flags) : Sim.distances(game, obs.room.flags);
    const metrics = {transitions: 0, rollouts: 0};
    const cards = new Map([...player.hand, ...player.registers].filter(Boolean).map(c => [c.id, c]));
    let best = null;
    const list = [];
    // A complete small-beam plan is available before the expensive search starts.
    for (const width of PROFILES[level].width === 4 ? [4] : [4, PROFILES[level].width]) {
        for (const item of candidates(game, obs, level, width, maps, recent, metrics)) {
            if (item?.candidate) {
                const c = item.candidate;
                if (!best || c.score > best.score) {
                    best = c;
                    yield {program: [...c.program], score: c.score, metrics: {...metrics}, complete: true};
                }
                if (level === "tactical" || level === "experienced") shortlistAdd(list, c, id, cards);
            } else yield null;
        }
    }
    if (!best || !legalProgram(player, best.program)) throw new Error("AI could not construct a legal program");
    if ((level === "tactical" || level === "experienced") && obs.room.playerSlots.length > 1) {
        const samples = yield* scenarios(game, obs, maps, rng, level === "tactical" ? 8 : 1, metrics);
        let bestExpected = -Infinity;
        for (const candidate of list.slice(0, level === "tactical" ? 16 : 4)) {
            // Dead own-motion branches do not receive expensive opponent analysis.
            if (candidate.score < -50000 && best.score > -50000) continue;
            const ownStart = obs.room.robots.find(r => r.userId === id);
            const otherStarts = Object.fromEntries(obs.room.robots.filter(r => r.userId !== id).map(r => [r.userId, r]));
            const priorityVariants = yield* Priorities.variants(candidate, player, cards, samples, ownStart, otherStarts, level === "tactical" ? 4 : 3);
            for (const program of priorityVariants) {
                const values = [];
                for (const sample of samples) {
                    let state = obs;
                    for (let register = 0; register < 5; register++) {
                        const programs = Object.fromEntries(Object.entries(sample.programs).map(([other, program]) => [other, program[register]]));
                        programs[id] = cards.get(program[register]);
                        state = Sim.transition(game, state, programs, register + 1);
                        metrics.transitions++; yield null;
                        const robot = state.room.robots.find(r => r.userId === id);
                        if (robot.destroyed || robot.eliminated || state.room.phase === "finished") break;
                    }
                    values.push(Sim.evaluate(state, id, maps, level, recent)); metrics.rollouts++;
                }
                const expected = .65 * values.reduce((a, b) => a + b, 0) / values.length + .35 * Math.min(...values) + candidate.score * .05;
                if (expected > bestExpected) {
                    bestExpected = expected; best = {...candidate, program};
                    yield {program: [...best.program], score: expected, metrics: {...metrics}, complete: true};
                }
            }
        }
    }
    let mistake = false;
    const program = [...best.program];
    if (level === "novice" && random(rng) < .05) {
        const index = program.findIndex((id, i) => !player.lockedRegisters.includes(i) && !player.selected[i] && ["left", "right"].includes(cards.get(id)?.type));
        const type = cards.get(program[index])?.type;
        const replacement = player.hand.find(c => c.type === (type === "left" ? "right" : "left") && !program.includes(c.id));
        if (index >= 0 && replacement) { program[index] = replacement.id; mistake = true; }
    }
    return {program, score: best.score, metrics, mistake, complete: true};
}

function chooseReentry(game, id) {
    const obs = Sim.observation(game, id), maps = Sim.distances(game, obs.room.flags);
    let best = null;
    for (const candidate of game.reentryCandidates(id)) for (const direction of candidate.directions) {
        const sim = Sim.sandbox(game, obs), robot = sim.getRobot(id);
        Object.assign(robot, candidate, {direction, destroyed: false, eliminated: false});
        sim.players[id].damage = 2 + (sim.players[id].powerDownDamage || 0);
        const state = Sim.transition(game, Sim.capture(sim), {}, 1);
        const value = Sim.evaluate(state, id, maps, "cautious");
        if (!best || value > best.score) best = {x: candidate.x, y: candidate.y, direction, poweredDown: false, score: value};
    }
    if (best && obs.players[id].powerDownReentryChoiceRequired) {
        const sim = Sim.sandbox(game, obs);
        Object.assign(sim.getRobot(id), best, {destroyed: false, eliminated: false});
        sim.players[id].damage = 2 + (sim.players[id].powerDownDamage || 0);
        best.poweredDown = shouldRecharge(sim, id);
    }
    return best;
}

function shouldRecharge(game, id, continuing = false, program = null) {
    let state = Sim.observation(game, id);
    let player = state.players[id];
    const maps = Sim.distances(game, state.room.flags);
    if (player.damage < (continuing ? 3 : 6)) return false;
    if (!continuing && program && game.room.activePowerDownMode === "classic") {
        const byId = new Map([...player.hand, ...player.registers].filter(Boolean).map(c => [c.id, c]));
        for (let register = 1; register <= 5; register++) {
            state = Sim.transition(game, state, {[id]: byId.get(program[register - 1])}, register);
            if (state.room.phase === "finished" || state.room.robots.find(r => r.userId === id).destroyed) return false;
        }
        player = state.players[id];
        if (player.damage < 6) return false;
    }
    const before = Sim.evaluate(state, id, maps, "cautious");
    const priorDamage = player.damage;
    player.damage = 0;
    player.poweredDown = true;
    for (let register = 1; register <= 5; register++) state = Sim.transition(game, state, {}, register);
    const robot = state.room.robots.find(r => r.userId === id);
    return !robot.destroyed && !robot.eliminated && state.players[id].damage < priorDamage
        && Sim.evaluate(state, id, maps, "cautious") >= before - 150;
}

module.exports = {plan, PROFILES, legalProgram, chooseReentry, shouldRecharge};
