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

import type { Editable } from "./Editable";
import { EditInfo } from "./EditInfo";
import { CircuitXMLSerializer } from "./CircuitXMLSerializer";
import { CircuitXMLDeserializer } from "./CircuitXMLDeserializer";
import { ModelRegistry } from "./ModelRegistry";
import { CirSim } from "./CirSim";
import { Locale } from "./Locale";
import { compileScript, ScriptError, type CompiledScript, type ScriptHost } from "./ScriptCompiler";

// what scripts can use besides the language itself (see ScriptChipElm)
const hostFunctions: ScriptHost["functions"] = {
    v: [1, 2], i: [1, 1], connect: [2, 3], drive: [2, 4], current: [3, 3],
};
const hostVariables = ["time", "dt"];

const defaultScript = `// Inverter with a Schmitt trigger input
const rising = 3, falling = 2;  // input thresholds, in volts
const ohms = 50;                // of the output

let on = false;

// runs once every timestep
function step() {
  if (v(IN) > rising) on = true;
  if (v(IN) < falling) on = false;
  drive(OUT, on ? 0 : 5, ohms);
}`;

// (typical values for drivers like this, not those of a certain part)
const halfBridgeScript = `// Half bridge gate driver with bootstrap supply
const threshold = 2.5;    // of the inputs, in volts
const minSupply = 8;      // outputs stay off below this
const deadTime = 300e-9;  // both outputs are off this long
const highOhms = 10;      // from the outputs to their supplies
const lowOhms = 5;        // from the outputs to VS and COM

let high = false, low = false;
let lastOff = -1;

function step() {
  const powered = v(VCC, COM) > minSupply;
  const hin = v(HIN, COM) > threshold;
  const lin = v(LIN, COM) > threshold;

  // both inputs on turns both outputs off
  const wantHigh = powered && hin && !lin && v(VB, VS) > minSupply;
  const wantLow = powered && lin && !hin;

  if ((high && !wantHigh) || (low && !wantLow)) {
    high = false;
    low = false;
    lastOff = time;
  }
  if (time - lastOff >= deadTime) {
    high = wantHigh;
    low = wantLow;
  }

  if (high) connect(HO, VB, highOhms); else connect(HO, VS, lowOhms);
  if (low) connect(LO, VCC, highOhms); else connect(LO, COM, lowOhms);
}`;

const maxPins = 100;

// A scripted chip's pins, and the script that says what it does
export class ScriptModel implements Editable {
    static readonly registry = new ModelRegistry<ScriptModel>(
        () => ScriptModel.createModelMap(), "scriptmodel:", (m, doc) => m.dumpXml(doc));

    flags: number = 0;
    name: string = "";
    // pin names, from top to bottom.  Empty ones leave a gap
    leftPins: string[] = ["IN"];
    rightPins: string[] = ["OUT"];
    script: string = defaultScript;

    dumped: boolean = false;
    readOnly: boolean = false;
    builtIn: boolean = false;

    // null if there's an error in it
    compiled: CompiledScript | null = null;
    error: string | null = null;

    constructor(copy?: ScriptModel) {
        if (copy) {
            this.flags     = copy.flags;
            this.leftPins  = copy.leftPins;
            this.rightPins = copy.rightPins;
            this.script    = copy.script;
        }
        this.compile();
    }

    private static createModelMap(): void {
        ScriptModel.addDefaultModel("default", new ScriptModel());
        const m = new ScriptModel();
        m.leftPins  = ["VCC", "HIN", "LIN", "COM"];
        m.rightPins = ["VB", "HO", "VS", "LO"];
        m.script    = halfBridgeScript;
        m.compile();
        ScriptModel.addDefaultModel("half-bridge-driver", m);
    }

    private static addDefaultModel(name: string, m: ScriptModel): void {
        m.readOnly = m.builtIn = true;
        m.name = name;
        ScriptModel.registry.setGlobal(m);
    }

    static getModelWithNameOrCopy(name: string, oldModel: ScriptModel | null): ScriptModel {
        const m = ScriptModel.registry.get(name);
        if (m)
            return m;
        if (!oldModel)
            return ScriptModel.registry.get("default")!;
        const copy = new ScriptModel(oldModel);
        copy.name = name;
        ScriptModel.registry.setLocal(copy);
        return copy;
    }

