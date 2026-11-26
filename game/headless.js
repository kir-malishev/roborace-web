"use strict";
const init = require("../module");
class RoomState {
    constructor(hostId, data, registry) { this.room = {hostId, createTime: Date.now()}; this.userRegistry = registry; }
    emit() {}
}
const registry = {RoomState, handleAppPage() {}, createRoomManager() {}, send() {}, log: console.error};
const GameState = init({app: {use() {}}, users: registry, static() {}}, "/headless");

function createGame() {
    const game = new GameState("simulation", {}, registry);
    game.registry = registry;
    game.headless = game.simulationOnly = true;
    game.showStage = async () => {};
    game.update = () => {};
    return game;
}
module.exports = {createGame};
