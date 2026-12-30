// Changing the type of a part in its editor.

import { test, expect } from "./fixtures";

const app = (page: any, f: (a: any) => any) => page.evaluate(`(${f})(window.__app)`);

test("a diode becomes another kind, in the same place and scope", async ({ sim, page }) => {
    await sim.draw("d", 96, 96, 192, 96);
    await page.keyboard.press("Escape");
    await sim.contextMenu(120, 96, "View in New Scope");
    await sim.dblclick(120, 96);
    const type = sim.dialog.locator("select").first();
    for (const [label, cls, model] of [["Schottky diode", "SchottkyElm", "default-schottky"], ["Zener diode", "ZenerElm", "default-zener"],
                                       ["LED", "LEDElm", "default-led"], ["Diode", "DiodeElm", "default"], ["LED", "LEDElm", "default-led"]] as const) {
        // (the LED's colors come first in its editor, but they aren't choices)
        await type.selectOption({ label });
        await expect.poll(async () => (await sim.elements()).map(e => [e.type, e.x, e.y, e.x2, e.y2])).toEqual([[cls, 96, 96, 192, 96]]);
        expect(await sim.prop(0, "modelName")).toBe(model);
        // the editor is now the new part's
        await expect(sim.dialog).toHaveCount(1);
        await expect(type.locator("option:checked")).toHaveText(label);
        expect(await app(page, a => a.scopeManager.scopeCount === 1 && a.scopeManager.scopes[0].plots.every((p: any) => p.elm === a.elmList[0]))).toBe(true);
    }
    await sim.dialog.getByRole("button", { name: "OK" }).click();
    await sim.menu("Edit", "Undo");
    expect((await sim.elements()).map(e => e.type)).toEqual(["DiodeElm"]);
});

test("transistors and MOSFETs switch between their types", async ({ sim, page }) => {
    for (const [key, y, from, to] of [["n", 96, "NPN", "PNP"], ["N", 224, "N-Channel", "P-Channel"]] as const) {
        await sim.draw(key, 96, y, 192, y);
        await page.keyboard.press("Escape");
        await sim.dblclick(120, y);
        const type = sim.dialog.locator("select").first();
        await expect(type.locator("option:checked")).toHaveText(from);
        await type.selectOption({ label: to });
        await expect(type.locator("option:checked")).toHaveText(to);
        expect(await app(page, a => a.elmList[a.elmList.length - 1].pnp)).toBe(-1);
        await sim.dialog.getByRole("button", { name: "OK" }).click();
    }
    // the mouse wheel does the same.  The model is only for p channel, so it's another one for n
    await app(page, a => {
        const e = a.elmList[1], Model = e.model.constructor;
        const m = Object.assign(new Model(e.model), { name: "ONLYP", channel: "p" });
        Model.registry.setGlobal(m);
        e.newModelCreated(m);
    });
    const state = () => app(page, a => [a.elmList[1].pnp, a.elmList[1].modelName]);
    const before = await app(page, a => a.elmList[1].constructor.lastModelName);
    await sim.move(120, 224);
    await page.keyboard.down("Alt");
    await page.mouse.wheel(0, 100);
    await expect.poll(state).toEqual([1, before]);
    await page.mouse.wheel(0, -100);
    await expect.poll(state).toEqual([-1, "ONLYP"]);
    await page.keyboard.up("Alt");
});