    static getModelList(): ScriptModel[] {
        return [...new Set(ScriptModel.registry.models())].sort((a, b) => a.name.localeCompare(b.name));
    }

    // the pins' names in the order of the chip's posts, and what a script knows them as
    pinNames(): string[] { return [...this.leftPins, ...this.rightPins].filter(p => p !== ""); }

    compile(): void {
        this.compiled = null;
        this.error = null;
        try {
            const pins = this.pinNames();
            if (pins.length === 0)
                throw new ScriptError("there are no pins");
            if (pins.length > maxPins)
                throw new ScriptError("there are too many pins");
            const constants: Record<string, number> = Object.create(null);
            pins.forEach((pin, i) => {
                if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(pin))
                    throw new ScriptError(pin + " can't be used as a pin name (only letters, digits and _)");
                if (pin in constants)
                    throw new ScriptError("there are two pins called " + pin);
                constants[pin] = i;
            });
            this.compiled = compileScript(this.script, { functions: hostFunctions, variables: hostVariables, constants });
        } catch (e) {
            if (!(e instanceof ScriptError))
                throw e;
            this.error = ScriptModel.errorText(e);
        }
    }

    static errorText(e: ScriptError): string {
        return e.line > 0 ? Locale.LSF("line %1", e.line) + ": " + e.message : e.message;
    }

    pickName(): void {
        this.name = ScriptModel.registry.uniqueName("script");
        ScriptModel.registry.setLocal(this);
    }

    dumpXml(doc: Document): void {
        this.dumped = true;
        const elem = doc.createElement("scm");
        CircuitXMLSerializer.dumpAttr(elem, "nm", this.name);
        CircuitXMLSerializer.dumpAttr(elem, "f", this.flags);
        CircuitXMLSerializer.dumpAttr(elem, "l", this.leftPins.join(","));
        CircuitXMLSerializer.dumpAttr(elem, "r", this.rightPins.join(","));
        elem.appendChild(doc.createTextNode(this.script));
        doc.documentElement.appendChild(elem);
    }

    static undumpModelXml(xml: CircuitXMLDeserializer): ScriptModel {
        const m = ScriptModel.registry.getForLoad(xml.parseStringAttr("nm", null)!, () => new ScriptModel());
        m.undumpXml(xml);
        return m;
    }

    undumpXml(xml: CircuitXMLDeserializer): void {
        this.flags     = xml.parseIntAttr("f", this.flags);
        this.leftPins  = ScriptModel.parsePins(xml.parseStringAttr("l", null) ?? "");
        this.rightPins = ScriptModel.parsePins(xml.parseStringAttr("r", null) ?? "");
        this.script    = (xml.parseContents() ?? "").trim();
        this.compile();
    }

    private static parsePins(s: string): string[] {
        return s.trim() === "" ? [] : s.split(",").map(p => p.trim());
    }

    getEditTitle(): string { return "Edit Script Model"; }

    getEditInfo(n: number): EditInfo | null {
        if (n < 0 || n > 3)
            return null;
        const ei = new EditInfo(["Model Name", "Left Pins", "Right Pins", EditInfo.makeLink("scriptchip.html", "Script")][n], 0, -1, -1);
        if (n < 3)
            ei.text = [this.name, this.leftPins.join(","), this.rightPins.join(",")][n];
        else {
            ei.setErrorFieldName("Script");
            ei.textArea = { value: this.script, rows: 24, cols: 70, code: true };
        }
        return ei;
    }

    setEditValue(n: number, ei: EditInfo): void {
        if (n === 0 && ei.textf!.value !== this.name)
            ScriptModel.registry.rename(this, ei.textf!.value);
        if (n === 1)
            this.leftPins = ScriptModel.parsePins(ei.textf!.value);
        if (n === 2)
            this.rightPins = ScriptModel.parsePins(ei.textf!.value);
        if (n !== 3)
            return;
        // (the script comes last, when we have everything it needs)
        this.script = (ei.textArea.element as HTMLTextAreaElement).value;
        this.compile();
        if (this.error)
            ei.setError(this.error);
        ScriptModel.registry.resave(this);
        CirSim.theApp.updateModels();
    }
}
