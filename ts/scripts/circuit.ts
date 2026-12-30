/// <reference types="node" />
// Reads, checks and simulates circuit files from the command line, without a browser, and makes
// models.  It's meant for scripts and for LLMs, which can edit the files (XML) themselves but
// can't see what's connected to what, or what the circuit does:
//
//   npm run -s circuit -- describe FILE            parts, their values, pins and nets
//   npm run -s circuit -- check FILE...            what's wrong with it (exit status 1 if anything)
//   npm run -s circuit -- simulate FILE [--time=1m] [--samples=20] [--probe=out,#3.i,#3.v] [--dc]
//   npm run -s circuit -- convert FILE             as XML, if it's in the old text format
//   npm run -s circuit -- elements [TEXT]          the kinds of parts there are, as XML with their pins
//   npm run -s circuit -- model mosfet NAME vth=2 ron=22m@10,35m@4.5 ...    see modelHelp below
//   npm run -s circuit -- model diode NAME vf=0.7@10m,1@1 ...
//   npm run -s circuit -- model spice FILE
//
// FILE can be - for standard input.  --json gives describe's and simulate's results as JSON.
// See ../CIRCUIT-FILES.md for the file format.

import { readFileSync } from "fs";
import { CirSim } from "../CirSim";
import { CircuitElm } from "../CircuitElm";
import { CircuitXMLSerializer } from "../CircuitXMLSerializer";
import { ElementFactory } from "../ElementFactory";
import { DiodeElm } from "../DiodeElm";
import { TransistorElm } from "../TransistorElm";
import { DatasheetError, diodeFromDatasheet, mosfetFromDatasheet, type DiodeKind } from "../DatasheetModels";
import { SimulationManager } from "../SimulationManager";
import { exportSpiceNetlist } from "../SpiceExporter";
import { importSpiceModels, parseSpiceNumber } from "../SpiceModelImport";
import { loadCircuit, makeApp, startSimulator } from "./simHarness";

export interface Pin { name: string; x: number; y: number; net: string; }
export interface Part { id: string; tag: string; kind: string; values: Record<string, string>; pins: Pin[]; }
export interface Description { parts: Part[]; nets: Record<string, string[]>; models: string[];
    problems: string[];     // what is certainly wrong
    notes: string[]; }          // what may be on purpose, like open pins

export interface Trace { probe: string; unit: string; min: number; max: number; average: number; end: number; values: number[]; }

// a mistake of the user's, to be shown without a stack trace
export class UsageError extends Error {}

const text = (doc: Node) => new XMLSerializer().serializeToString(doc);
const emptyDoc = () => new DOMParser().parseFromString("<cir/>", "text/xml") as unknown as Document;

// ---- loading

