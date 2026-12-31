import { describe, it, expect, afterEach, vi } from "vitest";
import { makeApp, loadCircuit, startSimulator, runSimulator } from "./scripts/simHarness";
import { MosfetElm } from "./MosfetElm";
import { MosfetModel } from "./MosfetModel";

const SUPPLY = 20;
// a MOSFET with 1k from its drain to the supply.  The gate gets a square wave of 1.5V, less than the
// threshold, so it stays off, and the drain only moves if it's coupled to the gate.
// p channel is the same circuit upside down, with every voltage negative
const circuit = (p: boolean, caps: string) => {
    const s = p ? -1 : 1;
    return `<cir f="1" ts="1e-8"><mm nm="M" f="0" vt="2" be="10" sb="1" bd="1" ${caps}/>
<f x="160 160 224 160" f="${p ? 1 : 0}" mo="M"/>
<g x="224 ${p ? 144 : 176} 224 208" f="0"/>
<r x="224 ${p ? 176 : 144} 224 64" f="0" r="1000"/>
<R x="224 64 224 32" f="0" wf="0" maxv="${s * SUPPLY}"/>
<R x="160 160 48 160" f="0" wf="2" fr="50000" maxv=".75" bias="${s * .75}" phaseShift="${p ? 0 : Math.PI}" dutyCycle="0.5"/>
</cir>`;
};

// how far the drain moves, and the most current into the source and drain
async function run(p: boolean, caps: string) {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const app = await makeApp();
    app.gridSize = 16;
    MosfetModel.registry.reset();
    vi.useFakeTimers();
    loadCircuit(circuit(p, caps), app);
    startSimulator(app, 1e-8);
    const m: MosfetElm = app.elmList.find((e: any) => e instanceof MosfetElm);
    const source = p ? 2 : 1, drain = p ? 1 : 2;
    const rows = runSimulator(app, 12e-6, 1200, () => [
        Math.abs(m.nodes[drain]!.v - m.nodes[source]!.v) - SUPPLY, m.getCurrentIntoNode(source), m.getCurrentIntoNode(drain),
        [0, 1, 2].reduce((sum, n) => sum + m.getCurrentIntoNode(n), 0)]);
    const most = (i: number) => Math.max(...rows.map(r => Math.abs(r[i]!)));
    return { swing: most(1), source: most(2), drain: most(3), sum: most(4) };
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("MOSFET gate capacitances", () => {
    for (const p of [false, true]) {
        const type = p ? "p channel" : "n channel";
        it(`${type}: Cgs is at the source`, async () => {
            const r = await run(p, `cgs="1e-9"`);
            expect(r.swing).toBeLessThan(.01);
            expect(r.source).toBeGreaterThan(1e-3);
            expect(r.drain).toBeLessThan(1e-6);
            expect(r.sum).toBeLessThan(1e-9);
        });

        it(`${type}: Cgd is at the drain`, async () => {
            const r = await run(p, `cgd="1e-9"`);
            expect(r.swing).toBeGreaterThan(1);
            expect(r.drain).toBeGreaterThan(1e-3);
            expect(r.source).toBeLessThan(1e-6);
            expect(r.sum).toBeLessThan(1e-9);
        });
    }

    // a half bridge.  The driver of its upper gate floats on the source, and so does the
    // capacitor of its supply, which is charged through a diode
    it.each([["1e-10", 24], ["0", 24], ["1e-10", 100]])("converge when the gate and source move together, with Cgd %s at %d V", async (cgd, volts) => {
        vi.spyOn(console, "log").mockImplementation(() => {});
        const app = await makeApp();
        app.gridSize = 16;
        MosfetModel.registry.reset();
        vi.useFakeTimers();
        loadCircuit(`<cir f="1" ts="1e-8"><mm nm="M" f="0" vt="3" be="20" la="0" cgs="1e-9" cgd="${cgd}" sb="1" bd="1"/>
<f x="448 160 496 160" f="0" mo="M"/><f x="448 224 496 224" f="0" mo="M"/><g x="448 224 448 240" f="0"/>
<R x="496 144 496 96" f="0" wf="0" maxv="${volts}"/><w x="496 176 496 192" f="0"/><w x="496 192 496 208" f="0"/><g x="496 240 496 272" f="0"/>
<v x="448 192 448 160" f="0" wf="2" fr="100000" maxv="6" bias="6" ir="10" phaseShift="3.14159"/><w x="448 192 496 192" f="0"/>
<R x="256 48 192 48" f="0" wf="0" maxv="12"/><d x="256 48 384 48" f="2" mo="default"/><w x="384 48 576 48" f="0"/>
<c x="576 48 576 192" f="0" c="1e-7" iv="0" sr="0"/><w x="496 192 576 192" f="0"/>
<l x="576 192 688 192" f="0" l="0.0001" ic="0" i="0"/><r x="688 192 688 256" f="0" r="4"/><g x="688 256 688 272" f="0"/></cir>`, app);
        startSimulator(app, 1e-8);
        // (it stops the simulator if it doesn't converge)
        const upper: MosfetElm = app.elmList[0];
        const out = runSimulator(app, 3e-5, 300, () => [upper.nodes[1].v]).map(r => r[1]);
        expect(Math.max(...out)).toBeGreaterThan(volts * .95);
        expect(Math.min(...out)).toBeLessThan(0);
    });
});
