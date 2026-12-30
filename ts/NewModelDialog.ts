/*
    Copyright (C) Paul Falstad and Iain Sharp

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
import { CirSim } from "./CirSim";
import { DatasheetError, diodeFromDatasheet, mosfetFromDatasheet, parseDatasheetValue, type Check, type DiodeKind, type Result } from "./DatasheetModels";
import { Dialog } from "./Dialog";
import { DiodeModel } from "./DiodeModel";
import { CircuitElm } from "./CircuitElm";
import { Locale } from "./Locale";
import { MosfetModel, type Channel } from "./MosfetModel";
import type { ModelRegistry } from "./ModelRegistry";
import { importSpiceModels } from "./SpiceModelImport";
import { TransistorModel } from "./TransistorModel";

type Model = DiodeModel | TransistorModel | MosfetModel;
type Kind = "mosfet" | "diode" | "spice";

interface Field { id: string; label: string; unit: string; }
// (each of fields is what belongs together, and stays on one line)
interface Group { title: string; hint?: string; fields: Field[][]; }

// a value and what it's measured at
const pair = (id: string, label: string, unit: string, id2: string, label2: string, unit2: string): Field[] =>
    [{ id, label, unit }, { id: id2, label: label2, unit: unit2 }];

const MOSFET_GROUPS: Group[] = [
    { title: "Channel", hint: "Use typical values. The second on resistance, at a lower gate-source voltage, is optional.", fields: [
        [{ id: "vth", label: "VGS(th)", unit: "V" }],
        pair("ron1", "RDS(on)", "mΩ", "vgs1", "at VGS", "V"),
        pair("ron2", "RDS(on)", "mΩ", "vgs2", "at VGS", "V"),
        pair("gfs", "gfs", "S", "gfsI", "at ID", "A") ] },
    { title: "Gate charge (optional)", hint: "Better than the capacitances for how fast it switches.", fields: [
        pair("qg", "Qg", "nC", "qgVgs", "at VGS", "V"),
        pair("qgd", "Qgd", "nC", "qgVds", "at VDS", "V") ] },
    { title: "Capacitances and gate resistance (optional)", fields: [
        [{ id: "ciss", label: "Ciss", unit: "pF" }], [{ id: "coss", label: "Coss", unit: "pF" }],
        [{ id: "crss", label: "Crss", unit: "pF" }], [{ id: "rg", label: "RG", unit: "Ω" }] ] },
    { title: "Body diode and breakdown (optional)", fields: [
        pair("vsd", "VSD", "V", "vsdI", "at IS", "A"),
        [{ id: "vdss", label: "V(BR)DSS", unit: "V" }] ] },
];

const DIODE_GROUPS: Group[] = [
    { title: "Forward voltage", hint: "One to three values, at different currents. More make it more accurate.", fields: [
        pair("vf1", "VF", "V", "if1", "at IF", "mA"),
        pair("vf2", "VF", "V", "if2", "at IF", "mA"),
        pair("vf3", "VF", "V", "if3", "at IF", "mA") ] },
    { title: "Breakdown (optional)", hint: "VRRM or V(BR) of a diode, or VZ of a Zener diode.", fields: [
        pair("bv", "VR", "V", "ibv", "at IR", "mA") ] },
];

const DIODE_KINDS: [DiodeKind, string][] = [["silicon", "Silicon"], ["schottky", "Schottky"], ["led", "LED"], ["zener", "Zener"]];

// Makes models from a datasheet's values, or from SPICE's .model lines.  It shows what they'd be
// as the user types.  Names, from the user or a SPICE file, are always shown as text.
export class NewModelDialog extends Dialog {
    private kind: Kind = "mosfet";
    private kindSelect: HTMLSelectElement;
    private diodeKind: HTMLSelectElement;
    private channel: HTMLSelectElement;
    private nameInput: HTMLInputElement;
    private spiceText: HTMLTextAreaElement;
    private keep: HTMLInputElement;
    private resultEl: HTMLElement;
    private statusEl: HTMLElement;
    private createButton: HTMLButtonElement;
    private inputs = new Map<string, { input: HTMLInputElement, field: Field }>();
    private sections: { el: HTMLElement, kinds: Kind[] }[] = [];
    private models: Model[] = [];

    constructor() {
        super();
        this.closeOnEnter = false;
        this.dialogEl.classList.add("newModelDialog");
        const title = this.add(this.dialogEl, "div", "", Locale.LS("New Model From Datasheet"));
        title.style.fontWeight = "bold";

        const top = this.add(this.dialogEl, "div", "newModelTop");
        this.kindSelect = this.select(top, "Kind", [["mosfet", "MOSFET"], ["diode", "Diode"], ["spice", "SPICE .model lines"]]);
        this.kindSelect.onchange = () => { this.setKind(this.kindSelect.value as Kind); };
        this.diodeKind = this.select(this.section(["diode"], top), "Type", DIODE_KINDS);
        this.channel = this.select(this.section(["mosfet"], top), "Channel", [["n", "N-Channel"], ["p", "P-Channel"]]);
        const nameLabel = this.add(this.section(["mosfet", "diode"], top), "label", "", Locale.LS("Model Name"));
        this.nameInput = this.add(nameLabel, "input", "");
        this.nameInput.type = "text";
        this.nameInput.spellcheck = false;
        this.nameInput.autocomplete = "off";

        this.addGroups("mosfet", MOSFET_GROUPS);
        this.addGroups("diode", DIODE_GROUPS);
        this.add(this.section(["mosfet", "diode"]), "div", "newModelHint newModelGroup",
            Locale.LS("Numbers are in the unit shown. Others are possible too, like 1.5n or 0.022 Ω. For p channel MOSFETs, leave out the minus signs."));

        const spice = this.section(["spice"]);
        this.add(spice, "div", "newModelHint", Locale.LS("Paste one or more .model lines for diodes, transistors, MOSFETs or JFETs."));
        this.spiceText = this.add(spice, "textarea", "newModelText");
        this.spiceText.rows = 9;
        this.spiceText.spellcheck = false;
        this.spiceText.setAttribute("aria-label", "SPICE");
        this.spiceText.placeholder = ".model MYDIODE D(IS=2.5n RS=0.5 N=1.75 BV=100)";

        this.resultEl = this.add(this.dialogEl, "div", "newModelResult");
        const keepLabel = this.add(this.dialogEl, "label", "");
        this.keep = this.add(keepLabel, "input", "");
        this.keep.type = "checkbox";
        this.keep.checked = true;
        keepLabel.append(" " + Locale.LS("Keep in this browser, for all circuits"));

        this.statusEl = this.add(this.dialogEl, "div", "libraryStatus");
        this.statusEl.setAttribute("role", "status");
        const bottom = this.add(this.dialogEl, "div", "libraryBottomRow");
        bottom.style.gap = "8px";
        this.createButton = this.add(bottom, "button", "", Locale.LS("Create Model"));
        this.createButton.onclick = () => this.create();
        this.add(bottom, "button", "", Locale.LS("Done")).onclick = () => this.closeDialog();

        this.dialogEl.addEventListener("input", () => {
            this.setStatus("", false);
            this.calculate();
        });
        this.setKind("mosfet");
    }

    show(): void {
        super.show();
        this.nameInput.focus();
    }

    // ---- building the dialog

    private add<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, cls: string, text = ""): HTMLElementTagNameMap[K] {
        const el = document.createElement(tag);
        if (cls)
            el.className = cls;
        if (text)
            el.textContent = text;
        parent.appendChild(el);
        return el;
    }

    // a part of the dialog only for some kinds of model
    private section(kinds: Kind[], parent: HTMLElement = this.dialogEl): HTMLElement {
        const el = this.add(parent, "div", "");
        this.sections.push({ el, kinds });
        return el;
    }

    private select(parent: HTMLElement, label: string, options: [string, string][]): HTMLSelectElement {
        const el = this.add(this.add(parent, "label", "", Locale.LS(label)), "select", "");
        for (const [value, text] of options)
            this.add(el, "option", "", Locale.LS(text)).value = value;
        return el;
    }

    private addGroups(kind: Kind, groups: Group[]): void {
        const section = this.section([kind]);
        for (const g of groups) {
            const group = this.add(section, "div", "newModelGroup");
            this.add(group, "div", "newModelGroupTitle", Locale.LS(g.title));
            if (g.hint)
                this.add(group, "div", "newModelHint", Locale.LS(g.hint));
            const fields = this.add(group, "div", "newModelFields");
            for (const together of g.fields) {
                const el = this.add(fields, "div", "newModelPair");
                for (const field of together) {
                    const label = this.add(el, "label", "newModelField", Locale.LS(field.label));
                    const input = this.add(label, "input", "");
                    input.type = "text";
                    input.inputMode = "decimal";
                    input.autocomplete = "off";
                    input.id = "newModel_" + field.id;
                    label.append(field.unit);
                    this.inputs.set(field.id, { input, field });
                }
            }
        }
    }

    private setKind(kind: Kind): void {
        this.kind = kind;
        for (const s of this.sections)
            s.el.style.display = s.kinds.includes(kind) ? "" : "none";
        this.calculate();
    }

    // ---- calculating the model

    // a field's value, 0 if it's empty
    private value(id: string): number {
        const { input, field } = this.inputs.get(id)!;
        const v = parseDatasheetValue(input.value, field.unit);
        if (Number.isNaN(v)) {
            input.setAttribute("aria-invalid", "true");
            throw new DatasheetError(Locale.LSF("%1 isn't a number the dialog can read.", input.value.trim()));
        }
        return v;
    }

    private calculate(): void {
        this.models = [];
        this.resultEl.textContent = "";
        for (const { input } of this.inputs.values())
            input.removeAttribute("aria-invalid");
        try {
            if (this.kind === "spice")
                this.calculateSpice();
            else {
                const result = this.kind === "mosfet" ? this.mosfet() : this.diode();
                if (result) {
                    this.models = [result.model];
                    this.showResult(result);
                }
            }
        } catch (e) {
            if (!(e instanceof DatasheetError))
                throw e;
            this.add(this.resultEl, "div", "", e.message);
        }
        this.createButton.disabled = this.models.length === 0;
    }

    private isEmpty(groups: Group[]): boolean {
        return groups.every(g => g.fields.flat().every(f => this.inputs.get(f.id)!.input.value.trim() === ""));
    }

    private mosfet(): Result<MosfetModel> | null {
        if (this.isEmpty(MOSFET_GROUPS))
            return null;
        const v = (id: string) => this.value(id);
        return mosfetFromDatasheet({
            channel: this.channel.value as Channel, vth: v("vth"), ron: [{ r: v("ron1"), vgs: v("vgs1") }, { r: v("ron2"), vgs: v("vgs2") }],
            gfs: v("gfs"), gfsCurrent: v("gfsI"), gateResistance: v("rg"),
            ciss: v("ciss"), coss: v("coss"), crss: v("crss"),
            qg: v("qg"), qgVgs: v("qgVgs"), qgd: v("qgd"), qgVds: v("qgVds"),
            vdss: v("vdss"), vsd: v("vsd"), vsdCurrent: v("vsdI"),
        });
    }

    private diode(): Result<DiodeModel> | null {
        if (this.isEmpty(DIODE_GROUPS))
            return null;
        const v = (id: string) => this.value(id);
        return diodeFromDatasheet({
            kind: this.diodeKind.value as DiodeKind,
            forward: [1, 2, 3].map(i => ({ v: v("vf" + i), i: v("if" + i) })),
            breakdown: v("bv"), breakdownCurrent: v("ibv"),
        });
    }

    private calculateSpice(): void {
        const text = this.spiceText.value;
        if (text.trim() === "")
            return;
        const r = importSpiceModels(text);
        this.models = r.models;
        const list = (label: string, names: string[]) => {
            if (names.length > 0)
                this.add(this.resultEl, "div", "", Locale.LS(label) + names.join(", "));
        };
        if (r.models.length === 0 && r.leftOut.length === 0)
            throw new DatasheetError(Locale.LS("There are no .model lines in this text."));
        list("Models: ", r.models.map(m => `${m.name} (${NewModelDialog.typeName(m)})`));
        list("Left out, because they can't be imported: ", r.leftOut);
        list("SPICE parameters that aren't simulated: ", r.ignored);
    }

    // ---- showing it

    private showResult(result: Result<DiodeModel | MosfetModel>): void {
        const table = this.add(this.resultEl, "table", "");
        const row = (cells: string[], tag: "td" | "th" = "td") => {
            const tr = this.add(table, "tr", "");
            for (const c of cells)
                this.add(tr, tag, "", c);
        };
        row(["", Locale.LS("Datasheet"), Locale.LS("Model")], "th");
        for (const c of result.checks)
            row([c.label, NewModelDialog.show(c, c.wanted), NewModelDialog.show(c, c.got)]);
        this.add(this.resultEl, "div", "newModelHint", NewModelDialog.parameters(result.model));
        const notes = this.add(this.resultEl, "ul", "");
        for (const n of result.notes)
            this.add(notes, "li", "", n);
    }

    private static show(c: Check, v: number): string { return CircuitElm.getUnitText(v, c.unit === "Ω" ? Locale.ohmString : c.unit); }

    private static parameters(m: DiodeModel | MosfetModel): string {
        const u = CircuitElm.getUnitText, ohm = Locale.ohmString;
        const parts = m instanceof DiodeModel
            ? [`Is = ${m.saturationCurrent.toExponential(2)} A`, `N = ${m.emissionCoefficient.toFixed(2)}`, `Rs = ${u(m.seriesResistance, ohm)}`]
            : [`Beta = ${+m.beta.toPrecision(3)} A/V²`, `Rd = ${u(m.resD, ohm)}`, `Rg = ${u(m.resG, ohm)}`,
               `Cgs = ${u(m.capGS, "F")}`, `Cgd = ${u(m.capGD, "F")}`, `Cds = ${u(m.capDS, "F")}`];
        return parts.join(", ");
    }

    private static typeName(m: Model): string {
        return m instanceof DiodeModel ? Locale.LS("Diode") : m instanceof TransistorModel ? Locale.LS("Transistor")
            : m.isJfet() ? "JFET" : "MOSFET";
    }

    private setStatus(text: string, error: boolean): void {
        this.statusEl.textContent = text;
        this.statusEl.classList.toggle("libraryError", error);
    }

    // ---- creating it

    private static registryOf(m: Model): ModelRegistry<any> {
        return m instanceof DiodeModel ? DiodeModel.registry : m instanceof TransistorModel ? TransistorModel.registry : MosfetModel.registry;
    }

    private create(): void {
        this.calculate();
        if (this.models.length === 0)
            return;
        if (this.kind !== "spice") {
            const name = this.nameInput.value.trim();
            if (name === "") {
                this.setStatus(Locale.LS("Please enter a name for the model."), true);
                this.nameInput.focus();
                return;
            }
            this.models[0]!.name = name;
        }
        // never replace a model: the circuit or another model may use it
        const taken = this.models.filter(m => NewModelDialog.registryOf(m).has(m.name));
        const created = this.models.filter(m => !taken.includes(m));
        let kept = true;
        for (const m of created) {
            const registry = NewModelDialog.registryOf(m);
            try {
                registry.setScope(m, this.keep.checked ? "persistent" : "local");
                kept &&= !this.keep.checked || registry.isSaved(m.name);
            } catch (e) {
                // the browser's storage is full or off.  It's still there for now
                CirSim.console("can't save model " + m.name + ": " + e);
                kept = false;
            }
        }
        this.models = [];
        this.createButton.disabled = true;
        const names = (models: Model[]) => models.map(m => m.name).join(", ");
        const text: string[] = [];
        if (created.length > 0)
            text.push(Locale.LSF("Created %1. You can choose it in the properties of a part.", names(created)));
        if (!kept)
            text.push(Locale.LS("It couldn't be saved in this browser, so it's only there until you close the page."));
        if (taken.length > 0)
            text.push(Locale.LS("There are already models with these names: ") + names(taken));
        this.setStatus(text.join(" "), taken.length > 0 || !kept);
        // the user can go on with a different name
        if (created.length === 0)
            this.calculate();
        else
            CirSim.theApp.updateModels();
    }
}

(window as any).NewModelDialog = NewModelDialog;
