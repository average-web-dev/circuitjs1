/*
    Copyright (C) Paul Falstad

    This file is part of CircuitJS1.

    CircuitJS1 is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 2 of the License, or
    (at your option) any later version.

    CircuitJS1 is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with CircuitJS1.  If not, see <http://www.gnu.org/licenses/>.
*/

import { ChipElm, Pin } from "./ChipElm";
import { CircuitElm } from "./CircuitElm";
import { CircuitNode } from "./CircuitNode";
import { CirSim } from "./CirSim";
import { StringTokenizer } from "./StringTokenizer";
import { EditInfo } from "./EditInfo";
import { Choice } from "./Choice";
import { Font } from "./Font";
import { Graphics } from "./Graphics";
import { Locale } from "./Locale";
import { CircuitXMLSerializer } from "./CircuitXMLSerializer";
import { CircuitXMLDeserializer } from "./CircuitXMLDeserializer";
import { ScriptModel } from "./ScriptModel";
import { ScriptError, type CompiledScript, type ScriptInstance, type ScriptValue } from "./ScriptCompiler";

// something between two pins, or between a pin and ground (-1): a resistor in series with a
// voltage source, or if the conductance is 0, a current source.  Either way, the current from
// a to b is conductance*(Va-Vb) + current
interface Connection { a: number; b: number; conductance: number; current: number; }

const minOhms = 1e-3, defaultOhms = 1;
// from each pin to ground, so there's a path when nothing else is connected
const leakOhms = 1e9;
const maxConnections = 1000;

// A chip whose behavior is written as a script (see ScriptCompiler for the language).
//
// The script's step() runs once after every timestep, and sees the voltages and currents at the
// end of it.  It says what's connected between the pins, which is then there for the next
// timestep.  So within a timestep, the chip is just resistors and sources.
export class ScriptChipElm extends ChipElm {
    static lastModelName: string = "default";

    // (set by setupPins(), which is called before the fields here would be initialized)
    declare model: ScriptModel;
    declare modelName: string;
    models: ScriptModel[] = [];

    private connections: Connection[] = [];
    // the running script, and what it was compiled from
    private script: ScriptInstance | null = null;
    private running: CompiledScript | null = null;
    // what went wrong while running it
    private scriptError: string | null = null;
    // the time since the script was started, and the last timestep
    private variables: number[] = [0, 0];
    private savedState: string | null = null;

    constructor(xx: number, yy: number);
    constructor(xa: number, ya: number, xb: number, yb: number, f: number, st: StringTokenizer);
    constructor(xa: number, ya: number, xb?: number, yb?: number, f?: number, st?: StringTokenizer) {
        if (xb === undefined)
            super(xa, ya);
        else
            super(xa, ya, xb, yb!, f!, st!);
    }

    setupPins(): void {
        this.modelName ??= ScriptChipElm.lastModelName;
        this.model = ScriptModel.getModelWithNameOrCopy(this.modelName, this.model ?? null);
        this.modelName = this.model.name;
        const { leftPins, rightPins } = this.model;
        this.sizeX = 3;
        this.sizeY = Math.max(leftPins.length, rightPins.length, 1);
        this.pins = [];
        for (const [names, side] of [[leftPins, ChipElm.SIDE_W], [rightPins, ChipElm.SIDE_E]] as [string[], number][])
            names.forEach((name, pos) => {
                if (name !== "")
                    this.pins.push(new Pin(this, pos, side, name));
            });
    }

    getPostCount(): number { return this.pins?.length ?? 0; }
    getVoltageSourceCount(): number { return 0; }
    isDigitalChip(): boolean { return false; }
    nonLinear(): boolean { return true; }
    getConnection(n1: number, n2: number): boolean { return true; }
    hasGroundConnection(n1: number): boolean { return true; }
    getDumpType(): number { return 445; }
    getXmlDumpType(): string { return "ScriptChip"; }
    getElmType(): string { return "scripted chip"; }
    getChipName(): string { return this.modelName === "default" ? "scripted chip" : this.modelName; }

    dumpXml(doc: Document, elem: Element): void {
        if (!(this.model.builtIn || this.model.dumped))
            this.model.dumpXml(doc);
        super.dumpXml(doc, elem);
        CircuitXMLSerializer.dumpAttr(elem, "mo", this.modelName);
    }

