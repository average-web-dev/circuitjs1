/// <reference types="node" />
import { describe as suite, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { check, describe, elements, main, model, open, show, simulate, toXml, UsageError } from "./circuit";

const doc = readFileSync(join(__dirname, "../../CIRCUIT-FILES.md"), "utf8");
const EXAMPLE = /```xml\n(<cir[^]*?)```/.exec(doc)![1]!;
const command = async (...args: string[]) => {
    const out: string[] = [];
    const status = await main(args, s => out.push(s));
    return { status, out: out.join("\n") };
};
const circuit = (body: string, attrs = `f="1" ts="1e-6"`) => `<cir ${attrs}>${body}</cir>`;
const DIVIDER = `<R x="96 96 96 48" f="0" wf="0" maxv="10"/><r x="96 96 96 192" f="0" r="1000"/>
<r x="96 192 96 288" f="0" r="3000"/><g x="96 288 96 320" f="0"/>`;

suite("circuit tool", () => {
    it("describes the example in CIRCUIT-FILES.md, which does what it says there", async () => {
        const app = await open(EXAMPLE);
        const d = describe(app);
        expect([d.problems, d.notes]).toEqual([[], []]);
        expect(d.models).toEqual(["MYFET"]);
        const fet = d.parts.find(p => p.tag === "f")!;
        expect(fet.pins.map(p => p.name)).toEqual(["gate", "source", "drain"]);
        expect(fet.pins[1]!.net).toBe("0");
        const [gate, drain] = [fet.pins[0]!.net, fet.pins[2]!.net];
        expect(d.nets[drain]).toHaveLength(2);
        const r = simulate(app, { time: 100e-6, samples: 4, probes: [gate, drain, fet.id + ".drain.i"] });
        expect(r.times).toHaveLength(4);
        const [vg, vd, id] = r.traces;
        expect(vg!.max).toBeCloseTo(5, 2);
        expect(vd!.max).toBeCloseTo(12, 2);
        expect(vd!.min).toBeCloseTo(12 * .025 / 10.025, 2);
        expect(id!.max).toBeCloseTo(12 / 10.025, 1);
        expect(id!.unit).toBe("A");
    });

    it("measures voltages, currents and averages", async () => {
        const r = simulate(await open(circuit(DIVIDER)), { time: 1e-4, samples: 2, probes: ["#1.v", "#1.i", "#2.0.v", "#2.0.i", "0"] });
        expect(r.traces.map(t => +t.average.toFixed(6))).toEqual([2.5, .0025, 7.5, .0025, 0]);
        expect(r.steps).toBe(100);
    });

    it("finds pins in the middle of a wire, open pins, and a missing ground", async () => {
        const { problems, notes } = check(await open(circuit(`<w x="0 0 192 0" f="0"/><r x="96 0 96 96" f="0" r="1000"/>`)));
        expect(problems).toEqual(["#1.0 at 96,0 is in the middle of wire #0, which doesn't connect them: split the wire there"]);
        expect(notes.join("\n")).toMatch(/#1\.1 at 96,96 isn't connected[^]*no ground/);
        expect(check(await open(circuit(DIVIDER)))).toEqual({ problems: [], notes: [] });
        const fet = (f: number) => circuit(`<mm nm="PM" f="0" ch="p" vt="2" be="1" sb="1" bd="1"/><f x="0 0 96 0" f="${f}" mo="PM"/><g x="0 0 0 32" f="0"/>`);
        expect(check(await open(fet(0))).notes.join("\n")).toMatch("#0 is n channel, but its model PM is for p channel");
        expect(check(await open(fet(1))).notes.join()).not.toMatch(/channel/);
        const models = `<tm nm="PQ" f="0" ty="pnp" is="1e-14"/><dm nm="LD" f="0" ty="led" is="1e-14" rs="0" n="2" bv="0"/>`;
        const typed = check(await open(circuit(`${models}<t x="0 0 96 0" f="0" pn="1" be="100" mo="PQ"/><d x="0 0 0 96" f="2" mo="LD"/>`))).notes.join("\n");
        expect(typed).toMatch("#0 is NPN, but its model PQ is for PNP");
        expect(typed).toMatch("#1 (diode) has the model LD, which is for another type: led");
    });

    it("reports a simulation that fails", async () => {
        // an electrolytic capacitor the wrong way round
        const cap = (await elements("polar"))[0]!.xml.replace(/ x="[^"]*"/, ` x="0 96 0 0"`);
        const { problems } = check(await open(circuit(`<R x="0 0 0 -32" f="0" wf="0" maxv="50"/>${cap}<g x="0 96 0 128" f="0"/>`)));
        expect(problems.join()).toMatch(/^the simulator stopped.*reverse voltage/);
    });

    it("finds shorted parts", async () => {
        const short = (part: string) => circuit(`${part}<w x="0 0 96 0" f="0"/><w x="96 0 96 96" f="0"/><w x="96 96 0 96" f="0"/><g x="0 96 0 128" f="0"/>`);
        expect(check(await open(short(`<v x="0 96 0 0" f="0" wf="0" maxv="5"/>`))).problems).toEqual(["#0 (voltage source) is shorted: both its pins are on net 0"]);
        expect(check(await open(short(`<r x="0 96 0 0" f="0" r="5"/>`)))).toEqual({ problems: [], notes: ["#0 (resistor) is shorted: both its pins are on net 0"] });
    });

    it("rejects files that aren't circuits", async () => {
        for (const s of ["", "<cir><r></cir>", "<cir>", `<cir><r x=1/></cir>`, "<cir><r </cir>", "<html/>", circuit(`<nope x="0 0 1 1" f="0"/>`), circuit("", `ts="0"`)])
            await expect(open(s), s).rejects.toThrow(UsageError);
    });

    it("loads parts with sliders", async () => {
        const [pot] = (await elements("potentiometer")).map(e => e.xml);
        expect(pot).toBeTruthy();
        expect((await open(circuit(pot!))).elmList).toHaveLength(1);
    });

    it("converts the old format to XML that runs the same", async () => {
        const old = await open(readFileSync(join(__dirname, "../public/circuits/555int.txt"), "utf8"));
        const xml = toXml(old);
        expect(xml).toMatch(/^<cir f="3" ts="0.000005"/);
        const run = async (s: string) => simulate(await open(s), { time: 5e-3, samples: 10 }).traces.map(t => [t.probe, ...t.values]);
        expect(await run(xml)).toEqual(await run(readFileSync(join(__dirname, "../public/circuits/555int.txt"), "utf8")));
    });

    it("lists parts as they'd be in a file", async () => {
        const list = await elements("");
        expect(list.length).toBeGreaterThan(150);
        const app = await open(circuit(list.filter(e => /^<(r|c|l|d|t|f|a|v) /.test(e.xml)).map(e => e.xml).join("")));
        expect(app.elmList.length).toBeGreaterThan(8);
        expect((await elements("n-MOSFET (default)"))[0]).toMatchObject({ pins: "gate@0,0 source@96,16 drain@96,-16" });
    });

    it("makes models a circuit can use", async () => {
        const m = await model(["mosfet", "MYFET", "vth=1.5", "ron=22m@10,25m@5", "qg=48n@5", "qgd=20n@40", "rg=2"]);
        expect(m.xml).toMatch(/^<mm nm="MYFET"[^>]* rg="2"/);
        const app = await open(circuit(m.xml + `<f x="0 0 96 0" f="0" mo="MYFET"/>`));
        expect(app.elmList[0].model.resG).toBe(2);
        expect((await model(["diode", "D1", "vf=0.7@10m", "bv=100"])).xml).toMatch(/^<dm nm="D1"/);
        for (const bad of [["mosfet"], ["mosfet", "X", "ron=1@10"], ["mosfet", "X", "vth=x"], ["diode", "X", "foo=1"], ["diode", "X", "vf=1@1", "kind=x"]])
            await expect(model(bad), bad.join(" ")).rejects.toThrow(UsageError);
    });

    it("has a command line", async () => {
        const file = join(__dirname, "../public/circuits/555int.txt");
        expect((await command("check", file)).out).toMatch(/555int.txt: OK/);
        expect((await command("describe", file)).out).toMatch(/#34 <t> transistor \(NPN\).*\n +base@328,368=/);
        expect(JSON.parse((await command("simulate", file, "--time=1m", "--samples=3", "--json")).out).times).toHaveLength(3);
        for (const bad of [[], ["check"], ["describe", "/nope"], ["simulate", file, "--time=x"], ["simulate", file, "--foo=1"], ["simulate", file, "--probe=nope"], ["simulate", file, "--probe=#999.v"], ["simulate", file, "--probe=#0.nope.i"]])
            await expect(command(...bad), bad.join(" ")).rejects.toThrow(UsageError);
    });

    it("shows values with a prefix", () => {
        expect([0, 1e-3, .9999999999999, 4700, -2.2e-6, 1e-9].map(v => show(v, "F"))).toEqual(["0 F", "1 mF", "1 F", "4.7 kF", "-2.2 uF", "1 nF"]);
    });
});
