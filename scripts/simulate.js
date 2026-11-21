"use strict";
const fs = require("fs");
const path = require("path");
const {availableParallelism} = require("os");
const {COURSE_CARDS} = require("../data/catalog");
const FieldFormat = require("../public/field-format");
const {simulate} = require("../ai/match");
const {PROFILES} = require("../ai/search");
const {Pool} = require("../ai/pool");

async function main() {
    const args = process.argv.slice(2), options = {};
    for (let i = 0; i < args.length; i++) {
        if (!args[i].startsWith("--")) throw new Error(`Unexpected argument ${args[i]}`);
        const key = args[i].slice(2);
        options[key] = ["all", "trace", "help"].includes(key) ? true : args[++i];
    }
    if (options.help) {
        console.log("npm run simulate -- [--course ID | --all | --field file.json] [--players 2..8] [--levels novice,cautious,experienced,tactical] [--seed 1] [--runs 1] [--rounds 200] [--workers auto|N] [--lives 3|infinite] [--power-down classic|simple] [--finish-all true|false] [--trace] [--output artifacts/ai-report.json]");
        return;
    }
    const allowed = ["course", "all", "field", "players", "levels", "seed", "runs", "rounds", "workers", "lives", "power-down", "finish-all", "trace", "output"];
    for (const key of Object.keys(options)) if (!allowed.includes(key)) throw new Error(`Unknown option --${key}`);
    if ([options.course, options.all, options.field].filter(Boolean).length > 1) throw new Error("Choose course, all or field");
    const integer = (key, fallback, min, max = Number.MAX_SAFE_INTEGER) => {
        const value = options[key] == null ? fallback : Number(options[key]);
        if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`Invalid --${key}`);
        return value;
    };
    const players = integer("players", 4, 2, 8), runs = integer("runs", 1, 1), maxRounds = integer("rounds", 200, 1);
    const workers = options.workers === "auto" || options.workers == null ? availableParallelism() : integer("workers", 1, 1);
    const levels = (options.levels || "experienced").split(",");
    if (levels.some(level => !PROFILES[level])) throw new Error("Unknown difficulty");
    const course = COURSE_CARDS.find(c => c.id === options.course);
    if (options.course && !course) throw new Error(`Unknown course ${options.course}`);
    const field = options.field ? FieldFormat.read(JSON.parse(fs.readFileSync(options.field, "utf8"))) : null;
    const courses = options.all ? COURSE_CARDS : [course || COURSE_CARDS[0]];
    const gameOptions = {};
    if (options.lives) gameOptions.startingLives = options.lives === "infinite" ? null : integer("lives", 3, 1);
    if (options["power-down"]) {
        if (!["classic", "simple"].includes(options["power-down"])) throw new Error("Invalid --power-down");
        gameOptions.powerDownMode = options["power-down"];
    }
    if (options["finish-all"]) {
        if (!["true", "false"].includes(options["finish-all"])) throw new Error("Invalid --finish-all");
        gameOptions.finishAllFlags = options["finish-all"] === "true";
    }
    const tasks = courses.flatMap(course => Array.from({length: runs}, (_, i) => ({course, field, players, levels,
        seed: runs === 1 ? options.seed || "1" : `${options.seed || "1"}:${i + 1}`, maxRounds, gameOptions, trace: !!options.trace})));
    const pool = workers > 1 && tasks.length > 1 ? new Pool(Math.min(workers, tasks.length)) : null;
    const reports = [], output = path.resolve(options.output || "artifacts/ai-report.json");
    console.log(`AI simulation: ${tasks.length} matches, ${pool ? pool.size : Math.min(workers, players)} workers, ${players} robots, ${levels.join(", ")}`);
    try {
        if (pool) {
            const ordered = await Promise.all(tasks.map(async (options, index) => {
                const report = await pool.submit({kind: "match", options});
                console.log(`${index + 1}/${tasks.length}: ${report.course} / ${report.seed}: ${report.reason}, ${report.rounds} rounds (${(report.wallMs / 1000).toFixed(1)}s)`);
                return report;
            }));
            reports.push(...ordered);
        } else for (const task of tasks) {
            const report = await simulate({...task, planningWorkers: workers}); reports.push(report);
            console.log(`${reports.length}/${tasks.length}: ${report.course}: ${report.reason}, ${report.rounds} rounds`);
        }
    } finally { await pool?.close(); }
    fs.mkdirSync(path.dirname(output), {recursive: true});
    fs.writeFileSync(output, JSON.stringify({format: "roborace-ai-report", version: 1, reports}, null, 2));
    console.log(`Report: ${output}`);
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
