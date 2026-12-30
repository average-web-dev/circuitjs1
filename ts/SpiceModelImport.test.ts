import { describe, it, expect, beforeAll } from "vitest";
import { DiodeModel } from "./DiodeModel";
import { MosfetModel } from "./MosfetModel";
import { bjtParams, diodeParams, mosfetParams } from "./SpiceExporter";
import { averageJunctionCap, averageVdmosCgd, importSpiceModels, isSpice, parseSpiceNumber } from "./SpiceModelImport";
import { TransistorModel } from "./TransistorModel";
import { makeApp } from "./scripts/simHarness";

beforeAll(async () => { await makeApp(); });
const one = (text: string): any => {
    const r = importSpiceModels(text);
    expect(r.leftOut).toEqual([]);
    expect(r.models).toHaveLength(1);
    return r.models[0];
};
// numeric average of f from 0 to v
const average = (f: (x: number) => number, v: number, n = 20000) =>
    Array.from({ length: n }, (_, i) => f(v * (i + .5) / n)).reduce((a, b) => a + b, 0) / n;

describe("parseSpiceNumber", () => {
    it("knows the scale factors, and ignores units", () => {
        const cases: [string, number][] = [["1", 1], ["-2.5e-3", -2.5e-3], [".5", .5], ["3.", 3], ["10MEG", 1e7], ["10M", .01], ["1mil", 25.4e-6],
            ["4.7pF", 4.7e-12], ["2.2uA", 2.2e-6], ["2.2µ", 2.2e-6], ["1F", 1e-15], ["5V", 5], ["1kOhm", 1000], ["1e3k", 1e6], ["3t", 3e12]];
        for (const [s, v] of cases)
            expect(parseSpiceNumber(s) / v, s).toBeCloseTo(1, 12);
        for (const s of ["", "abc", "1+2", "W*2"])
            expect(parseSpiceNumber(s), s).toBeNaN();
    });
});

describe("isSpice", () => {
    it("tells SPICE files from others", () => {
        expect(isSpice("* diodes\n  .MODEL D1 D")).toBe(true);
        expect(isSpice(".subckt x 1 2\n.ends")).toBe(true);
        for (const s of ["", "$ 1 5e-6", "<cir lib=\"1\">\n.model x D\n</cir>", "a .model x D", "<html>"])
            expect(isSpice(s), s).toBe(false);
    });
});

