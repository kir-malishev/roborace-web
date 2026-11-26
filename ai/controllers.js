"use strict";
const {randomUUID} = require("crypto");
const Search = require("./search");
const Sim = require("./simulation");
const {seed, shuffled} = require("./random");
const {shared} = require("./scheduler");
const {configuredPool} = require("./pool");

const DEFAULT_OPTIONS = {autoReplace: false};
const CONTROL_EVENTS = new Set(["assign-register", "swap-registers", "clear-register", "toggle-card", "auto-program", "lock-program", "unlock-program", "set-power-down-intent", "choose-reentry", "choose-power-down-continuation"]);

module.exports = {
    fullDeck() { return require("../module").makeDeck(); },
    shuffle(items) {
        this.randomStreams ||= {deal: {value: seed(`${this.room.hostId}:${Date.now()}`)}};
        return shuffled(items, this.randomStreams.deal);
    },
    setAISeed(value) {
        this.room.aiSeed = String(value);
        this.randomStreams = {deal: {value: seed(value)}};
    },
    addBot(difficulty = "experienced") {
        if (!Search.PROFILES[difficulty] || !["lobby"].includes(this.room.phase) && !this.room.paused
            || this.room.phase === "finished" || !this.room.playerSlots.includes(null)) return;
        const id = `bot-${randomUUID()}`;
        this.room.controllers[id] = {type: "ai", bot: true, difficulty};
        let number = 1;
        while (Object.values(this.room.playerNames).includes(`ИИ ${number}`)) number++;
        this.room.playerNames[id] = `ИИ ${number}`;
        if (this.room.phase === "lobby") {
            this.room.playerSlots[this.room.playerSlots.indexOf(null)] = id;
            const used = new Set(this.room.playerSlots.filter(Boolean).map(id => this.room.playerColors[id]));
            this.room.playerColors[id] = this.room.robotColors.find(c => !used.has(c));
            this.randomizeStartAssignments();
            this.update();
        } else this.joinPausedGame(id);
        return id;
    },
    removeBot(id) {
        if (!this.room.controllers[id]?.bot || this.room.phase !== "lobby" && !this.room.paused) return;
        if (this.room.phase === "lobby") {
            this.room.playerSlots = this.room.playerSlots.map(value => value === id ? null : value);
            delete this.room.playerColors[id];
            this.randomizeStartAssignments();
        } else this.leavePausedGame(id);
        this.room.spectators.delete(id);
        delete this.room.controllers[id]; delete this.room.playerNames[id];
        delete this.aiDecisions?.[id];
        this.update();
    },
    canTransferNow(id) {
        return this.room.phase === "lobby" || this.room.phase === "finished"
            || this.room.phase === "programming" && !this.players[id]?.locked
            || this.room.phase === "reentry" && this.room.reentryUserId === id
            || this.room.phase === "power-down-choice" && this.powerDownChoiceUsers?.includes(id) && !this.powerDownChoices?.has(id);
    },
    setController(id, type, difficulty = "experienced") {
        if (!this.room.playerSlots.includes(id) || !["human", "ai"].includes(type) || !Search.PROFILES[difficulty]) return;
        const controller = this.room.controllers[id] ||= {type: "human", bot: false, difficulty};
        if (controller.bot && type === "human") return;
        if (this.canTransferNow(id)) {
            Object.assign(controller, {type, difficulty, pending: null});
            delete this.aiDecisions?.[id];
        } else controller.pending = {type, difficulty};
        this.update();
    },
    aiEvent(userId, event, value) {
        if (event === "reclaim-control") { this.setController(userId, "human"); return true; }
        if (userId === this.room.hostId) {
            if (event === "add-bot") { this.addBot(value?.difficulty); return true; }
            if (event === "remove-bot") { this.removeBot(value); return true; }
            if (event === "set-player-controller") { this.setController(value?.userId, value?.type, value?.difficulty); return true; }
            if (event === "set-bot-difficulty") {
                if ((this.room.phase === "lobby" || this.room.paused) && Search.PROFILES[value?.difficulty] && this.room.controllers[value?.userId]) {
                    this.room.controllers[value.userId].difficulty = value.difficulty;
                    delete this.aiDecisions?.[value.userId]; this.update();
                }
                return true;
            }
            if (event === "set-ai-options") {
                if (value && typeof value.autoReplace === "boolean") this.room.aiOptions.autoReplace = value.autoReplace;
                this.update(); return true;
            }
        }
        return this.room.controllers[userId]?.type === "ai" && CONTROL_EVENTS.has(event);
    },
    syncAI() {
        if (this.simulationOnly) return;
        this.room.controllers ||= {};
        this.room.aiOptions ||= {...DEFAULT_OPTIONS};
        if (this.room.phase === "lobby") Object.values(this.room.controllers).forEach(controller => {
            if (controller.pending) Object.assign(controller, controller.pending, {pending: null});
        });
        if (this.aiHandle) return;
        const active = this.room.playerSlots.some(id => id && this.room.controllers[id]?.type === "ai")
            || this.room.playerSlots.some(id => this.room.controllers[id]?.pending)
            || this.room.aiOptions.autoReplace && Object.keys(this.disconnectedAt || {}).length;
        if (!active || ["lobby", "finished"].includes(this.room.phase)) return;
        this.aiHandle = setTimeout(() => {
            this.aiHandle = null;
            try { this.tickAI(); } catch (error) { this.registry?.log?.(`roborace AI: ${error.stack}`); }
            this.syncAI();
        }, 100);
        this.aiHandle.unref?.();
    },
    tickAI() {
        this.aiDecisions ||= {};
        const now = Date.now();
        configuredPool()?.cancelInvalid();
        if (!this.headless && !this.room.onlinePlayers.size && !this.room.paused) {
            this.setPaused(true);
            this.addLog("Игра на паузе: в комнате нет людей."); this.update();
        }
        if (this.room.paused || ["lobby", "finished"].includes(this.room.phase)) return;
        for (const id of this.room.playerSlots.filter(Boolean)) {
            if (this.room.aiOptions.autoReplace && this.disconnectedAt?.[id] && now - this.disconnectedAt[id] >= 60000
                && !this.room.onlinePlayers.has(id) && this.room.controllers[id]?.type !== "ai") {
                this.setController(id, "ai");
                delete this.disconnectedAt[id];
            }
            const controller = this.room.controllers[id];
            if (controller?.pending && this.canTransferNow(id)) {
                Object.assign(controller, controller.pending, {pending: null}); delete this.aiDecisions[id]; this.update();
            }
            if (controller?.type !== "ai" || !this.players[id]) continue;
            if (this.room.phase === "programming" && !this.players[id].locked) this.programAI(id, controller, now);
            else if (this.room.phase === "reentry" && this.room.reentryUserId === id) this.choiceAI(id, "reentry", now);
            else if (this.room.phase === "power-down-choice" && this.powerDownChoiceUsers?.includes(id) && !this.powerDownChoices.has(id)) this.choiceAI(id, "recharge", now);
        }
    },
    decisionKey(id, kind) { return `${this.room.round}:${kind}:${this.room.controllers[id]?.difficulty}`; },
    choiceAI(id, kind, now) {
        const key = this.decisionKey(id, kind);
        let decision = this.aiDecisions[id];
        if (decision?.key !== key) decision = this.aiDecisions[id] = {key, nextAt: now + (this.headless ? 0 : 1500)};
        if (now < decision.nextAt) return;
        if (kind === "reentry") {
            const choice = Search.chooseReentry(this, id);
            if (choice) this.chooseReentry(id, choice);
        } else this.choosePowerDownContinuation(id, Search.shouldRecharge(this, id, true));
    },
    programAI(id, controller, now) {
        const key = this.decisionKey(id, "programming"), player = this.players[id];
        let decision = this.aiDecisions[id];
        if (!decision || decision.key !== key) {
            decision = this.aiDecisions[id] = {key, planning: false, recent: decision?.recent || []};
        }
        if (!decision.plan && !decision.planning) {
            decision.planning = true;
            const obs = Sim.observation(this, id);
            const botIndex = this.room.playerSlots.indexOf(id);
            const options = {level: controller.difficulty,
                decisionSeed: `${this.room.aiSeed || this.room.hostId}:${this.room.round}:${botIndex}`, recent: decision.recent};
            const started = performance.now();
            decision.planningStartedAt = Date.now();
            const callbacks = {
                valid: () => this.aiDecisions[id] === decision && !this.room.paused && this.room.phase === "programming"
                    && this.room.playerSlots.includes(id) && this.players[id] === player && !player.locked
                    && !this.getRobot(id)?.eliminated && !this.getRobot(id)?.withdrawn && this.room.controllers[id]?.type === "ai",
                progress: result => { decision.best = result; }
            };
            const pool = configuredPool();
            const computation = pool ? pool.submit({kind: "plan", observation: obs, options}, callbacks)
                : shared.submit(Search.plan(this, obs, options), callbacks);
            computation.then(result => {
                if (this.aiDecisions[id] !== decision) return;
                decision.planning = false;
                if (!result) return;
                decision.plan = result.program;
                decision.best = result;
                decision.metrics = {...result.metrics, wallMs: performance.now() - started};
                player.powerDownIntent = Search.shouldRecharge(this, id, false, result.program);
                if (result.mistake) this.aiMistakes = (this.aiMistakes || 0) + 1;
                this.lockAI(id, decision);
            }).catch(error => {
                decision.planning = false;
                this.registry?.log?.(`roborace AI planning: ${error.stack}`);
                // Keep a validated complete candidate; never silently randomize an AI program.
                if (decision.best) decision.plan = decision.best.program;
            });
        }
        const deadline = this.room.programmingTimer?.userId === id && this.room.programmingTimer.endsAt - now < 1200;
        if (deadline && decision.best && !decision.plan) { decision.plan = [...decision.best.program]; decision.fallback = true; }
        if (!decision.plan) return;
        this.lockAI(id, decision);
    },
    lockAI(id, decision) {
        if (!Search.legalProgram(this.players[id], decision.plan)) throw new Error("Invalid AI program");
        this.players[id].selected = [...decision.plan];
        this.players[id].locked = true;
        decision.recent = [...(decision.recent || []), `${this.getRobot(id).x},${this.getRobot(id).y},${this.getRobot(id).direction}`].slice(-6);
        const elapsedMs = decision.metrics?.wallMs ?? (Number.isFinite(decision.planningStartedAt) ? Date.now() - decision.planningStartedAt : null);
        const timing = elapsedMs === null ? "" : ` Расчёт: ${(Math.max(0, elapsedMs) / 1000).toFixed(1).replace(".", ",")} с.`;
        this.addLog(`${this.playerName(id)} готов.${timing}`);
        if (this.areAllProgramsLocked()) this.resolveRound().catch(error => this.registry?.log?.(error.stack));
        else this.maybeStartProgrammingTimer();
        this.update();
    },
    stopAI() {
        if (this.aiHandle) clearTimeout(this.aiHandle);
        this.aiHandle = null; this.aiDecisions = {};
        configuredPool()?.cancelInvalid();
    }
};
