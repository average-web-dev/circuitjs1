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
import { CommandPaletteRegistry, PaletteCommand } from "./CommandPaletteRegistry";
import { Locale } from "./Locale";
import { MyCommand } from "./MyCommand";
import { PartIcons } from "./PartIcons";
import { SubcircuitModel } from "./SubcircuitModel";
import { UIManager } from "./UIManager";

interface Part {
    cls: string;    // class name, as for constructElement()
    name: string;   // "Resistor", in the user's language
    label: string;  // "Add Resistor", as in the Draw menu
}

interface Group {
    title: string;  // in English
    parts: Part[];
}

const SUBCIRCUIT_PREFIX = "SubcircuitElm:";
const MAX_RESULTS = 60;
// searches scoring lower only found the letters scattered over the text (see scoreMatch())
const MIN_GOOD_SCORE = 600;

// The panel at the left with all the parts of the Draw menu, in groups that fold.  A part is
// placed like one of the toolbar's: drag it into the circuit, or click it and draw it there.
export class PartsPanel {
    static readonly WIDTH = 232;
    private static readonly OPEN_GROUPS_KEY = "partsPanelGroups";
    private static readonly DEFAULT_OPEN = ["Basic", "Passive Components"];

    readonly element: HTMLElement;
    private search: HTMLInputElement;
    private groupList: HTMLElement;
    private results: HTMLElement;
    private openGroups: Set<string>;
    private subcircuitsShown = -1;      // SubcircuitModel.sequenceNumber when they were listed
    private subcircuitGroup: HTMLElement | null = null;
    private groupCount = 0;
    private activeClass = "";
    private iconTimer: number | undefined;

    constructor(private app: CirSim) {
        this.openGroups = PartsPanel.loadOpenGroups();

        this.element = document.createElement("aside");
        this.element.className = "partsPanel";
        this.element.setAttribute("aria-label", Locale.LS("Parts"));

        this.search = document.createElement("input");
        this.search.type = "search";
        this.search.className = "partsSearch";
        this.search.placeholder = Locale.LS("Search components...");
        this.search.setAttribute("aria-label", Locale.LS("Search components..."));
        this.search.autocomplete = "off";
        this.search.spellcheck = false;
        this.search.addEventListener("input", () => this.updateResults());
        this.search.addEventListener("keydown", e => this.onSearchKeyDown(e));
        this.element.appendChild(this.search);

        this.groupList = document.createElement("div");
        this.groupList.className = "partsList";
        this.element.appendChild(this.groupList);
        this.results = document.createElement("div");
        this.results.className = "partsList";
        this.results.hidden = true;
        this.element.appendChild(this.results);

        // Enter and space press the focused button, and aren't shortcuts then
        for (const type of ["keydown", "keypress"] as const)
            this.element.addEventListener(type, e => {
                if ((e.key === "Enter" || e.key === " ") && e.target instanceof HTMLButtonElement)
                    e.stopPropagation();
            });
        this.makeGroups();
        this.update();
    }

    // ---- the parts ----

    // "Add Resistor" -> "Resistor".  Which words to take out depends on the language, and is
    // in the locale files ("words:add").
    static partName(label: string): string {
        // (a label that isn't translated has the English one)
        for (const words of [...(Locale.lookup("words:add") ?? "").split("|").filter(w => w.length > 0), "Add "]) {
            const i = label.indexOf(words);
            if (i < 0)
                continue;
            const name = (label.substring(0, i).trimEnd() + " " + label.substring(i + words.length).trimStart()).trim();
            if (name.length > 0)
                return name.charAt(0).toUpperCase() + name.substring(1);
        }
        return label;
    }

    private part(cls: string): Part {
        const label = this.app.getLabelTextForClass(cls) ?? cls;
        // some labels need another form of the name on its own (German "Logischen Eingang")
        return { cls, label, name: Locale.lookup("name:" + cls) ?? PartsPanel.partName(label) };
    }

