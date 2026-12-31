// The parts panel at the left: its groups, search, and placing parts from it.

import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";

const panel = (page: Page) => page.locator(".partsPanel");
const row = (page: Page, cls: string) => page.locator(`.partsRow[data-part="${cls}"]:visible`);
const header = (page: Page, title: string) => page.locator(".partsHeader", { hasText: title });
const mode = (page: Page) => page.evaluate(() => (window as any).__app.ui.mouseModeStr);

// open the app the way it starts without a circuit in the URL
async function openPlain(page: Page, params = "") {
    await page.goto("circuitjs.html?uitest=1&running=false" + params);
    await page.waitForFunction(() => (window as any).__app?.mouse != null);
}

test.describe("with a circuit in the URL", () => {
    test.beforeEach(async ({ sim, page }) => {
        // it's off then, like the toolbar
        await expect(panel(page)).toBeHidden();
        await page.getByRole("button", { name: "Parts Panel" }).click();
        await expect(panel(page)).toBeVisible();
    });

    test("the canvas makes room for it", async ({ sim, page }) => {
        const edges = () => page.evaluate(() => {
            const r = (window as any).__app.ui.cv.getBoundingClientRect();
            return [r.left, r.right];
        });
        const [left, right] = await edges();
        expect(left).toBe((await panel(page).boundingBox())!.width);
        await page.getByRole("button", { name: "Parts Panel" }).click();
        await expect(panel(page)).toBeHidden();
        expect(await edges()).toEqual([0, right]);
    });

    test("a click picks a part to draw, another one drops it", async ({ sim, page }) => {
        await row(page, "ResistorElm").click();
        expect(await mode(page)).toBe("ResistorElm");
        await expect(row(page, "ResistorElm")).toHaveAttribute("aria-pressed", "true");
        await sim.drag(160, 160, 256, 160);
        expect(await sim.elements()).toMatchObject([{ type: "ResistorElm", x: 160, y: 160, x2: 256, y2: 160 }]);
        await row(page, "ResistorElm").click();
        expect(await mode(page)).toBe("Select");
        await expect(row(page, "ResistorElm")).toHaveAttribute("aria-pressed", "false");
        // a mode picked with a shortcut shows too, and shortcuts work after a click
        await page.keyboard.press("c");
        await expect(row(page, "CapacitorElm")).toHaveAttribute("aria-pressed", "true");
    });

    test("a part can be dragged into the circuit", async ({ sim, page }) => {
        const from = (await row(page, "CapacitorElm").boundingBox())!;
        const to = await sim.toPage(320, 240);
        await page.mouse.move(from.x + 60, from.y + 10);
        await page.mouse.down();
        await page.mouse.move(from.x + 90, from.y + 20, { steps: 3 });
        await page.waitForFunction(() => (window as any).__app.constructor.isClassLoaded("CapacitorElm"));
        await page.mouse.move(to.x, to.y, { steps: 5 });
        await page.mouse.up();
        expect(await sim.elements()).toMatchObject([{ type: "CapacitorElm", x: 320, y: 240 }]);
        expect(await mode(page)).toBe("Select");
    });

    test("the search finds parts, and Enter picks the first", async ({ sim, page }) => {
        const search = panel(page).getByRole("searchbox");
        await search.click();
        await page.keyboard.type("schottky");
        await expect(page.locator(".partsRow:visible")).toHaveCount(1);
        expect(await sim.elements()).toEqual([]);
        await page.keyboard.press("Enter");
        expect(await mode(page)).toBe("SchottkyElm");
        await search.fill("xyzzy");
        await expect(panel(page)).toContainText("No matching components");
        await search.press("Escape");
        await expect(search).toHaveValue("");
        await expect(row(page, "ResistorElm")).toBeVisible();
    });

    test("the symbols follow the options", async ({ sim, page }) => {
        const icon = () => row(page, "ResistorElm").locator(".partsIcon").evaluate(e => (e as HTMLElement).style.getPropertyValue("--icon"));
        await expect.poll(icon).toContain("data:");
        const before = await icon();
        await page.evaluate(() => (window as any).__app.menus.euroResistorCheckItem.toggle());
        await expect.poll(icon).not.toBe(before);
    });

    test("every part has an icon, and drawing them leaves the circuit alone", async ({ sim, page }) => {
        const before = await sim.dump();
        await page.evaluate(() => document.querySelectorAll<HTMLElement>(".partsHeader[aria-expanded=false]").forEach(h => h.click()));
        const missing = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".partsRow")]
            .filter(r => !r.querySelector<HTMLElement>(".partsIcon")!.style.getPropertyValue("--icon"))
            .map(r => r.dataset.part));
        await expect.poll(missing, { timeout: 20000 }).toEqual([]);
        expect(await page.locator(".partsRow").count()).toBeGreaterThan(150);
        expect(await sim.dump()).toBe(before);
        // the menu says "Add ...", the panel doesn't
        expect(await page.locator(".partsName", { hasText: /^Add / }).count()).toBe(0);
    });
});

test.describe("with a subcircuit", () => {
    test.use({ circuit: `<cir f="1" ts="0.000005" ic="10" cb="50" pb="50" vr="5" mts="5e-11">` +
        `<ccm nm="halver" f="0" sx="1" sy="1"><ext nm="A" nd="1" ps="0" sd="2"/><r nn="1 0" r="1000"/></ccm></cir>` });

    test("it's in its own group, and goes with the circuit", async ({ sim, page }) => {
        await page.getByRole("button", { name: "Parts Panel" }).click();
        await header(page, "Subcircuits").click();
        await expect(row(page, "SubcircuitElm:halver")).toHaveText("halver");
        await panel(page).getByRole("searchbox").fill("halv");
        await expect(row(page, "SubcircuitElm:halver")).toBeVisible();
        await panel(page).getByRole("searchbox").press("Escape");
        await page.evaluate(() => (window as any).__app.commands.menuPerformed("file", "newblankcircuit"));
        await expect(row(page, "SubcircuitElm:halver")).toHaveCount(0);
    });
});

test("groups fold, and stay as they were left", async ({ page }) => {
    await openPlain(page);
    await expect(panel(page)).toBeVisible();
    await expect(header(page, "Basic")).toHaveAttribute("aria-expanded", "true");
    await header(page, "Basic").click();
    await expect(row(page, "ResistorElm")).toBeHidden();
    await header(page, "Active Components").click();
    await expect(row(page, "NMosfetElm")).toBeVisible();
    await openPlain(page);
    await expect(header(page, "Basic")).toHaveAttribute("aria-expanded", "false");
    await expect(row(page, "NMosfetElm")).toBeVisible();

    // so does the panel
    await page.getByRole("button", { name: "Parts Panel" }).click();
    await openPlain(page);
    await expect(panel(page)).toBeHidden();
    await openPlain(page, "&parts=true");
    await expect(panel(page)).toBeVisible();
});

test("the keyboard works it", async ({ page }) => {
    await openPlain(page, "&parts=true");
    await header(page, "Basic").focus();
    // loading a circuit lists the subcircuits again, which leaves the focus where it is
    await page.evaluate(() => (window as any).__app.commands.menuPerformed("file", "newblankcircuit"));
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.keyboard.press("Enter");
    await expect(header(page, "Basic")).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Space");
    await expect(header(page, "Basic")).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    expect(await mode(page)).toBe("WireElm");
});

test("the phone layout doesn't have it", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await openPlain(page, "&parts=true");
    await expect(panel(page)).toBeHidden();
    expect(await page.evaluate(() => (window as any).__app.ui.cv.getBoundingClientRect().left)).toBe(0);
});
