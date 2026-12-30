import { describe, it, expect, afterEach, vi } from "vitest";
import { makeApp, loadCircuit, startSimulator, runSimulator } from "./scripts/simHarness";
import { CirSim } from "./CirSim";
import { CircuitXMLDeserializer } from "./CircuitXMLDeserializer";
import { MosfetElm } from "./MosfetElm";
import { MosfetModel } from "./MosfetModel";
import { exportSpiceNetlist } from "./SpiceExporter";
import { TransistorModel } from "./TransistorModel";

const SUPPLY = 20;
// a MOSFET as a switch, with a load of `load` ohms at its drain.  The gate is driven by a square
// wave between the source's voltage and `drive` from it: off for the first 10us, then on.
// p channel is the same circuit upside down, with every voltage negative
const chopper = (p: boolean, model: string, { load = 1000, drive = 10, supply = SUPPLY } = {}) => {
    const s = p ? -1 : 1;
    return `<cir f="1" ts="1e-8"><mm nm="M" f="0" vt="2" be="10" sb="1" bd="1" ${model}/>
<f x="160 160 224 160" f="${p ? 1 : 0}" mo="M"/>
<g x="224 ${p ? 144 : 176} 224 208" f="0"/>
<r x="224 ${p ? 176 : 144} 224 64" f="0" r="${load}"/>
<R x="224 64 224 32" f="0" wf="0" maxv="${s * supply}"/>
<R x="160 160 48 160" f="0" wf="2" fr="50000" maxv="${drive / 2}" bias="${s * drive / 2}" phaseShift="${p ? 0 : 3.14159265358979}" dutyCycle="0.5"/>
</cir>`;
};

