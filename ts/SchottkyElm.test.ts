import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { open, run, toXml } from "./scripts/circuit";
import { SchottkyElm } from "./SchottkyElm";

beforeEach(() => { vi.spyOn(console, "log").mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); });

// 10 V over 1k and the diode
const circuit = (volts: number, diode: string) => `<cir f="1" ts="5e-6" ic="10" cb="50" pb="50" vr="5" mts="5e-11">
<R x="96 96 48 96" f="0" wf="0" maxv="${volts}"/><r x="96 96 224 96" f="0" r="1000"/>${diode}<g x="224 224 224 256" f="0"/></cir>`;
const schottky = (app: any) => app.elmList.find((e: any) => e instanceof SchottkyElm);

describe("Schottky diode", () => {
    it("has a Schottky diode's forward voltage, and blocks", async () => {
        const drop = async (volts: number, elm: string) => {
            const app = await open(circuit(volts, elm));
            run(app, 1e-4, () => {});
            return app.elmList[2].getVoltageDiff();
        };
        const forward = await drop(10, `<Schottky x="224 96 224 224" f="0"/>`);
        // BAT85: n Vt ln(I/Is+1) + I Rs, at about 9.7 mA
        const i = (10 - forward) / 1000;
        expect(forward).toBeCloseTo(1.023 * .025865 * Math.log(i / 2.076e-7 + 1) + i * 2.326, 4);
        expect(forward).toBeLessThan(.35);
        expect(await drop(10, `<d x="224 96 224 224" f="2" mo="1N4148"/>`)).toBeGreaterThan(.6);
        expect(await drop(-10, `<Schottky x="224 96 224 224" f="0"/>`)).toBeCloseTo(-10, 2);
    });

    it("is saved and loaded as its own type, with its model", async () => {
        const app = await open(circuit(5, `<Schottky x="224 96 224 224" f="0" mo="1N5711"/>`));
        const xml = toXml(app);
        expect(xml).toMatch(/<Schottky [^>]*mo="1N5711"/);
        const again = schottky(await open(xml));
        expect(again.modelName).toBe("1N5711");
        const info: string[] = [];
        again.getInfo(info);
        expect(info[0]).toBe("Schottky diode (1N5711)");
        // the diode's shortcut stays the ordinary diode's
        expect(again.getShortcut()).toBe(0);
    });
});
