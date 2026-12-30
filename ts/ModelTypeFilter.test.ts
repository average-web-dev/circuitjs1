import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { makeApp } from "./scripts/simHarness";
import { CirSim } from "./CirSim";
import { CircuitXMLDeserializer } from "./CircuitXMLDeserializer";
import { diodeFromDatasheet } from "./DatasheetModels";
import { DiodeElm } from "./DiodeElm";
import { DiodeModel, type DiodeType } from "./DiodeModel";
import { LEDElm } from "./LEDElm";
import { OptocouplerElm } from "./OptocouplerElm";
import { importSpiceModels } from "./SpiceModelImport";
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
        expect(offered(new DiodeElm(0, 0), 0)).toEqual(["Any", "AnyBv", "Si", "Sky"]);
        expect(offered(new VaractorElm(0, 0), 0)).toEqual(["Any", "AnyBv", "Si", "Sky"]);
        expect(offered(new ZenerElm(0, 0), 0)).toEqual(["AnyBv", "Zen"]);
        expect(offered(new LEDElm(0, 0), 4)).toEqual(["Any", "AnyBv", "Led"]);
        expect(offered(new OptocouplerElm(0, 0), 1)).toEqual(["Any", "AnyBv", "Led"]);
    });

    it("include the right built-in ones", () => {
        expect(offered(new DiodeElm(0, 0), 0, true)).toEqual(["1N4004", "1N4148", "1N5711", "1N5712", "BAT85", "default", "spice-default"]);
        expect(offered(new ZenerElm(0, 0), 0, true)).toEqual(["default-zener"]);
        expect(offered(new LEDElm(0, 0), 4, true)).toEqual(["default", "default-led", "default-optocoupler-led", "spice-default"]);
    });

    it("of another type stay in the parts of a circuit that have them", () => {
        const e: any = new LEDElm(0, 0);
        e.newModelCreated(DiodeModel.registry.get("Zen"));
        expect(e.model.name).toBe("Zen");
        expect(offered(e, 4)).toEqual(["Any", "AnyBv", "Led", "Zen"]);
        const ei = e.getEditInfo(4);
        e.setEditValue(4, { ...ei, choice: { getSelectedIndex: () => e.models.findIndex((m: any) => m.name === "Led") } });
        expect(offered(e, 4)).toEqual(["Any", "AnyBv", "Led"]);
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

    it("say it if they're Schottky diodes, which are in a list with the ordinary ones", () => {
        expect(DiodeModel.registry.get("Sky")!.getDescription()).toBe("Sky (Schottky)");
        expect(DiodeModel.registry.get("Si")!.getDescription()).toBe("Si");
        expect(DiodeModel.registry.get("1N5711")!.getDescription()).toBe("1N5711 (Schottky)");
    });
});

describe("transistor models", () => {
    it("are only offered for NPN or PNP", () => {
        expect(offered(new TransistorElm(0, 0, false), 3)).toEqual(["Q", "Qn"]);
        expect(offered(new TransistorElm(0, 0, true), 3)).toEqual(["Q", "Qp"]);
        expect(offered(new TransistorElm(0, 0, true), 3, true)).toEqual(["default", "spice-default"]);
        const e = new TransistorElm(0, 0, false);
        e.newModelCreated(TransistorModel.registry.get("Qp")!);
        expect(offered(e, 3)).toEqual(["Q", "Qn", "Qp"]);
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
