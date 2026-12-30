// Making models from a datasheet's values or SPICE's .model lines (Tools > New Model From
// Datasheet...)

import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";

const dialog = (page: Page) => page.locator("dialog.newModelDialog");
const status = (page: Page) => dialog(page).getByRole("status");
const create = (page: Page) => dialog(page).getByRole("button", { name: "Create Model" });

async function fill(page: Page, values: Record<string, string>) {
    for (const [id, v] of Object.entries(values))
        await dialog(page).locator("#newModel_" + id).fill(v);
}

test.beforeEach(async ({ sim }) => { await sim.menu("Tools", "New Model From Datasheet..."); });

test("a MOSFET from a datasheet can be used, also after a reload", async ({ sim, page }) => {
    await expect(create(page)).toBeDisabled();
    await fill(page, { vth: "1.5", ron1: "22", vgs1: "10" });
    await expect(dialog(page).locator("tr", { hasText: "On resistance at 10 V" })).toContainText("22 mΩ");
    await fill(page, { ron2: "25", vgs2: "5", qg: "48", qgVgs: "5", qgd: "20", qgVds: "40", rg: "2", coss: "400", vdss: "55", vsd: "0.9", vsdI: "5" });
    await expect(dialog(page).locator("tr", { hasText: "On resistance at 5 V" })).toContainText("25 mΩ");
    await expect(dialog(page).locator("tr", { hasText: "Total gate charge" })).toContainText("48 nC");
    await create(page).click();
    await expect(status(page)).toHaveText("Please enter a name for the model.");
    await dialog(page).getByLabel("Model Name").fill("MYFET");
    await dialog(page).getByLabel("Channel").selectOption({ label: "P-Channel" });
    await create(page).click();
    await expect(status(page)).toContainText("Created MYFET.");
    // the same name again would replace it
    await fill(page, { ron1: "21" });
    await create(page).click();
    await expect(status(page)).toHaveText("There are already models with these names: MYFET");
    await dialog(page).getByRole("button", { name: "Done" }).click();

    await page.reload();
    await page.waitForFunction(() => (window as any).__app?.mouse != null);
    const m = await page.evaluate(async () => {
        const app = (window as any).__app;
        await app.constructor.preloadClass("PMosfetElm");
        while (!app.constructor.isClassLoaded("PMosfetElm"))
            await new Promise(r => setTimeout(r, 20));
        const e = app.constructElement("PMosfetElm", 160, 160);
        e.drag(256, 160);
        app.elmList.push(e);
        const model = e.model.constructor.registry.get("MYFET");
        e.newModelCreated(model);
        app.needAnalyze();
        return { rg: model.resG, bv: model.bodyBreakdown, nodes: e.getInternalNodeCount() };
    });
    expect(m).toEqual({ rg: 2, bv: 55, nodes: 2 });
    expect(await sim.dump()).toMatch(/<mm nm="MYFET"[^>]* ch="p"[^>]* rg="2"/);
});

test("a diode from a datasheet, and values that don't work", async ({ page }) => {
    await dialog(page).getByLabel("Kind").selectOption({ label: "Diode" });
    await fill(page, { vf1: "0.7", if1: "10x" });
    await expect(dialog(page)).toContainText("10x isn't a number the dialog can read.");
    await expect(dialog(page).locator("#newModel_if1")).toHaveAttribute("aria-invalid", "true");
    await expect(create(page)).toBeDisabled();
    await fill(page, { if1: "10", vf2: "0.6", if2: "100" });
    await expect(dialog(page)).toContainText("has to rise with the current");
    await fill(page, { vf2: "1", bv: "100" });
    await expect(dialog(page).locator("tr", { hasText: "Forward voltage at 100 mA" })).toContainText("1 V");
    await dialog(page).getByLabel("Model Name").fill("MYDIODE");
    await dialog(page).getByLabel("Keep in this browser").uncheck();
    await create(page).click();
    await expect(status(page)).toContainText("Created MYDIODE.");
    expect(await page.evaluate(() => Object.keys(localStorage).filter(k => k.includes("MYDIODE")))).toEqual([]);
});

test("SPICE models, with names shown as text", async ({ page }) => {
    await dialog(page).getByLabel("Kind").selectOption({ label: "SPICE .model lines" });
    await dialog(page).locator("textarea").fill(`.model <img/src=x/onerror=window.__injected=1> D(IS=1n)
.model MYNPN NPN(IS=1f BF=250 RB=10)
.model SW1 SW(RON=1)`);
    await expect(dialog(page)).toContainText("MYNPN (Transistor)");
    await expect(dialog(page)).toContainText("can't be imported: SW1 (SW)");
    await expect(dialog(page)).toContainText("aren't simulated: RB");
    await create(page).click();
    await expect(status(page)).toContainText("Created <img/src=x/onerror=window.__injected=1>, MYNPN.");
    expect(await page.evaluate(() => (window as any).__injected)).toBeUndefined();
    expect(await page.evaluate(() => localStorage.getItem("transistormodel:MYNPN"))).toContain('bf="250"');
});