    dumpXmlState(doc: Document, elem: Element): void {
        super.dumpXmlState(doc, elem);
        const state = this.script ? JSON.stringify([this.variables, this.script.save(),
            this.connections.map(c => [c.a, c.b, c.conductance, c.current])]) : this.savedState;
        if (state != null)
            CircuitXMLSerializer.dumpAttr(elem, "ss", state);
    }

    undumpXml(xml: CircuitXMLDeserializer): void {
        this.modelName = xml.parseStringAttr("mo", null) ?? this.modelName;
        super.undumpXml(xml);
        this.stopScript();
        // the script is started when it first runs, since its model may not be loaded yet
        this.savedState = xml.parseStringAttr("ss", null);
        this.restoreConnections();
    }

    updateModels(): void {
        const old = this.pins.map(p => p.text).join();
        this.setupPins();
        this.allocNodes();
        super.updateModels();
        this.setPoints();
        if ((this.running ?? this.model.compiled) !== this.model.compiled || old !== this.pins.map(p => p.text).join())
            this.stopScript();
    }

    reset(): void {
        super.reset();
        this.stopScript();
    }

    private stopScript(): void {
        this.script = this.running = this.scriptError = this.savedState = null;
        this.connections = [];
        this.variables = [0, 0];
        for (const p of this.pins)
            p.current = 0;
    }

    // the saved state, if it's one of ours.  It's from a circuit file, so it could be anything
    private parseState(): [number[], ScriptValue[], number[][]] | null {
        try {
            const state = JSON.parse(this.savedState!);
            const isNumbers = (a: unknown, n: number) => Array.isArray(a) && a.length === n && a.every(x => Number.isFinite(x));
            const pin = (x: number, min: number) => Number.isInteger(x) && x >= min && x < this.pins.length;
            if (Array.isArray(state) && isNumbers(state[0], 2) && Array.isArray(state[1]) && Array.isArray(state[2]) &&
                    state[2].length <= maxConnections &&
                    state[2].every((c: any) => isNumbers(c, 4) && pin(c[0], 0) && pin(c[1], -1) && c[2] >= 0 && c[2] <= 1 / minOhms))
                return state as [number[], ScriptValue[], number[][]];
        } catch { /* not ours */ }
        return null;
    }

    private restoreConnections(): void {
        const state = this.savedState !== null ? this.parseState() : null;
        this.connections = (state?.[2] ?? []).map(([a, b, conductance, current]) => ({ a, b, conductance, current }));
    }

    private startScript(): void {
        const connected = this.connections;
        this.running = this.model.compiled;
        this.script = this.running!.start({
            v: (a, b) => this.voltage(a) - (b === undefined ? 0 : this.voltage(b)),
            i: a => { this.checkPin(a); return -this.pins[a].current; },
            connect: (a, b, ohms = defaultOhms) => this.connect(a, b, ohms, 0),
            drive: (a, volts, ohms = defaultOhms, b) => this.connect(a, b, ohms, volts),
            current: (a, b, amps) => this.addConnection(a, b, 0, amps),
        }, this.variables);
        const state = this.savedState !== null ? this.parseState() : null;
        if (state) {
            [this.variables[0], this.variables[1]] = state[0];
            this.script.restore(state[1]);
            this.connections = connected;
        }
        this.savedState = null;
    }

    private checkPin(n: number): void {
        if (!Number.isInteger(n) || n < 0 || n >= this.pins.length)
            throw new ScriptError(n + " isn't a pin");
    }

    private voltage(n: number): number {
        this.checkPin(n);
        return this.nodes[n].v;
    }

    private connect(a: number, b: number | undefined, ohms: number, volts: number): number {
        if (!(ohms >= 0))
            throw new ScriptError("a resistance can't be " + ohms);
        const conductance = 1 / Math.max(ohms, minOhms);
        return this.addConnection(a, b, conductance, -volts * conductance);
    }

    private addConnection(a: number, b: number | undefined, conductance: number, current: number): number {
        this.checkPin(a);
        if (b !== undefined)
            this.checkPin(b);
        if (!Number.isFinite(current))
            throw new ScriptError("a voltage or current isn't a number");
        if (this.connections.length >= maxConnections)
            throw new ScriptError("there are too many connections");
        if (a !== b)
            this.connections.push({ a, b: b ?? -1, conductance, current });
        return 0;
    }