async function newApp(): Promise<any> {
    // (parts with a slider look at the screen's resolution)
    (globalThis as any).window ??= { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
    const app = await makeApp();
    app.repaint = () => {};
    // why the simulator stopped, which the app shows on the screen
    app.setStopElm = (_: unknown, message: string) => { app.stopMessage = message; };
    return app;
}

function setGrid(app: any, grid: number): void {
    app.gridSize = grid;
    app.snapGrid = (z: number) => Math.round(z / grid) * grid;
}

export async function open(source: string): Promise<any> {
    if (source.trim() === "")
        throw new UsageError("the file is empty");
    const app = await newApp();
    const attrs = /<cir\b([^>]*)>/.exec(source)?.[1] ?? "";
    const attr = (name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1];
    const line = /^\$ (\d+) \S+ \S+ \S+ \S+(?: \S+)?(?: (\S+))?/m.exec(source);
    const flags = parseInt(attr("f") ?? line?.[1] ?? "0");
    setGrid(app, flags & 2 ? 8 : 16);
    if (source.trimStart().startsWith("<"))
        checkXml(source);
    try {
        app.timeStep = loadCircuit(source, app);
    } catch (e) {
        throw new UsageError("can't load the circuit: " + (e instanceof Error ? e.message : e));
    }
    if (!(app.timeStep > 0))
        throw new UsageError("the time step (ts) isn't a positive number");
    app.sim.adjustTimeStep = (flags & 64) !== 0;
    app.sim.minTimeStep = parseFloat(attr("mts") ?? line?.[2] ?? "") || 50e-12;
    return app;
}

// The XML parser here takes anything it can make sense of, but a browser's doesn't
function checkXml(source: string): void {
    const open: string[] = [];
    let root = "";
    const rest = source.replace(/<!--[^]*?-->|<\?[^]*?\?>/g, "").replace(/<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/g,
        (_, close, name, _attrs, empty) => {
            root ||= name;
            if (close && open.pop() !== name)
                throw new UsageError(`this isn't well-formed XML: </${name}> doesn't close the element that's open`);
            if (!close && !empty)
                open.push(name);
            return "";
        });
    if (open.length > 0)
        throw new UsageError(`this isn't well-formed XML: <${open.pop()}> isn't closed`);
    const bad = /<.{0,60}/.exec(rest);
    if (bad)
        throw new UsageError("this isn't well-formed XML: " + bad[0]);
    if (root !== "cir")
        throw new UsageError("a circuit file has to have a <cir> element");
}

// ---- describing

// what the pins are called, if they're not just numbered
const PINS: Record<string, string[]> = {
    DiodeElm: ["anode", "cathode"], ZenerElm: ["anode", "cathode"], SchottkyElm: ["anode", "cathode"], LEDElm: ["anode", "cathode"], VaractorElm: ["anode", "cathode"],
    TransistorElm: ["base", "collector", "emitter"], OpAmpElm: ["-", "+", "out"], SCRElm: ["anode", "cathode", "gate"],
    TriacElm: ["MT2", "MT1", "gate"], DCVoltageElm: ["-", "+"], ACVoltageElm: ["-", "+"], VoltageElm: ["-", "+"],
    IGBTElm: ["gate", "emitter", "collector"],
};

function pinName(e: any, i: number): string {
    if (e.isMosfetElm?.())
        return (e.pnp === 1 ? ["gate", "source", "drain", "body"] : ["gate", "drain", "source", "body"])[i] ?? String(i);
    const chip = e.pins?.[i];
    if (chip)
        return chip.text || (chip.clock ? "clk" : String(i));
    return PINS[e.constructor.name]?.[i] ?? String(i);
}

// an element as it's saved, without the models it uses
function savedElement(e: any): Element {
    const doc = emptyDoc();
    const elem = doc.createElement(e.getXmlDumpType());
    e.dumpXml(doc, elem);
    return elem;
}

function kindOf(e: any): string {
    const info: string[] = [];
    try { e.getInfo(info); } catch {}
    return info[0] || e.getClassName().replace(/Elm$/, "");
}

export function describe(app: any): Description {
    const elms: any[] = app.elmList;
    const problems: string[] = [];
    const nets = new Map<any, string[]>();
    try {
        for (const [e, n] of exportSpiceNetlist(elms).postNets)
            nets.set(e, n);
    } catch (e) {
        problems.push("can't work out the nets: " + (e instanceof Error ? e.message : e));
    }
    const models = new Set<string>();
    const parts: Part[] = elms.map((e, i) => {
        const values: Record<string, string> = {};
        const saved = savedElement(e);
        for (const a of Array.from(saved.attributes))
            if (a.name !== "x" && !(a.name === "f" && a.value === "0"))
                values[a.name] = a.value;
        if (e.modelName)
            models.add(e.modelName);
        const pins = Array.from({ length: e.getPostCount() }, (_, k) => {
            const p = e.getPost(k);
            return { name: pinName(e, k), x: p.x, y: p.y, net: nets.get(e)?.[k] ?? "?" };
        });
        return { id: "#" + i, tag: saved.tagName, kind: kindOf(e), values, pins };
    });
    const byNet: Record<string, string[]> = {};
    for (const p of parts)
        if (!isWire(p))
            for (const pin of p.pins)
                (byNet[pin.net] ??= []).push(`${p.id}.${pin.name}`);
    return { parts, nets: byNet, models: [...models], ...connections(parts, problems) };
}

const isWire = (p: Part) => p.tag === "w" || p.tag === "rw";

// pins that aren't connected to anything
function connections(parts: Part[], problems: string[]): { problems: string[], notes: string[] } {
    if (parts.length === 0)
        return { problems: [...problems, "there are no parts"], notes: [] };
    const notes: string[] = [];
    const at = new Map<string, string[]>();
    for (const p of parts)
        for (const pin of p.pins) {
            const key = pin.x + "," + pin.y;
            at.set(key, [...(at.get(key) ?? []), `${p.id}.${pin.name}`]);
        }
    for (const [key, pins] of at) {
        if (pins.length > 1)
            continue;
        const [x, y] = key.split(",").map(Number) as [number, number];
        // the usual mistake: wires only connect at their ends
        const crossed = parts.find(p => {
            if (!isWire(p) || p.pins.length < 2 || pins[0]!.startsWith(p.id + "."))
                return false;
            const [a, b] = p.pins as [Pin, Pin];
            return (b.x - a.x) * (y - a.y) === (b.y - a.y) * (x - a.x) &&
                x >= Math.min(a.x, b.x) && x <= Math.max(a.x, b.x) && y >= Math.min(a.y, b.y) && y <= Math.max(a.y, b.y);
        });
        if (crossed)
            problems.push(`${pins[0]} at ${key} is in the middle of wire ${crossed.id}, which doesn't connect them: split the wire there`);
        else
            notes.push(`${pins[0]} at ${key} isn't connected`);
    }
    for (const p of parts)
        if (!isWire(p) && p.pins.length === 2 && p.pins[0]!.net === p.pins[1]!.net && p.pins[0]!.net !== "?")
            (p.tag === "v" ? problems : notes).push(`${p.id} (${p.kind}) is shorted: both its pins are on net ${p.pins[0]!.net}`);
    if (!parts.some(p => p.pins.some(pin => pin.net === "0")))
        notes.push("there's no ground, so voltages are relative to a node the simulator picks");
    return { problems, notes };
}

// ---- simulating

// Runs the circuit from reset until time, calling onStep after each step.  The simulator runs
// for as long as the clock says it may, so it's given one that only moves between runs
export function run(app: any, time: number, onStep: () => void): void {
    const sim = app.sim, realNow = Date.now;
    let now = 1e6;
    Date.now = () => now;
    try {
        app.onTimeStep = () => { if (sim.t <= time * (1 + 1e-9)) onStep(); };
        try {
            startSimulator(app, app.timeStep);
        } catch (e) {
            throw new UsageError("the simulator stopped: " + (e instanceof Error ? e.message : e));
        }
        sim.lastIterTime = 0;
        const step = (first: boolean) => {
            try {
                sim.runCircuit(first);
            } catch (e) {
                if (!SimulationManager.isStop(e))
                    throw e;
                app.stopMessage = (e as Error).message;
            }
            if (app.stopMessage)
                throw new UsageError(`the simulator stopped at t=${show(sim.t, "s")}: ${app.stopMessage}`);
        };
        step(true);
        for (let stuck = 0; sim.t < time * (1 - 1e-9); ) {
            const t = sim.t;
            app.ui.lastFrameTime = ++now;
            step(false);
            stuck = sim.t > t ? 0 : stuck + 1;
            if (stuck === 1000)
                throw new UsageError(`the simulator doesn't get past t=${show(sim.t, "s")} (time step ${show(sim.timeStep, "s")})`);
        }
    } finally {
        Date.now = realNow;
        app.onTimeStep = () => {};
    }
}

// what a probe reads: a net's voltage, a part's (#3.v) or its current (#3.i), or that into one
// of its pins (#3.gate.i)
function probeReader(app: any, d: Description, probe: string): { unit: string, read: () => number } {
    const m = /^(#\d+)\.(?:(.+)\.)?([vi])$/.exec(probe);
    if (m) {
        const part = d.parts.find(p => p.id === m[1]), e = app.elmList[Number(m[1]!.slice(1))];
        if (!part)
            throw new UsageError(`there's no part ${m[1]}`);
        const unit = m[3] === "v" ? "V" : "A";
        if (!m[2])
            return { unit, read: m[3] === "v" ? () => e.getVoltageDiff() : () => e.getCurrent() };
        const k = part.pins.findIndex(p => p.name === m[2]);
        if (k < 0)
            throw new UsageError(`${m[1]} has no pin ${m[2]}, only ${part.pins.map(p => p.name).join(", ")}`);
        // (the current out of the circuit and into the part)
        return { unit, read: m[3] === "v" ? () => e.nodes[k].v : () => -e.getCurrentIntoNode(k) };
    }
    if (probe === "0")
        return { unit: "V", read: () => 0 };
    for (const p of d.parts) {
        const k = p.pins.findIndex(pin => pin.net === probe), e = app.elmList[Number(p.id.slice(1))];
        // (wires may have no nodes of their own)
        if (k >= 0 && !isWire(p))
            return { unit: "V", read: () => e.nodes[k].v };
    }
    throw new UsageError(`there's no net ${probe}.  Nets: ${Object.keys(d.nets).join(", ")}`);
}

export function simulate(app: any, { time, samples = 20, probes }: { time?: number, samples?: number, probes?: string[] }): { time: number, steps: number, times: number[], traces: Trace[] } {
    const d = describe(app);
    const names = probes ?? Object.keys(d.nets).filter(n => n !== "0" && n !== "?");
    const stop = time ?? 1000 * app.timeStep;
    if (!(stop > 0) || !(samples >= 1))
        throw new UsageError("the time and number of samples have to be positive");
    const readers = names.map(n => probeReader(app, d, n));
    const traces: Trace[] = names.map((probe, i) => ({ probe, unit: readers[i]!.unit, min: Infinity, max: -Infinity, average: 0, end: 0, values: [] as number[] }));
    const times: number[] = [];
    let steps = 0, last = 0;
    run(app, stop, () => {
        const t = app.sim.t, sample = times.length < samples && t >= (times.length + 1) * stop / samples * (1 - 1e-9);
        traces.forEach((tr, i) => {
            const v = readers[i]!.read();
            tr.min = Math.min(tr.min, v);
            tr.max = Math.max(tr.max, v);
            tr.average += v * (t - last);
            tr.end = v;
            if (sample)
                tr.values.push(v);
        });
        if (sample)
            times.push(t);
        last = t;
        steps++;
    });
    for (const tr of traces)
        tr.average /= last;
    return { time: last, steps, times, traces };
}

export function check(app: any): { problems: string[], notes: string[] } {
    const { problems, notes } = describe(app);
    if (app.elmList.length === 0)
        return { problems, notes };
    app.elmList.forEach((e: any, i: number) => {
        if (e.isMosfetElm?.() && !e.model.fits(e.getChannel()))
            notes.push(`#${i} is ${e.getChannel()} channel, but its model ${e.modelName} is for ${e.model.channel} channel`);
        if (e instanceof TransistorElm && !e.model.fits(e.getType()))
            notes.push(`#${i} is ${e.getType().toUpperCase()}, but its model ${e.modelName} is for ${e.model.type.toUpperCase()}`);
        // (one for all types without a breakdown voltage is just never offered for a Zener diode)
        if (e instanceof DiodeElm && e.model.type !== "" && !e.model.fits(e.getTypes()))
            notes.push(`#${i} (${e.getElmType()}) has the model ${e.modelName}, which is for another type: ${e.model.type}`);
    });
    try {
        run(app, 200 * app.timeStep, () => {});
    } catch (e) {
        if (!(e instanceof UsageError))
            throw e;
        problems.push(e.message);
    }
    return { problems, notes };
}

// ---- converting, and what there is

export function toXml(app: any): string {
    Object.assign(app.ui, { currentBar: { getValue: () => 50 }, powerBar: { getValue: () => 50 } });
    app.hintType = -1;
    app.scopeManager.scopeCount = 0;
    const on = { getState: () => true };
    app.menus = { ...Object.fromEntries(["dots", "volts", "showValues"].map(n => [n + "CheckItem", on])),
                  powerCheckItem: { getState: () => false }, smallGridCheckItem: { getState: () => app.gridSize === 8 } };
    app.sim.maxTimeStep = app.timeStep;
    return new CircuitXMLSerializer(app).dumpCircuit();
}

// one of each kind of part, as it's saved, with where its pins are
export async function elements(filter: string): Promise<{ xml: string, kind: string, pins: string }[]> {
    const app = await newApp();
    setGrid(app, 16);
    const list = [];
    for (const cls of ((ElementFactory as any).classMap as Map<string, any>).keys()) {
        try {
            const e: any = CirSim.constructElement(cls, 0, 0);
            e.drag(96, 0);
            const xml = text(savedElement(e)), kind = kindOf(e);
            const pins = Array.from({ length: e.getPostCount() }, (_, k) => {
                const p = e.getPost(k);
                return `${pinName(e, k)}@${p.x},${p.y}`;
            }).join(" ");
            if ((cls + " " + kind + " " + xml).toLowerCase().includes(filter.toLowerCase()))
                list.push({ xml, kind, pins });
        } catch {}  // (one that needs a browser, or isn't a part)
    }
    return list;
}

// ---- models

const modelHelp = `model mosfet NAME vth=V ron=OHM@VGS[,OHM@VGS] [channel=n|p] [gfs=S@ID] [rg=OHM]
    [qg=C@VGS qgd=C@VDS | ciss=F crss=F] [coss=F] [vsd=V@IS] [vdss=V]
model diode NAME vf=V@I[,V@I[,V@I]] [bv=V[@I]] [kind=silicon|schottky|led|zener]
model spice FILE
Values can have SPICE's suffixes (22m, 1.5n, 10meg).  For p channel, leave out the minus signs.`;

function modelXml(models: { dumpXml(doc: Document): void }[]): string {
    const doc = emptyDoc();
    for (const m of models)
        m.dumpXml(doc);
    return Array.from(doc.documentElement.children).map(e => text(e)).join("\n");
}

export async function model(args: string[]): Promise<{ xml: string, notes: string[] }> {
    const [type, name, ...rest] = args;
    if (!type || !name || !["mosfet", "diode", "spice"].includes(type))
        throw new UsageError(modelHelp);
    await newApp();
    if (type === "spice") {
        const r = importSpiceModels(read(name));
        if (r.models.length === 0)
            throw new UsageError("no models that can be read" + (r.leftOut.length ? ": " + r.leftOut.join(", ") : ""));
        return { xml: modelXml(r.models), notes: [...(r.leftOut.length ? ["left out: " + r.leftOut.join(", ")] : []),
                                                  ...(r.ignored.length ? ["not simulated: " + r.ignored.join(", ")] : [])] };
    }
    const values = new Map<string, string>();
    const known = type === "mosfet" ? "channel vth ron gfs rg qg qgd ciss coss crss vsd vdss" : "vf bv kind";
    for (const a of rest) {
        const [, key, value] = /^(\w+)=(.+)$/.exec(a) ?? [];
        if (!key || !known.split(" ").includes(key))
            throw new UsageError(`unknown value ${a}\n${modelHelp}`);
        values.set(key, value!);
    }
    const number = (s: string) => {
        const v = parseSpiceNumber(s);
        if (!(v >= 0))
            throw new UsageError(`${s} isn't a positive number`);
        return v;
    };
    // "22m@10,35m@4.5"
    const pairs = (key: string) => (values.get(key) ?? "").split(",").filter(s => s)
        .map(s => { const [v, at] = s.split("@"); return [number(v!), at === undefined ? 0 : number(at)] as const; });
    const single = (key: string) => pairs(key)[0] ?? [0, 0] as const;
    let r;
    if (type === "mosfet") {
        const [gfs, qg, qgd, vsd] = [single("gfs"), single("qg"), single("qgd"), single("vsd")];
        if (!values.has("vth"))
            throw new UsageError("vth is missing\n" + modelHelp);
        const channel = values.get("channel") ?? "";
        if (channel !== "" && channel !== "n" && channel !== "p")
            throw new UsageError(`unknown channel ${channel}\n${modelHelp}`);
        r = mosfetFromDatasheet({
            channel, vth: single("vth")[0], ron: pairs("ron").map(([r, vgs]) => ({ r, vgs })), gfs: gfs[0], gfsCurrent: gfs[1], gateResistance: single("rg")[0],
            qg: qg[0], qgVgs: qg[1], qgd: qgd[0], qgVds: qgd[1], ciss: single("ciss")[0], coss: single("coss")[0], crss: single("crss")[0],
            vsd: vsd[0], vsdCurrent: vsd[1], vdss: single("vdss")[0] });
    } else {
        const kind = values.get("kind") ?? "silicon";
        if (!["silicon", "schottky", "led", "zener"].includes(kind))
            throw new UsageError(`unknown kind ${kind}\n${modelHelp}`);
        r = diodeFromDatasheet({ kind: kind as DiodeKind, forward: pairs("vf").map(([v, i]) => ({ v, i })),
                                 breakdown: single("bv")[0], breakdownCurrent: single("bv")[1] });
    }
    r.model.name = name;
    return { xml: modelXml([r.model]), notes: [...r.checks.map(c => `${c.label}: datasheet ${show(c.wanted, c.unit)}, model ${show(c.got, c.unit)}`), ...r.notes] };
}

// ---- the command line

export function show(v: number, unit: string): string {
    if (v === 0 || !Number.isFinite(v))
        return v + " " + unit;
    const e = Math.max(-5, Math.min(3, Math.floor(Math.log10(Math.abs(v) * (1 + 1e-12)) / 3)));
    return +(v / Math.pow(1000, e)).toPrecision(4) + " " + ["f", "p", "n", "u", "m", "", "k", "M", "G"][e + 5] + unit;
}

const read = (file: string) => {
    try {
        return readFileSync(file === "-" ? 0 : file, "utf8");
    } catch (e) {
        throw new UsageError(`can't read ${file}`);
    }
};

function describeText(d: Description): string {
    const out = ["Parts:"];
    for (const p of d.parts.filter(p => !isWire(p))) {
        const values = Object.entries(p.values).map(([k, v]) => `${k}=${/\s/.test(v) || v === "" ? JSON.stringify(v) : v}`).join(" ");
        out.push(`  ${p.id} <${p.tag}> ${p.kind}${values ? "  " + values : ""}`);
        if (p.pins.length > 0)
            out.push("      " + p.pins.map(pin => `${pin.name}@${pin.x},${pin.y}=${pin.net}`).join("  "));
    }
    const wires = d.parts.filter(isWire);
    if (wires.length > 0)
        out.push("Wires:", ...wires.map(p => `  ${p.id} ${p.pins.map(pin => `${pin.x},${pin.y}`).join(" to ")}  ${p.pins[0]?.net}`));
    out.push("Nets (0 is ground):", ...Object.entries(d.nets).map(([n, pins]) => `  ${n}: ${pins.join(" ")}`));
    if (d.models.length > 0)
        out.push("Models: " + d.models.join(", "));
    for (const [title, list] of [["Problems:", d.problems], ["Notes:", d.notes]] as const)
        if (list.length > 0)
            out.push(title, ...list.map(p => "  " + p));
    return out.join("\n");
}

function table(rows: string[][]): string {
    const width = rows[0]!.map((_, i) => Math.max(...rows.map(r => r[i]!.length)));
    return rows.map(r => r.map((c, i) => c.padEnd(width[i]!)).join("  ").trimEnd()).join("\n");
}

export async function main(argv: string[], print: (s: string) => void): Promise<number> {
    const opt = (name: string) => argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
    const flag = (name: string) => argv.includes("--" + name);
    const bad = argv.find(a => /^--/.test(a) && !/^--(json$|time=|samples=|probe=)/.test(a));
    if (bad)
        throw new UsageError("unknown option " + bad);
    const [command, ...args] = argv.filter(a => !a.startsWith("--"));
    const number = (name: string) => {
        const s = opt(name);
        if (s === undefined)
            return undefined;
        const v = parseSpiceNumber(s);
        if (!(v > 0))
            throw new UsageError(`--${name} isn't a positive number`);
        return v;
    };
    if (command === "elements") {
        for (const e of await elements(args[0] ?? ""))
            print(`${e.xml}  ${e.kind}${e.pins ? "  " + e.pins : ""}`);
        return 0;
    }
    if (command === "model") {
        const r = await model(args);
        print(r.xml);
        for (const n of r.notes)
            print(`<!-- ${n.replace(/--/g, "- -")} -->`);
        return 0;
    }
    if (!command || !["describe", "check", "simulate", "convert"].includes(command) || args.length === 0)
        throw new UsageError("usage: circuit.ts describe|check|simulate|convert FILE, elements [TEXT], or model ...\n" + modelHelp);
    if (command === "check") {
        let status = 0;
        for (const file of args) {
            const { problems, notes } = await open(read(file)).then(check, e => {
                if (e instanceof UsageError)
                    return { problems: [e.message], notes: [] as string[] };
                throw e;
            });
            print([`${file}: ${problems.length === 0 ? "OK" : "problems"}`, ...problems.map(p => "  " + p), ...notes.map(n => "  note: " + n)].join("\n"));
            if (problems.length > 0)
                status = 1;
        }
        return status;
    }
    const app = await open(read(args[0]!));
    if (command === "convert")
        print(toXml(app).trimEnd());
    else if (command === "describe") {
        const d = describe(app);
        print(flag("json") ? JSON.stringify(d, null, 1) : describeText(d));
    } else {
        const r = simulate(app, { time: number("time"), samples: number("samples"), probes: opt("probe")?.split(",") });
        if (flag("json")) {
            print(JSON.stringify(r));
            return 0;
        }
        print(`${show(r.time, "s")}, ${r.steps} steps`);
        print(table([["probe", "min", "max", "average", "end"], ...r.traces.map(t => [t.probe, ...[t.min, t.max, t.average, t.end].map(v => show(v, t.unit))])]));
        print("");
        print(table([["t", ...r.traces.map(t => t.probe)], ...r.times.map((t, i) => [show(t, "s"), ...r.traces.map(tr => show(tr.values[i]!, tr.unit))])]));
    }
    return 0;
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("scripts/circuit.ts")) {
    // the simulator's own messages don't belong in the results
    const log = console.log;
    console.log = () => {};
    main(process.argv.slice(2), s => log(s)).then(status => { process.exitCode = status; }, e => {
        console.error(e instanceof UsageError || e instanceof DatasheetError ? e.message : e);
        process.exitCode = 2;
    });
}
