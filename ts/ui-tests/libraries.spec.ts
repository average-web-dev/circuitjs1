// Component libraries (Tools > Component Libraries...): added by URL or data: URL, and there
// again after a reload.

import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";

const library = (version: string, bv: number) => `<cir lib="1" name="Test parts" version="${version}">
  <dm nm="LIBDIODE" f="0" is="1e-9" rs="0.1" n="1.8" bv="${bv}" fi="0"/>
  <ccm nm="LIBDIVIDER" f="0" sx="2" sy="2">
    <ext nm="in" nd="1" ps="0" sd="2"/><ext nm="out" nd="2" ps="0" sd="3"/>
    <r nn="1 2" r="1000"/><r nn="2 0" r="1000"/>
  </ccm>
</cir>`;
const dataUrl = (s: string) => "data:text/xml;base64," + Buffer.from(s, "utf8").toString("base64");

const dialog = (page: Page) => page.locator("dialog.librariesDialog");
const status = (page: Page) => dialog(page).getByRole("status");

async function add(page: Page, url: string) {
    await dialog(page).locator("#libraryUrl").fill(url);
    await dialog(page).getByRole("button", { name: "Add", exact: true }).click();
}

test.beforeEach(async ({ sim }) => { await sim.menu("Tools", "Component Libraries..."); });

test("a data: URL library's parts can be used, also after a reload", async ({ sim, page }) => {
    await expect(dialog(page)).toContainText("No libraries yet.");
    await add(page, dataUrl(library("1.0", 40)));
    await expect(status(page)).toHaveText("Added Test parts 1.0.");
    await expect(dialog(page).locator(".libraryRow")).toContainText("Models: 2 · from a data: URL");
    await dialog(page).getByRole("button", { name: "Done" }).click();

    await page.reload();
    await page.waitForFunction(() => (window as any).__app?.mouse != null);
    // a diode offers the model
    await sim.draw("d", 96, 96, 192, 96);
    if (!await sim.dialog.isVisible())
        await sim.click(144, 96);
    await expect(sim.dialog.locator("option", { hasText: "LIBDIODE" })).toHaveCount(1);
    await sim.dialog.locator("select").first().selectOption({ label: "LIBDIODE" });
    await page.keyboard.press("Escape");
    // and it's saved with the circuit, so the circuit works without the library
    expect(await sim.dump()).toContain('<dm nm="LIBDIODE"');
    // the subcircuit is in the Draw menu
    await sim.menu("Draw");
    await expect(page.locator(".itemLabel", { hasText: "Add LIBDIVIDER" }).first()).toBeAttached();
});

test("a library can be added from a file, and again after changing it", async ({ page }) => {
    const choose = async (version: string, bv: number) => {
        const chooser = page.waitForEvent("filechooser");
        await dialog(page).getByRole("button", { name: "Add From File..." }).click();
        await (await chooser).setFiles({ name: "parts.xml", mimeType: "text/xml", buffer: Buffer.from(library(version, bv)) });
    };
    await choose("1.0", 40);
    await expect(status(page)).toHaveText("Added Test parts 1.0.");
    await expect(dialog(page).locator(".libraryRow")).toContainText("Models: 2 · from the file parts.xml");
    await expect(dialog(page).getByRole("button", { name: "Update" })).toHaveCount(0);
    await choose("1.1", 60);
    await expect(status(page)).toHaveText("Updated Test parts 1.1.");
    await expect(dialog(page).locator(".libraryRow")).toHaveCount(1);
});

test("the starter library comes with the app", async ({ sim, page }) => {
    const button = dialog(page).getByRole("button", { name: "Add Starter Library" });
    await button.click();
    await expect(status(page)).toHaveText(/^Added Starter Library 1\.2\./);
    await expect(button).toBeHidden();
    await dialog(page).getByRole("button", { name: "Update" }).click();
    await expect(status(page)).toHaveText("Starter Library 1.2 is up to date.");
    await dialog(page).getByRole("button", { name: "Done" }).click();
    await sim.draw("d", 96, 96, 192, 96);
    if (!await sim.dialog.isVisible())
        await sim.click(144, 96);
    await expect(sim.dialog.locator("option", { hasText: "1N4007" })).toHaveCount(1);
    await expect(sim.dialog.locator("option", { hasText: "1N5822" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    // models are only offered for their type of part
    for (const [key, y, yes, no] of [["N", 192, "IRLZ44N", "IRF4905"], ["P", 288, "IRF4905", "IRLZ44N"], ["n", 384, "BC547B", "BC557B"],
                                     ["p", 480, "BC557B", "BC547B"], ["z", 576, "BZX79-C12", "1N4007"], ["l", 672, "default-led", "BZX79-C12"]] as const) {
        await sim.draw(key, 96, y, 192, y);
        await sim.dblclick(170, y);
        await expect(sim.dialog.locator("option", { hasText: yes })).toHaveCount(1);
        await expect(sim.dialog.locator("option", { hasText: no })).toHaveCount(0);
        await page.keyboard.press("Escape");
    }
});

test("a library from a server can be updated and removed", async ({ page }) => {
    let text = library("1.0", 40);
    await page.route("https://parts.example/**", r => r.fulfill({ body: text, headers: { "access-control-allow-origin": "*" } }));
    await add(page, "https://parts.example/lib.txt");
    await expect(status(page)).toHaveText("Added Test parts 1.0.");
    await dialog(page).getByRole("button", { name: "Update" }).click();
    await expect(status(page)).toHaveText("Test parts 1.0 is up to date.");
    text = library("1.1", 60);
    await dialog(page).getByRole("button", { name: "Update" }).click();
    await expect(status(page)).toHaveText("Updated Test parts 1.1.");
    page.once("dialog", d => d.accept());
    await dialog(page).getByRole("button", { name: "Remove" }).click();
    await expect(dialog(page)).toContainText("No libraries yet.");
    await page.reload();
    await page.waitForFunction(() => (window as any).__app?.mouse != null);
    expect(await page.evaluate(async () => (await indexedDB.databases()).map(d => d.name))).toContain("circuitjs-libraries");
});

test("a bad address or file gives an error and adds nothing", async ({ page }) => {
    await page.route("https://parts.example/**", r => r.abort());
    for (const [url, message] of [["https://parts.example/x.txt", "CORS"], ["data:,hello", "isn't a component library"],
                                  ["javascript:alert(1)", "Please enter"]]) {
        await add(page, url!);
        await expect(status(page)).toContainText(message!);
    }
    await expect(dialog(page)).toContainText("No libraries yet.");
});

test("names in a library are shown as text", async ({ sim, page }) => {
    const evil = "&lt;img src=x onerror=&quot;window.__injected=1&quot;&gt;";
    await add(page, dataUrl(library("1", 40).replace("Test parts", evil).replaceAll("LIBDIVIDER", evil)));
    await expect(dialog(page).locator(".libraryName")).toHaveText('<img src=x onerror="window.__injected=1"> 1');
    await dialog(page).getByRole("button", { name: "Done" }).click();
    await sim.menu("Tools", "Subcircuit/Model Manager...");
    await expect(sim.dialog.locator("option", { hasText: "LIBDIODE" })).toContainText("from library <img");
    expect(await page.evaluate(() => (window as any).__injected)).toBeUndefined();
});
