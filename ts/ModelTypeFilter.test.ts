import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { makeApp } from "./scripts/simHarness";
import { CirSim } from "./CirSim";
import { CircuitXMLDeserializer } from "./CircuitXMLDeserializer";
import { diodeFromDatasheet } from "./DatasheetModels";
import { DiodeElm } from "./DiodeElm";
import { DiodeModel, type DiodeType } from "./DiodeModel";
import { JfetElm } from "./JfetElm";
import { LEDElm } from "./LEDElm";
import { MosfetElm } from "./MosfetElm";
import { MosfetModel } from "./MosfetModel";
import { OptocouplerElm } from "./OptocouplerElm";
import { importSpiceModels } from "./SpiceModelImport";
import { SchottkyElm } from "./SchottkyElm";
import { TransistorElm } from "./TransistorElm";
import { TransistorModel, type TransistorType } from "./TransistorModel";
import { VaractorElm } from "./VaractorElm";
import { ZenerElm } from "./ZenerElm";

beforeEach(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    await makeApp();
    DiodeModel.registry.reset();
    TransistorModel.registry.reset();
    for (const [name, type, bv] of [["Si", "silicon", 100], ["Sky", "schottky", 40], ["Led", "led", 5], ["Zen", "zener", 12], ["Any", "", 0], ["AnyBv", "", 9]] as [string, DiodeType, number][])
        DiodeModel.registry.setGlobal(Object.assign(new DiodeModel(1e-9, 0, 1.5, bv, null).setType(type), { name }));
    for (const [name, type] of [["Qn", "npn"], ["Qp", "pnp"], ["Q", ""]] as [string, TransistorType][])
        TransistorModel.registry.setGlobal(Object.assign(new TransistorModel(name, 1e-14), { name, type }));
});
afterEach(() => { vi.restoreAllMocks(); });

// the models a part's dialog offers: ours, and the built-in ones
function offered(e: any, n: number, builtIn = false): string[] {
    expect(e.getEditInfo(n).choice).toBeTruthy();
    return e.models.filter((m: any) => m.builtIn === builtIn).map((m: any) => m.name);
}
const reload = <T extends { undumpXml(x: CircuitXMLDeserializer): void }>(elem: Element, m: T): T => {
    const d = new CircuitXMLDeserializer(CirSim.theApp);
    d.parseChildElement(elem);
    m.undumpXml(d);
    return m;
};
const xml = (m: { dumpXml(doc: Document): void }) => {
    const doc = new DOMParser().parseFromString("<cir/>", "text/xml");
    m.dumpXml(doc);
    return doc.documentElement.firstElementChild!;
};

describe("diode models", () => {
    it("are only offered for their type of diode", () => {
        expect(offered(new DiodeElm(0, 0), 1)).toEqual(["Any", "AnyBv", "Si"]);
        expect(offered(new SchottkyElm(0, 0), 1)).toEqual(["Any", "AnyBv", "Sky"]);
        expect(offered(new VaractorElm(0, 0), 0)).toEqual(["Any", "AnyBv", "Si"]);     // (it can't be changed to another type)
        expect(new VaractorElm(0, 0).getEditInfo(1)!.name).toMatch(/Capacitance/);
        expect(offered(new ZenerElm(0, 0), 1)).toEqual(["AnyBv", "Zen"]);
        expect(offered(new LEDElm(0, 0), 5)).toEqual(["Any", "AnyBv", "Led"]);
        expect(offered(new OptocouplerElm(0, 0), 1)).toEqual(["Any", "AnyBv", "Led"]);
    });

    it("include the right built-in ones", () => {
        expect(offered(new DiodeElm(0, 0), 1, true)).toEqual(["1N4004", "1N4148", "default", "spice-default"]);
        expect(offered(new SchottkyElm(0, 0), 1, true)).toEqual(["1N5711", "1N5712", "BAT85", "default", "default-schottky", "spice-default"]);
        expect(offered(new ZenerElm(0, 0), 1, true)).toEqual(["default-zener"]);
        expect(offered(new LEDElm(0, 0), 5, true)).toEqual(["default", "default-led", "default-optocoupler-led", "spice-default"]);
    });

    it("of another type stay in the parts of a circuit that have them", () => {
        const e: any = new LEDElm(0, 0);
        e.newModelCreated(DiodeModel.registry.get("Zen"));
        expect(e.model.name).toBe("Zen");
        expect(offered(e, 5)).toEqual(["Any", "AnyBv", "Led", "Zen"]);
        const ei = e.getEditInfo(5);
        e.setEditValue(5, { ...ei, choice: { getSelectedIndex: () => e.models.findIndex((m: any) => m.name === "Led") } });
        expect(offered(e, 5)).toEqual(["Any", "AnyBv", "Led"]);
    });

    it("are saved and copied with their type, and get it from datasheets and LTspice", () => {
        const zener = DiodeModel.registry.get("Zen")!;
        expect(reload(xml(zener), new DiodeModel()).type).toBe("zener");
        expect(xml(DiodeModel.registry.get("Any")!).hasAttribute("ty")).toBe(false);
        const bad = xml(zener);
        bad.setAttribute("ty", "x");
        expect(reload(bad, new DiodeModel()).type).toBe("");
        expect(new DiodeModel(zener).type).toBe("zener");
        expect(diodeFromDatasheet({ kind: "led", forward: [{ v: 2, i: .02 }] }).model.type).toBe("led");
        for (const [type, want] of [["Schottky", "schottky"], ["zener", "zener"], ["LED", "led"], ["Silicon", "silicon"], ["TVS", "zener"], ["other", ""]]) {
            const r = importSpiceModels(`.model D1 D(Is=1n Rs=.1 type=${type})`);
            expect([r.models[0]!.name, (r.models[0] as DiodeModel).type, r.ignored]).toEqual(["D1", want, []]);
        }
        expect((importSpiceModels(".model D1 D(Is=1n)").models[0] as DiodeModel).type).toBe("");
    });
});