describe("importSpiceModels", () => {
    it("reads continued lines, comments, any case and spacing", () => {
        const m = one(`* a diode ; .model no D
.MODEL My-Diode d ( is = 2.5n, RS={ 0.5 }  ; comment
* in between
+ n =1.75 $ comment
+ Bv= 100 Ibv='5m' mfg=ACME type=silicon Vpk=100`);
        expect(m).toBeInstanceOf(DiodeModel);
        expect([m.name, m.saturationCurrent, m.seriesResistance, m.emissionCoefficient, m.breakdownVoltage]).toEqual(["My-Diode", 2.5e-9, .5, 1.75, 100]);
    });

    it("uses SPICE's defaults", () => {
        expect(one(".model D1 D")).toMatchObject({ saturationCurrent: 1e-14, seriesResistance: 0, emissionCoefficient: 1, breakdownVoltage: 0 });
        expect(one(".model Q1 NPN")).toMatchObject({ satCur: 1e-16, betaF: 100, betaR: 1, invEarlyVoltF: 0, invRollOffF: 0 });
        expect(one(".model M1 NMOS")).toMatchObject({ threshold: 0, beta: 2e-5, bodySatCur: 1e-14 });
    });

    it("moves the breakdown voltage to where our diodes have 5mA", () => {
        expect(one(".model D1 D(BV=5.1 IBV=50m)").breakdownVoltage).toBeCloseTo(5.1 - DiodeModel.vt * Math.log(10), 9);
    });

    it("reads transistors", () => {
        const m = one(".model QX PNP(Is=6.7f Bf=416 Vaf=74 Ikf=66.8m Ise=6.7f Ne=1.26 Br=.74 Cje=4.5p Vje=.65 Mje=.26 Cjc=3.6p Tf=300p Tr=240n Rb=10 Rc=1 Xtf=2 Eg=1.11)");
        expect(m).toMatchObject({ betaF: 416, invEarlyVoltF: 1 / 74, invRollOffF: 1 / .0668, leakBEemissionCoeff: 1.26, betaR: .74, junctionPotBE: .65, junctionPotBC: .75 });
        expect(importSpiceModels(".model QX PNP(Is=6.7f Rb=10 Rc=1 Xtf=2 Eg=1.11 Itf=0)").ignored).toEqual(["RB", "RC", "XTF"]);
    });

    it("reads level 1 MOSFETs", () => {
        expect(one(".model M1 NMOS(LEVEL=1 VTO=2 KP=0.3 LAMBDA=0.01 RD=0.1 RS=.02 IS=0 CGSO=1n)")).toMatchObject({ threshold: 2, beta: .3, lambda: .01, bodyDiode: false, capGS: 0 });
        expect(one(".model M1 PMOS(VTO=-2 KP=20u W=10m L=2u CGSO=1n CGDO=2n)")).toMatchObject({ threshold: 2, capDS: 0 });
        const m = one(".model M1 PMOS(VTO=-2 KP=20u W=10m L=2u CGSO=1n CGDO=2n)");
        expect([m.beta / .1, m.capGS / 1e-11, m.capGD / 2e-11].map(x => +x.toFixed(9))).toEqual([1, 1, 1]);
        expect(one(".model M1 NMOS(RD=0.1 RS=.02)").resD).toBeCloseTo(.12, 12);
    });

    it("reads VDMOS, with average capacitances", () => {
        const m = one(".model PX VDMOS(pchan Rg=3 Vto=-4 Rd=14m Rs=10m Kp=25 Cgdmax=1n Cgdmin=.05n A=.3 Cgs=1.5n Cjo=1n M=.4 VJ=.8 Is=1p N=1.1 BV=100 Vds=-100 Ron=44m Qg=60n mfg=X)");
        expect(m).toMatchObject({ threshold: 4, beta: 25, resG: 3, capGS: 1.5e-9, bodySatCur: 1e-12, bodyEmissionCoeff: 1.1, bodyBreakdown: 100 });
        expect(m.resD).toBeCloseTo(.024, 12);
        const s = (1e-9 - 5e-11) / (1 + Math.PI / 2);
        expect(m.capGD / average(v => s * Math.atan(-.3 * v) + 1e-9 - s, 50)).toBeCloseTo(1, 5);
        expect(m.capDS / average(v => 1e-9 / Math.pow(1 + v / .8, .4), 50)).toBeCloseTo(1, 5);
        expect(averageJunctionCap(1, 1, 1, 9) / average(v => 1 / (1 + v), 9)).toBeCloseTo(1, 5);
        expect(averageVdmosCgd(1, 5, 1, 1e9)).toBeCloseTo(1, 3);
    });

    it("reads JFETs", () => {
        const m = one(".model J1 NJF(Beta=1.3m Vto=-3 Lambda=2m Cgs=2p Cgd=1.5p)");
        expect(m.isJfet()).toBe(true);
        expect(m).toMatchObject({ threshold: -3, beta: 2.6e-3, capGS: 2e-12, bodyDiode: false });
    });

    it("says what it can't read, and doesn't take models from inside .subckts", () => {
        const r = importSpiceModels(`.subckt POWERFET 1 2 3
.model inner NMOS(KP=1)
.subckt nested 1
.ends
.model inner2 D
.ends POWERFET
.model SW1 SW(Ron=1)
.model B1 NMOS(LEVEL=8)
.model ID D(Ron=.1 Roff=1Meg Vfwd=.4)
.model Bad D(IS=0)
.model Expr D(IS=1n RS={a*2})
.model Good D(IS=1n)
.model Good D(IS=2n)`);
        expect(r.models.map(m => m.name)).toEqual(["Expr", "Good"]);
        expect((r.models[1] as DiodeModel).saturationCurrent).toBe(1e-9);
        expect(r.leftOut).toEqual(["POWERFET (.subckt)", "SW1 (SW)", "B1 (NMOS LEVEL=8)", "ID (D RON/VFWD)", "Bad (D IS, N)"]);
        expect(r.ignored).toEqual(["RS"]);
    });

    it("knows AKO", () => {
        const r = importSpiceModels(".model A NPN(Is=1f Bf=200)\n.model B AKO:A NPN(Bf=300)\n.model C ako: A Bf=400");
        expect(r.models.map((m: any) => [m.name, m.satCur, m.betaF])).toEqual([["A", 1e-15, 200], ["B", 1e-15, 300], ["C", 1e-15, 400]]);
    });

    it("reads back what we export", () => {
        const d = new DiodeModel(1.2e-9, .3, 1.7, 60, null);
        expect(one(`.model X D(${diodeParams(d)})`)).toMatchObject({ saturationCurrent: 1.2e-9, seriesResistance: .3, emissionCoefficient: 1.7, breakdownVoltage: 60 });
        const q = Object.assign(new TransistorModel("x", 3e-15), { invEarlyVoltF: 1 / 80, junctionCapBE: 4e-12, junctionPotBE: .7, BEleakCur: 1e-15, leakBEemissionCoeff: 1.4 });
        const q2 = one(`.model X NPN(${bjtParams({ model: q, beta: 180 })})`);
        expect(q2).toMatchObject({ satCur: 3e-15, betaF: 180, junctionCapBE: 4e-12, junctionPotBE: .7, leakBEemissionCoeff: 1.4 });
        expect(q2.invEarlyVoltF).toBeCloseTo(1 / 80, 9);
        for (const pnp of [1, -1]) {
            const m = Object.assign(new MosfetModel(), { lambda: .02 });
            const e = { model: m, pnp, vt: 2.2, beta: 4, bodyDiodeSimulated: false };
            expect(one(`.model X ${pnp === 1 ? "NMOS" : "PMOS"}(${mosfetParams(e)})`)).toMatchObject({ threshold: 2.2, beta: 4, lambda: .02, bodyDiode: false });
        }
    });
});

it("knows which channel a model is for", () => {
    for (const [line, channel] of [["NMOS(VTO=2)", "n"], ["PMOS(VTO=-2)", "p"], ["VDMOS(VTO=2)", "n"], ["VDMOS(PCHAN VTO=-2)", "p"], ["NJF(VTO=-2)", "n"], ["PJF(VTO=-2)", "p"]])
        expect(one(".model M1 " + line).channel, line).toBe(channel);
});
