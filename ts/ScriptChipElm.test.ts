import { describe, it, expect, vi, afterEach } from "vitest";
import { makeApp, loadCircuit, startSimulator, runSimulator } from "./scripts/simHarness";
import { CircuitElm } from "./CircuitElm";

const xmlText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const model = (name: string, left: string, right: string, script: string) =>
    `<scm nm="${name}" f="0" l="${left}" r="${right}">${xmlText(script)}</scm>`;
// a chip at 0,0 has its left pins at x=0 and its right ones at x=128, 32 apart
const chip = (name: string, extra = "") => `<ScriptChip x="0 0 32 0" f="0" mo="${name}"${extra}/>`;
const circuit = (body: string) => `<cir f="1" ts="1e-6">${body}</cir>`;
// a DC source from ground to a point
const supply = (x: number, y: number, volts: number) => `<R x="${x} ${y} ${x - 32} ${y}" f="0" wf="0" maxv="${volts}"/>`;
const load = (x: number, y: number, ohms: number) => `<r x="${x} ${y} ${x + 64} ${y}" f="0" r="${ohms}"/><g x="${x + 64} ${y} ${x + 96} ${y}" f="0"/>`;

async function start(text: string, timeStep = 1e-6) {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const app = await makeApp();
    CircuitElm.setDecimalDigits(3, false, false);
    CircuitElm.setDecimalDigits(1, true, false);
    app.gridSize = 16;
    vi.useFakeTimers();
    loadCircuit(text, app);
    startSimulator(app, timeStep);
    const e = app.elmList.find((x: any) => x.getXmlDumpType() === "ScriptChip");
    const info = () => { const a: string[] = []; e.getInfo(a); return a.join("; "); };
    const run = (time: number, samples = 10, read: () => (number | null)[] = () => [0]) => runSimulator(app, time, samples, read);
    return { app, e, info, run };
}

afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("scripted chips", () => {
    it("drive a pin through a resistance", async () => {
        const { e, run, info } = await start(circuit(model("m", "IN", "OUT", "function step() { drive(OUT, 2 * v(IN), 100); }") +
            chip("m") + supply(0, 0, 3) + load(128, 0, 200)));
        run(1e-4);
        expect(e.nodes[1].v).toBeCloseTo(4, 4);
        expect(e.getCurrentIntoNode(1)).toBeCloseTo(.02, 5);
        expect(info()).toMatch(/IN = 3 V.*OUT = 4 V/);
        expect(info()).not.toMatch(/error/);
    });

    it("connect pins, and the current that goes in comes out", async () => {
        const { e, run } = await start(circuit(model("m", "A", "B", "let x = 0; function step() { connect(A, B, 100); x = i(A); current(B, A, 0.01); }") +
            chip("m") + supply(0, 0, 10) + load(128, 0, 100)));
        run(1e-4);
        // 10 V over 200 ohms, less the 10 mA going back through the first 100
        expect(e.nodes[1].v).toBeCloseTo((10 - 1) / 2, 4);
        expect(e.getCurrentIntoNode(0) + e.getCurrentIntoNode(1)).toBeCloseTo(0, 6);
        expect(e.script.save()[0]).toBeCloseTo(.045, 5);
        expect(e.getPower()).toBeCloseTo((10 - 4.5) * .045, 4);
    });

    it("leave pins open that aren't connected", async () => {
        const { e, run } = await start(circuit(model("m", "A", "B,C", "function step() { if (time < 50e-6) connect(A, B); }") +
            chip("m") + supply(0, 0, 10) + load(128, 0, 1000)));
        const samples = run(1e-4, 100, () => [e.nodes[1].v]);
        expect(samples.find(s => s[0]! > 4e-5)![1]).toBeCloseTo(9.99, 2);
        expect(e.nodes[1].v).toBeCloseTo(0, 5);
        expect(e.nodes[2].v).toBeCloseTo(0, 5);
    });

    it("know the time and the timestep", async () => {
        const { e, run } = await start(circuit(model("m", "A", "B", "let t = 0, n = 0; function step() { t += dt; n++; drive(B, time * 1e4); }") + chip("m")));
        run(1e-4);
        const [t, n] = e.script.save();
        expect(t).toBeCloseTo(e.variables[0], 12);
        expect(n).toBeGreaterThan(50);
        expect(e.nodes[1].v).toBeCloseTo(t * 1e4, 1);
    });

    it("say what's wrong, and do nothing", async () => {
        for (const [script, message] of [["function step() { drive(OUT, 5) + ; }", /line 1: unexpected/],
            ["function step() {\n  drive(OUT, 5);\n  if (time > 2e-5) drive(7, 1);\n}", /line 3: 7 isn't a pin/],
            ["function step() { drive(OUT, 1/0); }", /isn't a number/], ["function step() { while (1); }", /takes too long/],
            ["function step() { connect(IN, OUT, -5); }", /resistance can't be -5/],
            ["function step() { for (let k = 0; k < 5000; k++) connect(IN, OUT); }", /too many connections/]] as [string, RegExp][]) {
            const { e, run, info } = await start(circuit(model("m", "IN", "OUT", script) + chip("m") + load(128, 0, 100)));
            run(1e-4);
            expect(info(), script).toMatch(message);
            expect(e.nodes[1].v).toBeCloseTo(0, 6);
            vi.useRealTimers();
        }
    });

    it("say what's wrong with their pins", async () => {
        for (const [left, right, message] of [["A", "A", /two pins called A/], ["/A", "B", /pin name/], ["", "", /no pins/], ["time", "B", /./]] as [string, string, RegExp][]) {
            const { ScriptModel } = await import("./ScriptModel");
            const m = new ScriptModel();
            m.leftPins = left ? [left] : [];
            m.rightPins = right ? [right] : [];
            m.script = "function step() {}";
            m.compile();
            if (left !== "time")
                expect(m.error).toMatch(message);
        }
    });

    it("are saved with their script and state", async () => {
        const script = "let n = 0;\nfunction step() {\n  if (n < 20 && v(IN) > 1) n++;\n  drive(OUT, n);\n}";
        const text = circuit(model("m", ",IN", "OUT", script) + chip("m") + supply(0, 32, 3) + load(128, 0, 200));
        const { e, run } = await start(text);
        run(1e-4);
        expect(e.script.save()).toEqual([20]);
        const doc = document.implementation.createDocument(null, "cir", null), elem = doc.createElement("ScriptChip");
        e.dumpXml(doc, elem);
        e.dumpXmlState(doc, elem);
        doc.documentElement.appendChild(elem);
        const { CircuitXMLSerializer } = await import("./CircuitXMLSerializer");
        const saved = CircuitXMLSerializer.prettyPrint(doc);
        elem.setAttribute("x", "0 0 32 0");
        vi.useRealTimers();
        vi.stubEnv("RESET", "0");
        const again = await start(circuit(CircuitXMLSerializer.prettyPrint(doc).replace(/<\/?cir>/g, "") + load(128, 0, 200)));
        expect(saved.includes("<scm")).toBe(true);
        expect(again.e.model.script).toBe(script);
        expect(again.e.pins.map((p: any) => p.pos)).toEqual([1, 0]);
        // the input isn't there any more, so this is only the state
        again.run(1e-5);
        expect(again.e.script.save()).toEqual([20]);
        expect(again.e.variables[0]).toBeGreaterThan(1e-4);
        expect(again.e.nodes[1].v).toBeCloseTo(20 * 200 / 201, 3);
        again.e.reset();
        again.run(1e-5);
        expect(again.e.script.save()).toEqual([0]);
    });

    it("ignore a state that isn't theirs", async () => {
        for (const ss of ["x", "[]", "[[0,0],[1],[[9,9,1,1]]]", "[[0,0],[1],[[0,1,-5,1]]]", "[[0,null],[1],[]]", "{}", "null"]) {
            const { e, run, info } = await start(circuit(model("m", "IN", "OUT", "let n = 3; function step() { drive(OUT, n); }") +
                chip("m", ` ss='${ss}'`) + load(128, 0, 1e6)));
            run(1e-5);
            expect(e.nodes[1].v, ss).toBeCloseTo(3, 3);
            expect(info()).not.toMatch(/error/);
            vi.useRealTimers();
        }
    });
});

describe("the built-in models", () => {
    it("default is an inverter with a Schmitt trigger", async () => {
        const { e, run } = await start(circuit(chip("default") + `<R x="0 0 -32 0" f="0" wf="3" maxv="5" fr="1000"/>` + load(128, 0, 1e5)), 1e-6);
        const samples = run(2e-3, 2000, () => [e.nodes[0].v, e.nodes[1].v]);
        // (it starts with the output at 0, before the script has run)
        const flips = samples.slice(10).flatMap((s, i) => i > 0 && Math.abs(s[2]! - samples[i + 9][2]!) > 2 ? [s] : []);
        expect(flips.length).toBeGreaterThanOrEqual(2);
        for (const [, vin, vout] of flips)
            expect(vin!).toBeCloseTo(vout! < 2.5 ? 3 : 2, 1);
    });

    it("half-bridge-driver never has both outputs on, and leaves a dead time", async () => {
        // pins: VCC HIN LIN COM on the left, VB HO VS LO on the right.  VS is at 100 V
        const { e, run, info } = await start(circuit(chip("half-bridge-driver") + supply(0, 0, 12) +
            `<R x="0 32 -32 32" f="0" wf="2" maxv="2.5" bias="2.5" fr="100000"/>` +
            `<R x="0 64 -32 64" f="0" wf="2" maxv="2.5" bias="2.5" fr="100000" phaseShift="3.14159265"/>` +
            `<g x="0 96 -32 96" f="0"/>` + `<R x="128 0 160 0" f="0" wf="0" maxv="112"/><R x="128 64 160 64" f="0" wf="0" maxv="100"/>`), 1e-8);
        const samples = run(4e-5, 4000, () => [e.nodes[1].v, e.nodes[2].v, e.nodes[5].v - e.nodes[6].v, e.nodes[7].v]);
        expect(info()).not.toMatch(/error/);
        expect(Math.max(...samples.map(s => s[3]!))).toBeCloseTo(12, 1);
        expect(Math.max(...samples.map(s => s[4]!))).toBeCloseTo(12, 1);
        expect(samples.some(s => s[3]! > 1 && s[4]! > 1)).toBe(false);
        // from one output going off to the other going on
        const gaps: number[] = [];
        let off = -1;
        samples.forEach((s, i) => {
            if (i === 0) return;
            const on = (x: (number | null)[]) => x[3]! > 6 || x[4]! > 6;
            if (on(samples[i - 1]) && !on(s)) off = s[0]!;
            if (!on(samples[i - 1]) && on(s) && off >= 0) gaps.push(s[0]! - off);
        });
        expect(gaps.length).toBeGreaterThan(4);
        for (const g of gaps)
            expect(g).toBeCloseTo(300e-9, 7);
    });
});