// what picking an entry of a part's choice does
function choose(e: any, n: number, text: string): void {
    const ei = e.getEditInfo(n), i = ei.choice.items.indexOf(text);
    expect(i, text).toBeGreaterThanOrEqual(0);
    ei.choice.select(i);
    e.setEditValue(n, ei);
}
const selected = (e: any, n: number) => { const c = e.getEditInfo(n).choice; return c.items[c.selectedIndex]; };

describe("changing a transistor's type in its dialog", () => {
    it("switches between NPN and PNP, with a model that fits", () => {
        const e = new TransistorElm(0, 0, false);
        e.x2 = 32;
        e.setPoints();
        expect(e.getEditInfo(0)!.name).toBe("Beta/hFE");        // sliders depend on its number
        expect(e.getEditInfo(3)!.name).toBe("Type");
        choose(e, 4, "Qn");
        choose(e, 3, "PNP");
        expect([e.pnp, e.modelName, selected(e, 3), selected(e, 4)]).toEqual([-1, "default", "PNP", "default"]);
        // one for both stays
        choose(e, 4, "Q");
        choose(e, 3, "NPN");
        expect([e.pnp, e.modelName, selected(e, 3)]).toEqual([1, "Q", "NPN"]);
    });

    it("switches MOSFETs and JFETs between n and p channel", () => {
        MosfetModel.registry.reset();
        for (const Elm of [MosfetElm, JfetElm]) {
            const e: any = new Elm(0, 0, false), jfet = Elm === JfetElm;
            e.x2 = 32;
            e.setPoints();
            const usual = e.modelName;
            const m = Object.assign(new MosfetModel(e.model), { name: "Mn" + jfet, channel: "n" });
            MosfetModel.registry.setGlobal(m);
            choose(e, 1, m.name);
            choose(e, 0, "P-Channel");
            expect([e.pnp, e.flags & e.FLAG_PNP, e.modelName, selected(e, 0)]).toEqual([-1, 1, usual, "P-Channel"]);
            // the last model for n channel comes back
            const back: any = new Elm(0, 0, true);
            back.x2 = 32;
            back.setPoints();
            back.newModelCreated(Object.assign(new MosfetModel(e.model), { name: "Mp" + jfet, channel: "p" }));
            choose(back, 0, "N-Channel");
            expect([back.pnp, back.flags & back.FLAG_PNP, back.modelName]).toEqual([1, 0, m.name]);
        }
    });
});

describe("transistor models", () => {
    it("are only offered for NPN or PNP", () => {
        expect(offered(new TransistorElm(0, 0, false), 4)).toEqual(["Q", "Qn"]);
        expect(offered(new TransistorElm(0, 0, true), 4)).toEqual(["Q", "Qp"]);
        expect(offered(new TransistorElm(0, 0, true), 4, true)).toEqual(["default", "spice-default"]);
        const e = new TransistorElm(0, 0, false);
        e.newModelCreated(TransistorModel.registry.get("Qp")!);
        expect(offered(e, 4)).toEqual(["Q", "Qn", "Qp"]);
    });

    it("are saved and copied with their type, and get it from SPICE", () => {
        const pnp = TransistorModel.registry.get("Qp")!;
        expect(reload(xml(pnp), new TransistorModel()).type).toBe("pnp");
        expect(xml(TransistorModel.registry.get("Q")!).hasAttribute("ty")).toBe(false);
        expect(new TransistorModel(pnp).type).toBe("pnp");
        for (const type of ["npn", "pnp"])
            expect((importSpiceModels(`.model Q1 ${type.toUpperCase()}(IS=1f)`).models[0] as TransistorModel).type).toBe(type);
    });

    it("still set the right values in the editor, with the type in between", () => {
        const m = TransistorModel.registry.get("Q")!;
        (CirSim.theApp as any).updateModels = () => {};
        const names = Array.from({ length: 24 }, (_, n) => m.getEditInfo(n)?.name);
        expect(names.slice(0, 4)).toEqual(["Model Name", "Type", "Transport Saturation Current (IS)", "Reverse Beta (BR)"]);
        expect(names[22]).toMatch(/BF/);
        expect(names[23]).toBeUndefined();
        m.setEditValue(1, { choice: { getSelectedIndex: () => 2 } } as any);
        m.setEditValue(2, { value: 3e-14 } as any);
        m.setEditValue(22, { value: 77 } as any);
        expect(m).toMatchObject({ type: "pnp", satCur: 3e-14, betaR: 1, betaF: 77 });
    });
});
