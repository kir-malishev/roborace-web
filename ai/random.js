"use strict";
function seed(value) {
    let hash = 2166136261;
    for (const ch of String(value)) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619);
    return hash >>> 0 || 1;
}
function random(state) {
    let x = state.value >>> 0 || 1;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    state.value = x >>> 0;
    return state.value / 4294967296;
}
function shuffled(items, state) {
    const result = [...items];
    for (let i = result.length - 1; i > 0; i--) {
        const j = Math.floor(random(state) * (i + 1));
        [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
}
module.exports = {seed, random, shuffled};
