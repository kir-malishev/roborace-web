"use strict";
const Rules = require("./rules");

module.exports = {
    async resolveRound() {
        if (this.resolvingPromise) return this.resolvingPromise;
        if (this.room.phase !== "programming" && !(this.room.phase === "resolving" && this.execution)) return;
        const promise = this.resolvingPromise = this.runResolution();
        try { return await promise; } finally { if (this.resolvingPromise === promise) this.resolvingPromise = null; }
    },

    async runResolution() {
        if (!this.execution) {
            this.cancelProgrammingTimer();
            this.cancelAutoFillResolution();
            this.room.programmingAutoFill = null;
            this.room.phase = "resolving";
            this.room.revealedRegisters = 0;
            this.confirmPowerDownIntents(this.room.playerSlots.filter(Boolean));
            this.room.resolution = [];
            this.execution = {users: this.room.playerSlots.filter(Boolean), epochs: {...this.playerEpochs}, register: 1, index: 0, steps: null, context: {}, stage: "register"};
        }
        const execution = this.execution;
        const resolutionId = this.resolutionId = (this.resolutionId || 0) + 1;
        while (this.execution === execution && this.resolutionId === resolutionId && this.room.phase === "resolving" && execution.register <= 5) {
            await this.waitWhilePaused();
            if (this.execution !== execution || this.resolutionId !== resolutionId || this.room.phase !== "resolving") return;
            this.room.register = execution.register;
            this.room.revealedRegisters = execution.register;
            if (!execution.steps) {
                this.beginHistoryRegister(execution.register);
                execution.steps = [{kind: "reveal"}];
                execution.index = 0;
                execution.context = {};
            }
            if (execution.index === 0) {
                execution.index = 1;
                await this.showStage(`Регистр ${execution.register}: карты открыты`, 500);
            }
            if (this.execution !== execution || this.resolutionId !== resolutionId) return;
            if (execution.steps.length === 1) execution.steps.push(...Rules.registerSteps(this));
            while (execution.index < execution.steps.length && this.room.phase === "resolving" && this.resolutionId === resolutionId) {
                await this.waitWhilePaused();
                if (this.execution !== execution || this.resolutionId !== resolutionId || this.room.phase !== "resolving") return;
                const frame = Rules.applyStep(this, execution.steps[execution.index++], execution.context);
                if (frame) await this.showStage(frame.stage, frame.delay);
            }
            if (this.execution !== execution || this.resolutionId !== resolutionId) return;
            this.completeHistoryRegister();
            execution.register++;
            execution.steps = null;
        }
        if (this.execution !== execution || this.resolutionId !== resolutionId || this.room.phase === "lobby") return;
        if (execution.stage === "register") {
            execution.stage = "finalize";
            if (this.room.phase !== "finished" && this.cleanupRound()) await this.showStage("Конец раунда: ремонт", 700);
        }
        this.finishHistoryRound();
        execution.users.forEach(userId => {
            const player = this.players[userId];
            if (!this.room.playerSlots.includes(userId) || !player || (execution.epochs?.[userId] || 0) !== (this.playerEpochs?.[userId] || 0)) return;
            if (player.poweredDown) { player.hand = []; player.locked = true; return; }
            const program = player.selected.map(id => this.cardById(player, id));
            this.discard.push(...player.hand.filter(card => !program.includes(card)));
            player.registers = program;
            player.hand = [];
            player.selected = Array(5).fill(null);
            player.lockedRegisters = [];
            player.locked = false;
        });
        this.execution = null;
        if (this.room.phase === "finished") {
            this.addLog(this.room.winnerReason === "last-robot-standing"
                ? `${this.playerName(this.room.winnerId)} остался единственным роботом с жизнями и победил!`
                : `${this.playerName(this.room.winnerId)} собрал все флаги и победил!`);
            this.update();
        } else {
            this.addLog("Регистр 5 завершён. Начинается следующий раунд.");
            this.advanceToNextRound();
        }
    }
};
