import { describe, it, expect, beforeAll, afterEach, vi } from "vitest";
import { breakdownVoltage, diodeFromDatasheet, forwardVoltage, mosfetFromDatasheet, onResistance, parseDatasheetValue, type MosfetData } from "./DatasheetModels";
import { Diode } from "./Diode";
import { DiodeModel } from "./DiodeModel";
import { CircuitElm } from "./CircuitElm";
import { MosfetElm } from "./MosfetElm";
import { MosfetModel } from "./MosfetModel";
import { loadCircuit, makeApp, runSimulator, startSimulator } from "./scripts/simHarness";

beforeAll(async () => { await makeApp(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("parseDatasheetValue", () => {
    it("takes numbers in the field's unit, or with a prefix of their own", () => {
        const cases: [string, string, number][] = [["22", "mΩ", .022], ["22m", "mΩ", .022], ["22 mΩ", "mΩ", .022], ["0,022k", "mΩ", 22], ["22mohm", "mΩ", .022],
            ["1470", "pF", 1470e-12], ["1.47n", "pF", 1.47e-9], ["1.47 nF", "pF", 1.47e-9], ["1.47e-9", "pF", 1.47e-9], ["2.5", "V", 2.5], ["2,5 V", "V", 2.5],
            ["500mV", "V", .5], ["100", "mA", .1], ["1A", "mA", 1], ["48", "nC", 48e-9], ["48nC", "nC", 48e-9], ["3.2", "Ω", 3.2], [".5", "Ω", .5], ["", "V", 0], ["22 Ω", "mΩ", 22]];
        for (const [s, unit, v] of cases)
            expect(parseDatasheetValue(s, unit), s).toBe(v);
        for (const s of ["x", "1.2.3", "-5", "1-2", "2x", "5F"])
            expect(parseDatasheetValue(s, "V"), s).toBeNaN();
    });
});

describe("diodeFromDatasheet", () => {
    const real = new DiodeModel(3e-9, .4, 1.8, 0, null);
    const point = (i: number) => ({ v: forwardVoltage(real, i), i });

    it("finds the diode that three forward voltages are from", () => {
        const { model, checks } = diodeFromDatasheet({ kind: "silicon", forward: [point(.1), point(.001), point(1)] });
        expect(model.emissionCoefficient).toBeCloseTo(1.8, 3);
        expect(model.seriesResistance).toBeCloseTo(.4, 3);
        expect(model.saturationCurrent / 3e-9).toBeCloseTo(1, 1);
        expect(checks).toHaveLength(3);
    });

    it("goes through every forward voltage if there are one or two, for all kinds", () => {
        const cases: [any, [number, number][]][] = [
            ["silicon", [[.7, .01]]], ["silicon", [[.62, .005], [.72, .01]]], ["silicon", [[.55, .001], [.65, .01]]],
            ["schottky", [[.6, 1], [.9, 3.1]]], ["schottky", [[.45, 1]]], ["led", [[1.8, .002], [2, .02]]], ["led", [[2.7, .005], [3.1, .02]]], ["zener", [[.9, .01]]]];
        for (const [kind, points] of cases) {
            const { model, checks } = diodeFromDatasheet({ kind, forward: points.map(([v, i]) => ({ v, i })) });
            for (const c of checks)
                expect(c.got, `${kind} ${c.label}`).toBeCloseTo(c.wanted, 3);
            expect(model.seriesResistance).toBeGreaterThanOrEqual(0);
            expect(model.emissionCoefficient).toBeGreaterThanOrEqual(1);
        }
    });

    it("puts a steep rise down to the series resistance", () => {
        const { model } = diodeFromDatasheet({ kind: "schottky", forward: [{ v: .6, i: 1 }, { v: .9, i: 3 }] });
        expect(model.emissionCoefficient).toBe(1.05);
        expect(model.seriesResistance).toBeGreaterThan(.12);
        expect(model.seriesResistance).toBeLessThan(.15);
    });

    it("breaks down where the datasheet says, in the simulator's diode", () => {
        const { model, checks } = diodeFromDatasheet({ kind: "zener", forward: [{ v: .9, i: .01 }], breakdown: 12, breakdownCurrent: .02 });
        const d = new Diode(CircuitElm.sim);
        d.setup(model);
        expect(breakdownVoltage(model, .02)).toBeCloseTo(12, 6);
        expect(checks.at(-1)).toMatchObject({ wanted: 12 });
        expect(d.calculateCurrent(-(12 - .02 * model.seriesResistance))).toBeCloseTo(-.02, 5);
    });

    it("says what's wrong with the values", () => {
        const bad = (forward: [number, number][], more = {}) => () => diodeFromDatasheet({ kind: "silicon", forward: forward.map(([v, i]) => ({ v, i })), ...more });
        expect(bad([])).toThrow("enter the forward voltage");
        expect(bad([[.7, 0]])).toThrow("needs the current");
        expect(bad([[.7, .01], [.6, .1]])).toThrow("rise with the current");
        expect(bad([[.7, .01]], { breakdown: .01, breakdownCurrent: 1 })).toThrow("too low");
    });
});

describe("mosfetFromDatasheet", () => {
    const base: MosfetData = { vth: 1.5, ron: [{ r: .022, vgs: 10 }, { r: .025, vgs: 5 }] };

    it("fits both on resistances", () => {
        const { model, checks } = mosfetFromDatasheet({ ...base, ron: [...base.ron].reverse() });
        expect(onResistance(model, 10)).toBeCloseTo(.022, 9);
        expect(onResistance(model, 5)).toBeCloseTo(.025, 9);
        expect(model.resD).toBeGreaterThan(.015);
        for (const c of checks)
            expect(c.got).toBeCloseTo(c.wanted, 9);
    });

    it("uses the transconductance if there's one on resistance", () => {
        const { model, checks } = mosfetFromDatasheet({ vth: 4, ron: [{ r: .044, vgs: 10 }], gfs: 21, gfsCurrent: 16 });
        expect(model.beta).toBeCloseTo(21 * 21 / 32, 9);
        for (const c of checks)
            expect(c.got).toBeCloseTo(c.wanted, 9);
        // too low to go with the on resistance
        const low = mosfetFromDatasheet({ vth: 4, ron: [{ r: .044, vgs: 10 }], gfs: 1, gfsCurrent: 16 });
        expect(onResistance(low.model, 10)).toBeCloseTo(.044, 9);
        expect(low.notes.join()).toMatch("isn't used");
    });

    it("keeps to the lower on resistance if the other can't be met", () => {
        const { model, notes } = mosfetFromDatasheet({ vth: 1.5, ron: [{ r: .02, vgs: 10 }, { r: .2, vgs: 4.5 }] });
        expect([model.resD, +onResistance(model, 10).toFixed(9)]).toEqual([0, .02]);
        expect(notes.join()).toMatch("higher threshold voltage");
    });

    it("takes the capacitances from the datasheet's three", () => {
        const { model } = mosfetFromDatasheet({ ...base, ciss: 1470e-12, coss: 360e-12, crss: 88e-12, gateResistance: 3 });
        expect([model.capGS, model.capGD, model.capDS].map(c => Math.round(c * 1e12))).toEqual([1382, 88, 272]);
        expect(model.resG).toBe(3);
    });

    it("says what's wrong with the values", () => {
        const bad = (more: Partial<MosfetData>) => () => mosfetFromDatasheet({ ...base, ...more });
        expect(bad({ ron: [] })).toThrow("enter the on resistance");
        expect(bad({ ron: [{ r: .02, vgs: 0 }] })).toThrow("needs the gate-source voltage");
        expect(bad({ vth: 6 })).toThrow("above the threshold");
        expect(bad({ ron: [{ r: .02, vgs: 10 }, { r: .01, vgs: 5 }] })).toThrow("higher at the lower");
        expect(bad({ gfs: 5 })).toThrow("drain current");
        expect(bad({ qg: 1e-8, qgVgs: 5 })).toThrow("all four");
        expect(bad({ qg: 1e-8, qgVgs: 5, qgd: 9.9e-9, qgVds: 10 })).toThrow("too high");
        expect(bad({ ciss: 1e-9 })).toThrow("reverse transfer");
        expect(bad({ crss: 1e-9 })).toThrow("needs the input");
        expect(bad({ ciss: 1e-9, crss: 1e-10, coss: 1e-11 })).toThrow("output capacitance");
        expect(bad({ vsd: 1 })).toThrow("body diode");
    });

    // the test circuits of a datasheet
    for (const p of [false, true])
        it(`behaves as the datasheet says in the simulator (${p ? "p" : "n"} channel)`, async () => {
            const { model } = mosfetFromDatasheet({ ...base, gateResistance: 2, qg: 48e-9, qgVgs: 5, qgd: 20e-9, qgVds: 40, coss: 4e-10, vdss: 55, vsd: .9, vsdCurrent: 5 });
            vi.spyOn(console, "log").mockImplementation(() => {});
            const app = await makeApp();
            app.gridSize = 16;
            MosfetModel.registry.setGlobal(Object.assign(model, { name: "M" }));
            vi.useFakeTimers();
            const s = p ? -1 : 1, STEP = 1e-8;
            // 40V, 4 ohm load.  The gate goes to 5V through 50 ohms after 2us
            loadCircuit(`<cir f="1" ts="${STEP}">
<f x="160 160 224 160" f="${p ? 1 : 0}" mo="M"/>
<g x="224 ${p ? 144 : 176} 224 208" f="0"/>
<r x="224 ${p ? 176 : 144} 224 64" f="0" r="4"/>
<R x="224 64 224 32" f="0" wf="0" maxv="${s * 40}"/>
<r x="160 160 96 160" f="0" r="50"/>
<R x="96 160 48 160" f="0" wf="2" fr="10000" maxv="2.5" bias="${s * 2.5}" phaseShift="${(p ? 0 : Math.PI) + 2 * Math.PI * .48}" dutyCycle="0.5"/>
</cir>`, app);
            startSimulator(app, STEP);
            const e: any = app.elmList.find((x: any) => x instanceof MosfetElm);
            const src = p ? 2 : 1, drn = 3 - src;
            const rows = runSimulator(app, 40e-6, 4000, () => [
                -s * e.getCurrentIntoNode(0), s * (e.nodes[0].v - e.nodes[src].v), s * (e.nodes[drn].v - e.nodes[src].v), -s * e.getCurrentIntoNode(drn)]);
            // (from just before it's turned on, when the supply has charged the capacitances)
            const charge = rows.slice(180).reduce((q, r) => q + r[1]! * STEP, 0), last = rows.at(-1)!;
            expect(rows[50]![3]).toBeCloseTo(40, 1);
            expect(last[2]).toBeCloseTo(5, 3);
            expect(charge / 48e-9).toBeCloseTo(1, 1);
            expect(Math.abs(charge / 48e-9 - 1)).toBeLessThan(.03);
            expect(last[3]! / last[4]!).toBeCloseTo(.025, 3);
        });
});
