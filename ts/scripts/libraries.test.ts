/// <reference types="node" />
// The libraries of libraryParts.ts: their files are up to date and load, and in the simulator
// the models give what the datasheets say.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseLibrary, parseManifest } from "../ComponentLibraries";
import { LIBRARIES, type Part } from "./libraryParts";
import { libraryText, makeModel, manifestText } from "./makeLibraries";
import { loadCircuit, makeApp, runSimulator, startSimulator } from "./simHarness";

let app: any;
beforeAll(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    app = await makeApp();
    app.gridSize = 16;
    vi.useFakeTimers();
});
afterAll(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const xmlOf = (part: Part) => {
    const doc = new DOMParser().parseFromString("<cir/>", "text/xml");
    makeModel(part).model.dumpXml(doc);
    return new XMLSerializer().serializeToString(doc.documentElement.firstElementChild!);
};

// put the part in a circuit with the elements that add() gives for its terminals' positions,
// run it, and get what read() says after each step
function run(part: Part, elm: string, add: (posts: string[]) => string, ts: number, steps: number, read: (e: any, t: number) => number[]): number[][] {
    const load = (body: string) => { app.elmList.length = 0; loadCircuit(`<cir f="1" ts="${ts}">${xmlOf(part)}${elm}${body}</cir>`, app); };
    load("");
    const e0 = app.elmList[0];
    const posts = Array.from({ length: e0.getPostCount() }, (_, i) => e0.getPost(i)).map(p => `${p.x} ${p.y}`);
    load(add(posts));
    app.sim.t = app.sim.timeStepAccum = 0;
    startSimulator(app, ts);
    const e = app.elmList[0];
    const rows: number[][] = [];
    runSimulator(app, steps * ts, steps, () => { const r = read(e, app.sim.t); rows.push(r); return r; });
    return rows;
}
// elements at a point: a voltage to ground, or ground
const rail = (at: string, v: number, more = "") => `<R x="${at} 400 400" f="0" wf="0" maxv="${v}" ${more}/>`;
const ground = (at: string) => `<g x="${at} ${at.replace(/\d+$/, y => String(+y + 32))}" f="0"/>`;
// a current into a point: a high voltage behind a resistor
const current = (at: string, i: number) => rail(at, 1000 * Math.sign(i), `ir="${1000 / Math.abs(i)}"`);

const parts = new Map(LIBRARIES.flatMap(l => l.parts).map(p => [p.name, p]));

describe("the library files", () => {
    for (const lib of LIBRARIES)
        it(`${lib.file} is up to date and has every part`, () => {
            const text = readFileSync(join(__dirname, "../..", lib.file), "utf8");
            expect(text, "run npm run libraries").toBe(libraryText(lib));
            const parsed = parseLibrary(text);
            expect(parsed.name).toBe(lib.name);
            expect(parsed.version).toBe(lib.version);
            if (lib.manifest) {
                const manifest = readFileSync(join(__dirname, "../..", lib.manifest), "utf8");
                expect(manifest).toBe(manifestText(lib));
                expect(parseManifest(manifest, "https://a.example/libraries/starter.json")?.url).toBe("https://a.example/libraries/starter.xml");
            }
            expect([...text.matchAll(/<\w+ nm="([^"]+)"/g)].map(m => m[1])).toEqual(lib.parts.map(p => p.name));
            // each says what type it's for, and nothing went wrong with the numbers
            const types = [...text.matchAll(/<\w+ nm="[^"]+" f="0" (?:ty|ch)="(\w+)"/g)].map(m => m[1]);
            expect(types).toEqual(lib.parts.map(p => "diode" in p ? p.diode.kind : "mosfet" in p ? p.mosfet.channel : p.bipolar.type));
            expect(text).not.toMatch(/"(NaN|undefined|-?Infinity)"/);
        });
});

describe("in the simulator", () => {
    for (const part of parts.values()) {
        if ("diode" in part)
            it(part.name, () => {
                const d = part.diode, elm = `<d x="0 0 0 96" f="0" mo="${part.name}"/>`;
                const volts = (i: number) => run(part, elm, ([a, k]) => current(a!, i) + ground(k!), 1e-6, 100, e => [e.getVoltageDiff()]).pop()![0]!;
                for (const p of d.forward)
                    expect(Math.abs(volts(p.i) - p.v), `at ${p.i} A`).toBeLessThan(.015);
                expect(-volts(-(d.breakdownCurrent ?? .005))! / d.breakdown!, "breakdown").toBeCloseTo(1, 2);
            });
        if ("mosfet" in part)
            it(part.name, () => {
                const d = part.mosfet, p = d.channel === "p", s = p ? -1 : 1;
                const elm = `<f x="0 0 96 0" f="${p ? 1 : 0}" mo="${part.name}"/>`;
                // (the second terminal is the source, but for p channel, it's the drain)
                const pins = ([g, a, b]: string[]) => p ? [g, b, a] : [g, a, b];
                const drain = p ? 1 : 2;
                for (const r of d.ron) {
                    const [i] = run(part, elm, posts => { const [g, src, drn] = pins(posts); return  rail(g!, s * r.vgs) + ground(src!) + rail(drn!, s * .02); }, 1e-6, 200, e => [e.getCurrent()]).pop()!;
                    expect(.02 / Math.abs(i!) / r.r, `on resistance at ${r.vgs} V`).toBeCloseTo(1, 1);
                }
                // off
                const [off] = run(part, elm, posts => { const [g, src, drn] = pins(posts); return  rail(g!, 0) + ground(src!) + rail(drn!, s * d.vdss! * .9); }, 1e-6, 100, e => [e.getCurrent()]).pop()!;
                expect(Math.abs(off!)).toBeLessThan(1e-5);
                // the body diode
                if (d.vsd) {
                    const [v] = run(part, elm, posts => { const [g, src, drn] = pins(posts); return  ground(g!) + ground(src!) + current(drn!, -s * d.vsdCurrent!); }, 1e-6, 200, e => [e.nodes[drain].v]).pop()!;
                    expect(-s * v!, "body diode").toBeCloseTo(d.vsd, 1);
                }
                // the charge a gate driver supplies to turn it on, with a load switched by it
                if (d.qg) {
                    const ts = 1e-9, half = 1500, r = 50 * ts * d.qgVgs! / d.qg, v = s * d.qgVgs! / 2;
                    const driver = `wf="2" fr="${1 / (2 * half * ts)}" bias="${v}" ir="${r}"`;
                    const rows = run(part, elm, posts => { const [g, src, drn] = pins(posts); return rail(g!, -v, driver).replace('wf="0" ', "") + ground(src!) +
                        `<r x="${drn} 800 0" f="0" r="${d.qgVds}"/>` + rail("800 0", s * d.qgVds!); }, ts, 2 * half - 10, e => [Math.abs(e.nodes[0].v), Math.abs(e.nodes[drain].v)]);
                    expect(rows[half - 10]![0], "gate before").toBeLessThan(.01);
                    expect(rows[half - 10]![1]! / d.qgVds!, "drain before").toBeCloseTo(1, 2);
                    const q = rows.slice(half).reduce((sum, [vg]) => sum + (d.qgVgs! - vg!) / r * ts, 0);
                    expect(q / d.qg, "gate charge").toBeCloseTo(1, 1);
                }
            });
        if ("bipolar" in part)
            it(part.name, () => {
                const d = part.bipolar, s = d.type === "pnp" ? -1 : 1;
                const elm = `<t x="0 0 96 0" f="0" pn="${s}" be="${d.hfe}" mo="${part.name}"/>`;
                const [ic, ib] = run(part, elm, ([b, c, e]) => rail(b!, s * d.vbe, `ir="1"`) + rail(c!, s * 5, `ir="100"`) + ground(e!), 1e-10, 4000, e => [e.ic, e.ib]).pop()!;
                expect(Math.abs(ic!) / d.ic).toBeCloseTo(1, 1);
                expect(ic! / ib!).toBeCloseTo(d.hfe, -1);
                // the transition frequency is where the current gain would be 1; measured at a tenth
                const f = d.ft / 10, ts = 1 / f / 400, vbe = d.vbe + .025865 * Math.log(d.ftCurrent / d.ic);
                const rows = run(part, elm, ([b, c, e]) => rail(b!, .0005, `fr="${f}" bias="${s * vbe}" ir="5"`).replace('wf="0"', 'wf="1"') + rail(c!, s * 5, `ir="10"`) + ground(e!), ts, 2000, e => [e.ic, e.ib]).slice(-800);
                const swing = (n: number) => Math.max(...rows.map(r => r[n]!)) - Math.min(...rows.map(r => r[n]!));
                expect(swing(0) / swing(1) * f / d.ft, "fT").toBeGreaterThan(.8);
                expect(swing(0) / swing(1) * f / d.ft, "fT").toBeLessThan(1.2);
            });
    }
});
