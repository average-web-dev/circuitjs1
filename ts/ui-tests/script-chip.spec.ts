// scripted chips: the model editor, and what a script does in the running simulator

import { test, expect } from "./fixtures";

const SCRIPT = "function step() {\n  drive(OUT, 2 * v(IN));\n}";

test.use({ circuit: `<cir f="1" ts="0.000005" ic="10" cb="50" pb="50" vr="5" mts="5e-11">` +
    `<ScriptChip x="256 160 288 160" f="0" mo="default"/>` +
    `<R x="256 160 160 160" f="0" wf="0" maxv="3"/></cir>` });

const edit = (page: import("@playwright/test").Page) => page.evaluate(() => {
    const app = (window as any).__app;
    app.commands.doEdit(app.elmList[0]);
});
const chip = (page: import("@playwright/test").Page) => page.evaluate(() => {
    const e = (window as any).__app.elmList[0], info: string[] = [];
    e.getInfo(info);
    return { model: e.model.name, pins: e.pins.map((p: any) => p.text), out: e.nodes[1].v, info: info.join(" | ") };
});

test("make a model with a script, and see its errors", async ({ sim, page }) => {
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    await edit(page);
    await sim.dialog.getByRole("button", { name: "Create New Model" }).click();
    const dialog = page.locator("dialog[open]").last();
    const script = dialog.locator("textarea.code");
    await expect(script).toHaveValue(/function step\(\)/);

    // an error is shown, and the dialog stays
    await dialog.locator("input[type=text]").first().fill("doubler");
    await script.fill("function step() {\n  drive(NOPE, 1);\n}");
    await dialog.getByRole("button", { name: "OK" }).click();
    await expect(dialog).toContainText("NOPE");

    await script.fill(SCRIPT);
    await dialog.getByRole("button", { name: "OK" }).click();
    await expect(script).toBeHidden();
    await page.evaluate(() => (window as any).__app.setSimRunning(true));
    await expect.poll(async () => (await chip(page)).out).toBeCloseTo(6, 2);
    expect((await chip(page)).model).toBe("doubler");
    expect(errors).toEqual([]);
});
