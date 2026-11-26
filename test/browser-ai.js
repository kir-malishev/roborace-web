"use strict";
const assert = require("assert"), path = require("path");
const {startSandbox, stopSandbox, launchBrowser, openUser, screenshot} = require("./browser-support");
const port = process.env.AI_BROWSER_PORT || "3096";

(async () => {
    const sandbox = startSandbox(port); let browser;
    try {
        await sandbox.ready; browser = await launchBrowser();
        const {page} = await openUser(browser, {port, room: "ai-live", name: "Host", viewport: {width: 1440, height: 940}});
        const errors = []; page.on("pageerror", error => errors.push(error.message));
        await page.getByRole("button", {name: "Присоединиться к игре"}).click();
        await page.getByRole("button", {name: "Добавить ИИ", exact: true}).click();
        await page.waitForFunction(() => {
            const a = ReactDOM.render(React.createElement(Game), document.getElementById("root"));
            return a.state.playerSlots.filter(Boolean).length === 2;
        });
        assert.equal(await page.getByLabel("Сложность ИИ: ИИ 1").inputValue(), "experienced");
        await page.getByLabel("Сложность ИИ: ИИ 1").selectOption("tactical");
        await page.getByRole("button", {name: "Начать игру"}).click();
        await page.locator(".program .card").first().waitFor();
        await page.waitForFunction(() => {
            const a = ReactDOM.render(React.createElement(Game), document.getElementById("root")), s = a.state;
            const bot = s.playerSlots.find(id => s.controllers?.[id]?.bot);
            return !!s.playerStats?.[bot]?.ready;
        }, null, {timeout: 25000});
        const privacy = await page.evaluate(() => {
            const a = ReactDOM.render(React.createElement(Game), document.getElementById("root")), s = a.state;
            const bot = s.playerSlots.find(id => s.controllers?.[id]?.bot);
            return {cards: s.programs[bot].cards, online: s.onlinePlayers.includes(bot), spectators: s.spectators.includes(bot), leaked: !!s.aiDecisions,
                readyMessage: s.log.find(message => message.startsWith(`${s.playerNames[bot]} готов.`))};
        });
        assert(privacy.cards.every(card => card === null));
        assert(!privacy.online && !privacy.spectators && !privacy.leaked);
        assert(/Расчёт: \d+,\d с\./.test(privacy.readyMessage), "live bot readiness omitted calculation time");

        await page.locator(".game-pause-controls .pause").click();
        await page.locator(".pause-banner").waitFor();
        await page.evaluate(() => {
            const a = ReactDOM.render(React.createElement(Game), document.getElementById("root"));
            a.socket.emit("set-player-controller", {userId: a.state.userId, type: "ai", difficulty: "novice"});
        });
        await page.locator(".program").getByRole("button", {name: "Вернуть управление"}).click();
        await page.locator(".program .card").first().waitFor();
        for (let count = 3; count <= 8; count++) {
            await page.locator(".players-panel").getByRole("button", {name: "Добавить ИИ", exact: true}).click();
            await page.waitForFunction(count => ReactDOM.render(React.createElement(Game), document.getElementById("root")).state.playerSlots.filter(Boolean).length === count, count);
        }
        for (const viewport of [{width: 1440, height: 940}, {width: 1100, height: 650}, {width: 800, height: 1024}, {width: 390, height: 844}]) {
            await page.setViewportSize(viewport);
            if (viewport.width < 1000 && await page.getByRole("button", {name: /^Игроки ·/}).getAttribute("aria-expanded") !== "true")
                await page.getByRole("button", {name: /^Игроки ·/}).click();
            await page.locator(".players-panel .rr-ai-controls").first().waitFor({state: "visible"});
            assert.equal(await page.locator(".players-panel .public-register").count(), 40);
            assert(await page.locator(".game-pause-controls").isVisible());
            await screenshot(page, {path: path.resolve(__dirname, `../artifacts/ai-${viewport.width}.png`), fullPage: true});
            if (viewport.width < 1000) await page.getByRole("button", {name: "Закрыть игроков"}).click();
        }
        const {page: spectator} = await openUser(browser, {port, room: "ai-only", name: "Observer"});
        await spectator.getByRole("button", {name: "Добавить ИИ", exact: true}).click();
        await spectator.getByRole("button", {name: "Добавить ИИ", exact: true}).click();
        await spectator.getByRole("button", {name: "Начать игру"}).click();
        await spectator.locator(".game-screen").waitFor();
        assert.equal(await spectator.locator(".players-panel .player-row").count(), 2);
        assert.deepStrictEqual(errors, []);
        assert(!sandbox.output().includes("[sandbox] WARNING"), sandbox.output());
        assert(!sandbox.errors().includes("roborace AI"), sandbox.errors());
        console.log("Live AI: solo play, hidden programs, reclaim, paused join, responsive panels and observer-only games passed.");
    } finally { if (browser) await browser.close(); stopSandbox(sandbox.server); }
})().catch(error => { console.error(error); process.exitCode = 1; });