    private subcircuits(): Part[] {
        // (the default one is what "Subcircuit Instance" makes, see SubcircuitElm)
        return SubcircuitModel.getModelList().filter(m => m.name !== "default").map(m =>
            ({ cls: SUBCIRCUIT_PREFIX + m.name, name: m.name, label: Locale.LS("Add ") + m.name }));
    }

    // ---- the list ----

    private makeGroups(): void {
        for (const [title, classes] of this.app.menus.elementGroups)
            this.groupList.appendChild(this.makeGroup({ title, parts: classes.map(cls => this.part(cls)) }));
    }

    // List the subcircuits again, if there may be other ones than before.  (The other groups are
    // left alone, so this doesn't take the keyboard focus from them.)
    update(): void {
        if (this.subcircuitsShown === SubcircuitModel.sequenceNumber)
            return;
        this.subcircuitsShown = SubcircuitModel.sequenceNumber;
        // (a model may have changed without changing its name)
        PartIcons.clear(SUBCIRCUIT_PREFIX);
        this.subcircuitGroup?.remove();
        this.subcircuitGroup = null;
        const parts = this.subcircuits();
        if (parts.length > 0) {
            this.subcircuitGroup = this.makeGroup({ title: "Subcircuits", parts });
            this.groupList.appendChild(this.subcircuitGroup);
        }
        this.updateResults();
    }

    // the symbols changed
    redrawIcons(): void {
        PartIcons.clear();
        for (const row of this.element.querySelectorAll<HTMLElement>(".partsRow"))
            delete row.dataset.icon;
        this.loadIcons();
    }

    private makeGroup(group: Group): HTMLElement {
        const section = document.createElement("section");
        const list = document.createElement("div");
        list.id = "partsGroup" + this.groupCount++;
        list.className = "partsGroup";
        list.append(...group.parts.map(p => this.makeRow(p)));

        const header = document.createElement("button");
        header.type = "button";
        header.className = "partsHeader";
        header.setAttribute("aria-controls", list.id);
        const title = document.createElement("span");
        title.className = "partsTitle";
        title.textContent = Locale.LS(group.title);
        const count = document.createElement("span");
        count.className = "partsCount";
        count.textContent = String(group.parts.length);
        header.append(title, count);
        header.addEventListener("mousedown", e => e.preventDefault());

        const show = (open: boolean) => {
            header.setAttribute("aria-expanded", String(open));
            list.hidden = !open;
        };
        header.addEventListener("click", () => {
            const open = !this.openGroups.has(group.title);
            if (open)
                this.openGroups.add(group.title);
            else
                this.openGroups.delete(group.title);
            this.saveOpenGroups();
            show(open);
            this.loadIcons();
        });
        show(this.openGroups.has(group.title));
        section.append(header, list);
        return section;
    }

    private makeRow(part: Part): HTMLElement {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "partsRow";
        row.dataset.part = part.cls;
        row.title = Locale.LSF("%1: Drag And Drop To Create", part.label);
        const icon = document.createElement("span");
        icon.className = "partsIcon";
        const name = document.createElement("span");
        name.className = "partsName";
        name.textContent = part.name;
        row.append(icon, name);
        this.markRow(row);

        row.addEventListener("mousedown", e => {
            // leave the keyboard focus where it was, so shortcuts keep working
            e.preventDefault();
            (document.activeElement as HTMLElement | null)?.blur?.();
            if (e.button === 0)
                UIManager.theUI.mouse.beginToolbarDrag(part.cls, e.clientX, e.clientY);
        });
        row.addEventListener("click", () => this.choose(part.cls));
        return row;
    }

    // switch to the mode for placing a part, or back if it's the current one
    private choose(cls: string): void {
        new MyCommand("main", cls === this.activeClass ? "Select" : cls).execute();
    }

    highlight(mode: string): void {
        this.activeClass = mode;
        for (const row of this.element.querySelectorAll<HTMLElement>(".partsRow"))
            this.markRow(row);
    }

