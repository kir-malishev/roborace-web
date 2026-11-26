"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path");
const {availableParallelism} = require("os");
const {COURSE_CARDS} = require("../data/catalog");
const {Pool} = require("../ai/pool");

(async () => {
    const pool = new Pool(Math.min(4, availableParallelism()));
    const tasks = COURSE_CARDS.flatMap(course => [2, 4, 8].map(players => ({course, players, levels: ["experienced"], seed: "course-audit", maxRounds: 40})));
    for (const level of ["novice", "cautious", "experienced", "tactical"]) for (let swap = 0; swap < 2; swap++) {
        tasks.push({course: COURSE_CARDS[7], players: 2, levels: swap ? ["experienced", level] : [level, "experienced"], seed: "paired-quality", maxRounds: 30});
    }
    try {
        let completed = 0;
        const reports = await Promise.all(tasks.map(async options => {
            const report = await pool.submit({kind: "match", options});
            assert(!["no-reentry-candidates"].includes(report.reason), `${report.course}: reentry stuck`);
            assert(report.planning.every(p => Number.isFinite(p.wallMs) && p.transitions >= 0));
            assert(report.progress.every(p => p.checkpoints >= 0 && (p.lives === null || p.lives >= 0)));
            console.log(`${++completed}/${tasks.length}: ${report.course}, ${report.players} robots, ${report.reason}, ${report.rounds} rounds`);
            return report;
        }));
        assert(reports.some(r => r.reason === "flags"), "No bots completed a flag route");
        const replayTask = tasks[0], first = reports[0];
        const repeated = await pool.submit({kind: "match", options: replayTask});
        const deterministic = report => ({winner: report.winner, progress: report.progress, rounds: report.rounds, deaths: report.deaths, damage: report.damage, mistakes: report.mistakes, reason: report.reason});
        assert.deepStrictEqual(deterministic(repeated), deterministic(first), "Seeded match changed on another worker");
        const output = path.resolve(__dirname, "../artifacts/ai-courses.json");
        fs.mkdirSync(path.dirname(output), {recursive: true});
        fs.writeFileSync(output, JSON.stringify({reports, flagsFinishes: reports.filter(r => r.reason === "flags").length}, null, 2));
        console.log(`AI course audit passed: ${reports.length} matches. Report: ${output}`);
    } finally { await pool.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
