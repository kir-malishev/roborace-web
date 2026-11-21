"use strict";
const moves = card => card?.type === "backup" ? 1 : /^move[123]$/.test(card?.type) ? Number(card.type.slice(-1)) : 0;

// Only relative execution order matters. IDs are assigned after movement search.
function* variants(candidate, player, cards, samples, ownStart, otherStarts, limit = 4) {
    const relevant = [];
    for (let register = 0; register < 5; register++) {
        const own = register ? candidate.positions[register - 1] : ownStart;
        const mine = cards.get(candidate.program[register]), thresholds = new Set();
        if (!own || own.x == null || !moves(mine)) continue;
        for (const sample of samples) for (const [id, program] of Object.entries(sample.programs)) {
            const other = register ? sample.positions[id]?.[register - 1] : otherStarts[id];
            const theirs = program[register];
            if (other?.x != null && moves(theirs)
                && Math.abs(own.x - other.x) + Math.abs(own.y - other.y) <= moves(mine) + moves(theirs)) thresholds.add(theirs.priority);
        }
        if (thresholds.size) relevant.push({register, thresholds: [...thresholds].sort((a, b) => a - b)});
    }
    if (!relevant.length) return [candidate.program];
    const fixed = player.selected.map((id, i) => id && (player.lockedRegisters.includes(i) || player.hand.some(c => c.id === id)) ? id : null);
    const reserved = new Set(fixed.filter(Boolean)), groups = new Map();
    const byType = new Map();
    for (const card of player.hand) {
        if (!byType.has(card.type)) byType.set(card.type, []);
        byType.get(card.type).push(card);
    }
    function* assign(program, used) {
        const index = program.length;
        if (index === 5) {
            const ranks = relevant.map(({register, thresholds}) => thresholds.map(value => Math.sign(cards.get(program[register]).priority - value)).join(""));
            const key = ranks.join("|");
            if (!groups.has(key)) groups.set(key, [...program]);
            yield null; return;
        }
        const options = fixed[index] ? [cards.get(fixed[index])] : byType.get(cards.get(candidate.program[index]).type) || [];
        for (const card of options) {
            if (used.has(card.id) || !fixed[index] && reserved.has(card.id)) continue;
            yield* assign([...program, card.id], new Set([...used, card.id]));
        }
    }
    yield* assign([], new Set());
    const ordered = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
    const result = [candidate.program];
    const signatures = new Set([relevant.map(({register, thresholds}) => thresholds.map(value => Math.sign(cards.get(candidate.program[register]).priority - value)).join("")).join("|")]);
    const indices = [0, ordered.length - 1, Math.floor(ordered.length / 2), Math.floor(ordered.length / 3)];
    for (const index of indices) {
        const entry = ordered[index];
        if (!entry || signatures.has(entry[0])) continue;
        signatures.add(entry[0]); result.push(entry[1]);
        if (result.length >= limit) break;
    }
    return result;
}
module.exports = {variants};
