"use strict";

// The same small, serializable operations drive live animation and AI simulation.
function cardSteps(userId, card, epoch = 0) {
    const turns = {left: -1, right: 1, uturn: 2};
    if (Object.hasOwn(turns, card.type)) return [{kind: "turn", userId, card, epoch, amount: turns[card.type]}];
    const count = card.type === "move3" ? 3 : card.type === "move2" ? 2 : 1;
    return Array.from({length: count}, (_, index) => ({kind: "move", userId, card, epoch, index, count}));
}

function registerSteps(game, programs) {
    const actions = game.room.playerSlots.filter(Boolean).map(userId => ({userId,
        card: programs ? programs[userId] : game.cardById(game.players[userId], game.players[userId].selected[game.room.register - 1])
    })).filter(({userId, card}) => {
        const r = game.getRobot(userId), p = game.players[userId];
        return card && r && p && !p.poweredDown && !r.destroyed && !r.eliminated && !r.withdrawn;
    }).sort((a, b) => b.card.priority - a.card.priority);
    return [...actions.flatMap(({userId, card}) => [...cardSteps(userId, card, game.playerEpochs?.[userId] || 0),
        {kind: "card-end", userId, card, epoch: game.playerEpochs?.[userId] || 0}]),
        ...["express", "conveyors", "pushers", "gears", "fire", "hits", "checkpoints"].map(kind => ({kind}))];
}

function applyStep(game, step, context) {
    if (step.userId && (step.epoch || 0) !== (game.playerEpochs?.[step.userId] || 0)) return null;
    const robot = step.userId && game.getRobot(step.userId);
    if (step.kind === "card-end") {
        (game.room.resolution || []).push({register: game.room.register, userId: step.userId, card: step.card.label});
        context.blocked = null;
        return null;
    }
    if (step.card) {
        if (!robot || robot.eliminated || robot.destroyed || robot.withdrawn || context.blocked === step.userId) return null;
        if (step.kind === "turn") game.turnRobot(robot, step.amount);
        else {
            const dirs = ["north", "east", "south", "west"];
            const direction = step.card.type === "backup" ? dirs[(dirs.indexOf(robot.direction) + 2) % 4] : robot.direction;
            if (!game.move(robot, direction, step.card.label)) { context.blocked = step.userId; return null; }
        }
        return {stage: `${game.playerName(step.userId)}: ${step.card.label}${step.kind === "move" ? ` · шаг ${step.index + 1}/${step.count}` : ""}`};
    }
    const prefix = `Регистр ${game.room.register}: `;
    switch (step.kind) {
    case "express": game.moveConveyors(true); return {stage: prefix + "экспресс-конвейеры"};
    case "conveyors": game.moveConveyors(false); return {stage: prefix + "все конвейеры"};
    case "pushers": game.activatePushers(); return {stage: prefix + "толкатели"};
    case "gears": game.activateGears(); return {stage: prefix + "шестерни"};
    case "fire": context.hits = game.fireAllLasers(); return {stage: prefix + "лазеры", delay: 850};
    case "hits": game.room.laserShots = []; game.applyLaserHits(context.hits || []); return {stage: prefix + "попадания лазеров"};
    case "checkpoints": game.touchCheckpoints(); return {stage: prefix + "флаги и архивы"};
    default: throw new Error(`Unknown execution step: ${step.kind}`);
    }
}

function simulateRegister(game, programs, register) {
    game.room.register = register;
    game.room.phase = "resolving";
    game.room.boardEvents = [];
    game.room.laserShots = [];
    const context = {};
    for (const step of registerSteps(game, programs)) {
        applyStep(game, step, context);
        if (game.room.phase === "finished") break;
    }
    if (register === 5 && game.room.phase !== "finished") game.cleanupRound();
    game.room.boardEvents = [];
    game.room.laserShots = [];
}

module.exports = {cardSteps, registerSteps, applyStep, simulateRegister};