    private markRow(row: HTMLElement): void {
        row.setAttribute("aria-pressed", String(row.dataset.part === this.activeClass));
    }

    // load the icons of the rows that are showing and don't have one yet.  (That loads the
    // elements' classes too, so it's not done for the groups that are closed.)
    private loadIcons(): void {
        if (this.element.style.display === "none")
            return;
        for (const row of this.element.querySelectorAll<HTMLElement>("div:not([hidden]) > .partsRow:not([data-icon])")) {
            if (row.closest("[hidden]") != null)
                continue;
            row.dataset.icon = "";
            void PartIcons.get(row.dataset.part!).then(url => {
                if (url != null)
                    row.querySelector<HTMLElement>(".partsIcon")!.style.setProperty("--icon", `url(${url})`);
            });
        }
    }

    // ---- showing it ----

    setVisible(visible: boolean): void {
        this.element.style.display = visible ? "" : "none";
        if (visible)
            this.loadIcons();
    }

    // how much room it takes from the canvas (none in the phone layout, where it's hidden)
    getWidth(): number { return this.element.offsetWidth; }

    private static loadOpenGroups(): Set<string> {
        try {
            const stored = JSON.parse(localStorage.getItem(PartsPanel.OPEN_GROUPS_KEY) ?? "null");
            if (Array.isArray(stored))
                return new Set(stored.filter(s => typeof s === "string"));
        } catch (e) {}
        return new Set(PartsPanel.DEFAULT_OPEN);
    }

    private saveOpenGroups(): void {
        try {
            localStorage.setItem(PartsPanel.OPEN_GROUPS_KEY, JSON.stringify([...this.openGroups]));
        } catch (e) {}
    }

    // ---- search ----

    private find(query: string): Part[] {
        const q = query.toLowerCase();
        const scored = CommandPaletteRegistry.componentCommands
            .map(cmd => ({ part: this.part(cmd.item!), score: CommandPaletteRegistry.scoreMatch(q, cmd) }));
        for (const part of this.subcircuits()) {
            const cmd = new PaletteCommand({ id: part.cls, label: part.name, category: "Mode", keywords: part.name });
            scored.push({ part, score: CommandPaletteRegistry.scoreMatch(q, cmd) });
        }
        const good = scored.filter(s => s.score >= MIN_GOOD_SCORE);
        return (good.length > 0 ? good : scored.filter(s => s.score > 0))
            .sort((a, b) => b.score - a.score).slice(0, MAX_RESULTS).map(s => s.part);
    }

    private updateResults(): void {
        const query = this.search.value.trim();
        this.groupList.hidden = query.length > 0;
        this.results.hidden = query.length === 0;
        window.clearTimeout(this.iconTimer);
        if (query.length === 0) {
            this.results.replaceChildren();
            this.loadIcons();
            return;
        }
        const parts = this.find(query);
        if (parts.length > 0)
            this.results.replaceChildren(...parts.map(p => this.makeRow(p)));
        else {
            const empty = document.createElement("div");
            empty.className = "partsEmpty";
            empty.textContent = Locale.LS("No matching components");
            this.results.replaceChildren(empty);
        }
        this.results.scrollTop = 0;
        // not for every letter typed, as it loads the classes
        this.iconTimer = window.setTimeout(() => this.loadIcons(), 150);
    }

    private onSearchKeyDown(e: KeyboardEvent): void {
        if (e.key === "Escape") {
            if (this.search.value === "")
                this.search.blur();
            this.search.value = "";
            this.updateResults();
        } else if (e.key === "Enter") {
            const first = this.results.querySelector<HTMLElement>(".partsRow");
            if (first == null)
                return;
            this.search.blur();
            if (first.dataset.part !== this.activeClass)
                this.choose(first.dataset.part!);
        } else
            return;
        e.preventDefault();
        e.stopPropagation();
    }
}