// run it, with [t, vgs, vds, id, vgs behind the gate's resistance] at n samples, as for n channel
async function run(p: boolean, text: string, stop: number, n: number) {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const app = await makeApp();
    app.gridSize = 16;
    MosfetModel.registry.reset();
    vi.useFakeTimers();
    loadCircuit(text, app);
    startSimulator(app, 1e-8);
    const m: any = app.elmList.find((e: any) => e instanceof MosfetElm);
    const src = p ? 2 : 1, drn = 3 - src, s = p ? -1 : 1;
    const rows = runSimulator(app, stop, n, () => [
        s * (m.nodes[0].v - m.nodes[src].v), s * (m.nodes[drn].v - m.nodes[src].v), -s * m.getCurrentIntoNode(drn), s * m.nodes[m.gateNode].v]);
    vi.useRealTimers();
    return { m, rows, app, at: (t: number) => rows.find(r => r[0]! >= t)! };
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

for (const p of [false, true])
    describe(p ? "p channel MOSFET" : "n channel MOSFET", () => {
        it("has the drain's series resistance on top of the channel's", async () => {
            const { at } = await run(p, chopper(p, `rd="0.05"`, { load: 20 }), 19e-6, 100);
            const [, vgs, vds, id] = at(15e-6);
            expect(vgs).toBeCloseTo(10, 6);
            expect(vds! / id!).toBeCloseTo(.05 + 1 / (10 * 8), 3);
            expect(at(5e-6)[2]).toBeCloseTo(SUPPLY, 3);
        });

        it("charges its gate through the gate's series resistance", async () => {
            // the drain is held at the source's voltage
            const { at } = await run(p, chopper(p, `rg="100" cgs="8e-9" cgd="2e-9" bd="0"`, { load: 1e-3, supply: 0 }), 12e-6, 1200);
            // 100 ohms * 10nF after it's turned on
            expect(at(11e-6)[4]! / 10).toBeCloseTo(1 - Math.exp(-1), 1);
        });

        it("has Cgs at the source and Cgd at the drain", async () => {
            // stays off, so the drain only moves if it's coupled to the gate
            const swing = async (caps: string) => {
                const { rows } = await run(p, chopper(p, caps, { drive: 1.5 }), 12e-6, 1200);
                return Math.max(...rows.map(r => Math.abs(r[2]! - SUPPLY)));
            };
            expect(await swing(`cgs="1e-9"`)).toBeLessThan(.01);
            expect(await swing(`cgd="1e-9"`)).toBeGreaterThan(1);
        });

        it("has Cds between the drain and source", async () => {
            // turns off at 20us, and then the drain rises with 1000 ohms * 1nF
            const { at } = await run(p, chopper(p, `cds="1e-9"`), 25e-6, 2500);
            expect(at(19e-6)[2]).toBeLessThan(.1);
            expect(at(21e-6)[2]! / SUPPLY).toBeCloseTo(1 - Math.exp(-1), 1);
            expect(at(24.9e-6)[2]! / SUPPLY).toBeGreaterThan(.98);
        });

        it("has the model's own body diode, in front of the drain's resistance", async () => {
            // reverse supply: 1A through the diode
            const is = 1e-9, n = 1.5;
            const { at } = await run(p, chopper(p, `rd="0.5" dis="${is}" dn="${n}"`, { load: 20, supply: -21 }), 9e-6, 100);
            const [, , vds, id] = at(8e-6);
            expect(-vds!).toBeCloseTo(n * .025865 * Math.log(-id! / is), 2);
            expect(-id!).toBeCloseTo((21 + vds!) / 20, 3);
        });

        it("breaks down at the body diode's breakdown voltage", async () => {
            const { at } = await run(p, chopper(p, `dbv="40"`, { load: 4000, supply: 60 }), 9e-6, 100);
            expect(at(8e-6)[2]).toBeCloseTo(40, 1);
        });
    });

describe("MosfetModel", () => {
    const xmlOf = (m: { dumpXml(doc: Document): void }) => {
        const doc = new DOMParser().parseFromString("<cir/>", "text/xml");
        m.dumpXml(doc);
        return doc.documentElement.children[0]!;
    };

    it("saves and loads everything, but leaves out what isn't used", async () => {
        const app = await makeApp();
        const m = new MosfetModel();
        m.name = "Full";
        const plain = ["cds", "rd", "rg", "dis", "dn", "dbv"].filter(a => xmlOf(m).getAttribute(a) != null);
        expect(plain).toEqual([]);
        Object.assign(m, { capGS: 1, capGD: 2, capDS: 3, resD: 4, resG: 5, bodySatCur: 6, bodyEmissionCoeff: 7, bodyBreakdown: 8 });
        const elem = xmlOf(m), xml = new CircuitXMLDeserializer(app), back = new MosfetModel();
        xml.parseChildElement(elem);
        back.undumpXml(xml);
        back.name = m.name;
        for (const x of [back, Object.assign(new MosfetModel(m), { name: m.name })])
            expect(new XMLSerializer().serializeToString(xmlOf(x))).toBe(new XMLSerializer().serializeToString(elem));
    });

    it("isn't taken for the simple model of an old file", async () => {
        await makeApp();
        MosfetModel.registry.setGlobal(Object.assign(new MosfetModel(), { name: "A", threshold: 3, beta: 4, resD: 1 }));
        expect(MosfetModel.getModelWithParameters(3, 4, false, true, true, false, false, false).name).not.toBe("A");
    });

    it("exports the resistances, capacitances and body diode to SPICE", async () => {
        const { app } = await run(false, chopper(false, `rd="0.05" rg="3" cgs="1e-9" cgd="2e-10" cds="3e-10" dis="1e-9" dn="1.5" dbv="40"`), 1e-6, 1);
        const { text } = exportSpiceNetlist(app.elmList);
        expect(text).toMatch(/^RDM1 \S+ M1_d 0?\.?50?m?/m);
        expect(text).toMatch(/^RGM1 \S+ M1_g 3$/m);
        expect(text).toMatch(/^M1 M1_d M1_g 0 0 /m);
        expect(text).toMatch(/^D1 0 (?!M1_d)\S+ /m);
        expect(text).toMatch(/BV=40/);
        expect(text).toMatch(/\.model \S+ NMOS.* IS=0/);
    });
});

describe("TransistorModel", () => {
    it("gives a transistor its beta when it's chosen, if it has one", async () => {
        await makeApp();
        const [a, b] = [["HasBeta", 250], ["NoBeta", 0]].map(([name, betaF]) => Object.assign(new TransistorModel("x", 1e-14), { name, betaF }));
        const e = CirSim.constructElement("NTransistorElm", 0, 0) as any;
        expect(e.beta).toBe(100);
        e.newModelCreated(a);
        expect(e.beta).toBe(250);
        e.newModelCreated(b);
        expect(e.beta).toBe(250);
    });
});

describe("models for one kind of channel", () => {
    async function setup() {
        vi.spyOn(console, "log").mockImplementation(() => {});
        await makeApp();
        MosfetModel.registry.reset();
        MosfetElm.lastModelName = MosfetElm.lastPModelName = "default";
        const { JfetElm } = await import("./JfetElm");
        const add = (name: string, channel: "" | "n" | "p", jfet = false) => {
            const m = Object.assign(new MosfetModel(), { name, channel });
            MosfetModel.registry.setGlobal(jfet ? m.setJfet() : m);
            return m;
        };
        const models = { n: add("N1", "n"), p: add("P1", "p"), both: add("B1", ""), jn: add("JN1", "n", true), jp: add("JP1", "p", true) };
        const offered = (e: any) => { e.getEditInfo(0); return e.models.map((m: MosfetModel) => m.name).filter((n: string) => /^[A-Z]/.test(n)); };
        return { JfetElm, models, offered };
    }
    const choose = (e: any, name: string) => {
        const ei = e.getEditInfo(0);
        const i = e.models.findIndex((m: MosfetModel) => m.name === name);
        e.setEditValue(0, { ...ei, choice: { getSelectedIndex: () => i } });
    };

    it("are only offered for that kind", async () => {
        const { JfetElm, offered } = await setup();
        expect(offered(new MosfetElm(0, 0, false))).toEqual(["B1", "N1"]);
        expect(offered(new MosfetElm(0, 0, true))).toEqual(["B1", "P1"]);
        expect(offered(new JfetElm(0, 0, false))).toEqual(["JN1"]);
        expect(offered(new JfetElm(0, 0, true))).toEqual(["JP1"]);
    });

    it("still work in a circuit that has one in the other kind", async () => {
        const { models, offered } = await setup();
        const e: any = new MosfetElm(0, 0, false);
        e.newModelCreated(models.p);
        expect(e.model).toBe(models.p);
        expect(offered(e)).toEqual(["B1", "N1", "P1"]);
        choose(e, "N1");
        expect(offered(e)).toEqual(["B1", "N1"]);
    });

    it("don't become the other kind's model for new parts", async () => {
        const { models } = await setup();
        choose(new MosfetElm(0, 0, false), "N1");
        expect(new MosfetElm(0, 0, false).modelName).toBe("N1");
        expect(new MosfetElm(0, 0, true).modelName).toBe("default");
        choose(new MosfetElm(0, 0, true), "P1");
        expect(new MosfetElm(0, 0, true).modelName).toBe("P1");
        expect(new MosfetElm(0, 0, false).modelName).toBe("N1");
        // even if it's changed to one for the other
        models.n.channel = "p";
        expect(new MosfetElm(0, 0, false).modelName).toBe("default");
        MosfetElm.lastModelName = MosfetElm.lastPModelName = "default";
    });

    it("are saved, copied and edited", async () => {
        const { models } = await setup();
        const xml = (m: MosfetModel) => {
            const doc = new DOMParser().parseFromString("<cir/>", "text/xml");
            m.dumpXml(doc);
            return doc.documentElement.firstElementChild!;
        };
        expect(xml(models.p).getAttribute("ch")).toBe("p");
        expect(xml(models.both).hasAttribute("ch")).toBe(false);
        for (const [ch, want] of [["p", "p"], ["n", "n"], ["x", ""], ["", ""]] as const) {
            const elem = xml(models.both);
            elem.setAttribute("ch", ch);
            const d = new CircuitXMLDeserializer(CirSim.theApp);
            d.parseChildElement(elem);
            const m = new MosfetModel();
            m.undumpXml(d);
            expect(m.channel).toBe(want);
        }
        expect(new MosfetModel(models.p).channel).toBe("p");
        // and an old circuit's part never gets one of them
        Object.assign(models.p, { threshold: 7, beta: 8 });
        expect(MosfetModel.getModelWithParameters(7, 8, false, true, true, false, false, false)).not.toBe(models.p);
    });
});