    private node(n: number): CircuitNode { return n < 0 ? CircuitNode.ground : this.nodes[n]; }

    stamp(): void {
        for (let i = 0; i !== this.pins.length; i++) {
            CircuitElm.sim.stampResistor(this.nodes[i], CircuitNode.ground, leakOhms);
            CircuitElm.sim.stampNonLinear(this.nodes[i]);
        }
    }

    doStep(): void {
        for (const c of this.connections) {
            const a = this.node(c.a), b = this.node(c.b);
            if (c.conductance > 0)
                CircuitElm.sim.stampConductance(a, b, c.conductance);
            CircuitElm.sim.stampCurrentSource(a, b, c.current);
        }
    }

    // (the digital chips' inputs and outputs, which we don't have)
    startIteration(): void {}

    // this only runs when a timestep has worked out, unlike startIteration() and doStep(), which
    // are repeated with a smaller one if it hasn't.  So the script doesn't see any step twice
    stepFinished(): void {
        this.findCurrents();
        if (this.scriptError !== null || this.model.compiled === null)
            return;
        try {
            if (this.script === null)
                this.startScript();
            const dt = CircuitElm.sim.timeStep;
            this.variables[0] += dt;
            this.variables[1] = dt;
            this.connections = [];
            this.script!.step();
        } catch (e) {
            if (!(e instanceof ScriptError))
                throw e;
            this.connections = [];
            this.scriptError = ScriptModel.errorText(e);
        }
    }

    private findCurrents(): void {
        for (let i = 0; i !== this.pins.length; i++)
            this.pins[i].current = -this.nodes[i].v / leakOhms;
        for (const c of this.connections) {
            const current = c.conductance * (this.node(c.a).v - this.node(c.b).v) + c.current;
            this.pins[c.a].current -= current;
            if (c.b >= 0)
                this.pins[c.b].current += current;
        }
    }

    getPower(): number {
        return this.pins.reduce((power, p, i) => power - p.current * this.nodes[i].v, 0);
    }

    private getError(): string | null { return this.model.error ?? this.scriptError; }

    drawLabel(g: Graphics, x: number, y: number): void {
        if (this.getError() === null)
            return;
        g.setFont(new Font("normal", 0, 10 * this.csize));
        g.setColor("#ff4040");
        this.drawCenteredText(g, Locale.LS("error"), x, y, true);
    }

    getInfo(arr: string[]): void {
        super.getInfo(arr);
        const error = this.getError();
        if (error !== null)
            arr[1 + arr.findLastIndex(s => s != null)] = Locale.LS("error") + ": " + error;
    }

    getChipEditInfo(n: number): EditInfo | null {
        if (n === 0) {
            const ei = new EditInfo("Model", 0, -1, -1);
            this.models = ScriptModel.getModelList();
            ei.choice = new Choice();
            for (const m of this.models)
                ei.choice.add(m.name);
            ei.choice.select(this.models.indexOf(this.model));
            return ei.setStructural();
        }
        if (n === 1 || (n === 2 && !this.model.readOnly)) {
            const ei = new EditInfo("", 0, -1, -1);
            ei.button = { label: Locale.LS(n === 1 ? "Create New Model" : "Edit Model") };
            return ei;
        }
        return null;
    }

    setChipEditValue(n: number, ei: EditInfo): void {
        if (n === 0) {
            this.setModel(this.models[ei.choice!.getSelectedIndex()]);
            ScriptChipElm.lastModelName = this.modelName;
            ei.newDialog = true;
        }
        if (n === 1 || n === 2) {
            const model = n === 1 ? new ScriptModel(this.model) : this.model;
            // the dialog is loaded when it's first needed
            import("./EditScriptModelDialog").then(({ EditScriptModelDialog }) => {
                const dialog = new EditScriptModelDialog(model, CirSim.theApp, n === 1 ? this : null);
                CirSim.customLogicEditDialog = dialog;
                dialog.show(320);
            });
        }
    }

    setModel(m: ScriptModel): void {
        this.model = m;
        this.modelName = m.name;
        this.updateModels();
    }
}
