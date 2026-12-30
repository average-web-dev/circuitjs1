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
import { moduleBaseURL } from "./ModuleBase";
import { Dialog } from "./Dialog";
import { CirSim } from "./CirSim";
import { ComponentLibraries, type AddResult, type ComponentLibrary } from "./ComponentLibraries";
import { Locale } from "./Locale";

// the manifest of the library that comes with the app
const starterLibrary = () => new URL(moduleBaseURL + "libraries/starter.json", window.location.href).href;

// lists the component libraries (see ComponentLibraries), and lets the user add, update and
// remove them.  Names and messages from libraries are always shown as text, never as HTML.
export class ComponentLibrariesDialog extends Dialog {
    private urlInput: HTMLInputElement;
    private listEl: HTMLElement;
    private statusEl: HTMLElement;
    private fileInput: HTMLInputElement;
    private starterButton: HTMLButtonElement;
    private buttons: HTMLButtonElement[] = [];
    private busy = false;

    constructor() {
        super();
        this.closeOnEnter = false;
        this.dialogEl.classList.add("librariesDialog");

        const title = document.createElement("div");
        title.textContent = Locale.LS("Component Libraries");
        title.style.fontWeight = "bold";
        this.dialogEl.appendChild(title);

        this.listEl = document.createElement("div");
        this.listEl.className = "libraryList";
        this.dialogEl.appendChild(this.listEl);

        const label = document.createElement("label");
        label.textContent = Locale.LS("Add a library by URL (https:// or data:)");
        label.htmlFor = "libraryUrl";
        this.dialogEl.appendChild(label);

        const row = document.createElement("div");
        row.className = "libraryAddRow";
        this.dialogEl.appendChild(row);
        this.urlInput = document.createElement("input");
        this.urlInput.id = "libraryUrl";
        this.urlInput.type = "text";
        this.urlInput.spellcheck = false;
        this.urlInput.autocomplete = "off";
        this.urlInput.placeholder = "https://";
        this.urlInput.addEventListener("keydown", e => {
            if (e.key === "Enter")
                this.add();
        });
        row.appendChild(this.urlInput);
        row.appendChild(this.button("Add", () => this.add()));

        const more = document.createElement("div");
        more.className = "libraryAddRow";
        this.dialogEl.appendChild(more);
        this.fileInput = document.createElement("input");
        this.fileInput.type = "file";
        this.fileInput.accept = ".xml,.txt,.lib,.mod,.model,.cir,.sp";
        this.fileInput.hidden = true;
        this.fileInput.onchange = () => this.addFile();
        more.appendChild(this.fileInput);
        more.appendChild(this.button("Add From File...", () => this.fileInput.click()));
        this.starterButton = this.button("Add Starter Library", () => this.run(() => ComponentLibraries.add(starterLibrary())));
        more.appendChild(this.starterButton);

        this.statusEl = document.createElement("div");
        this.statusEl.className = "libraryStatus";
        this.statusEl.setAttribute("role", "status");
        this.dialogEl.appendChild(this.statusEl);

        const bottom = document.createElement("div");
        bottom.className = "libraryBottomRow";
        bottom.appendChild(this.button("Done", () => this.closeDialog()));
        this.dialogEl.appendChild(bottom);

        this.populateList();
    }

    show(): void {
        super.show();
        this.urlInput.focus();
    }

    private button(label: string, handler: () => void): HTMLButtonElement {
        const b = document.createElement("button");
        b.textContent = Locale.LS(label);
        b.onclick = handler;
        this.buttons.push(b);
        return b;
    }

    private populateList(): void {
        this.buttons = this.buttons.filter(b => !this.listEl.contains(b));
        this.listEl.textContent = "";
        if (ComponentLibraries.libraries.length === 0)
            this.listEl.textContent = Locale.LS("No libraries yet.");
        for (const lib of ComponentLibraries.libraries)
            this.listEl.appendChild(this.libraryRow(lib));
        // (it comes with the app, from its server)
        const url = starterLibrary();
        this.starterButton.hidden = !/^https?:/.test(url) || ComponentLibraries.libraries.some(lib => lib.url === url);
    }

    private libraryRow(lib: ComponentLibrary): HTMLElement {
        const row = document.createElement("div");
        row.className = "libraryRow";
        const info = document.createElement("div");
        info.className = "libraryInfo";
        const name = document.createElement("div");
        name.className = "libraryName";
        name.textContent = lib.name + (lib.version ? " " + lib.version : "");
        info.appendChild(name);
        const detail = document.createElement("div");
        detail.className = "libraryDetail";
        detail.textContent = Locale.LSF("Models: %1", String(lib.models.length)) + " · " +
            (lib.url ?? (lib.fileName ? Locale.LSF("from the file %1", lib.fileName) : Locale.LS("from a data: URL")));
        detail.title = lib.models.map(tm => tm.model.name).join(", ");
        info.appendChild(detail);
        const notes: [string, string[]][] = [
            ["Left out, because there are other models with these names: ", lib.skipped],
            ["Left out, because they can't be imported: ", lib.leftOut],
            ["SPICE parameters that aren't simulated: ", lib.ignored],
        ];
        for (const [text, names] of notes) {
            if (names.length === 0)
                continue;
            const note = document.createElement("div");
            note.className = "libraryDetail libraryNote";
            note.textContent = Locale.LS(text) + names.join(", ");
            note.title = names.join(", ");
            info.appendChild(note);
        }
        row.appendChild(info);
        if (lib.url !== null)
            row.appendChild(this.button("Update", () => this.run(() => ComponentLibraries.update(lib))));
        row.appendChild(this.button("Remove", () => this.remove(lib)));
        return row;
    }

    private add(): void {
        this.run(async () => {
            const result = await ComponentLibraries.add(this.urlInput.value);
            this.urlInput.value = "";
            return result;
        });
    }

    private addFile(): void {
        const file = this.fileInput.files?.[0];
        // (so choosing the same file again, after it was changed, counts as a change)
        this.fileInput.value = "";
        if (file)
            this.run(async () => ComponentLibraries.addFile(file.name, await file.arrayBuffer()));
    }

    private remove(lib: ComponentLibrary): void {
        const users = ComponentLibraries.usersOf(lib);
        let question = Locale.LSF("Are you sure you want to remove the library %1?", lib.name);
        if (users.length > 0)
            question += "\n" + Locale.LS("These models use its models, and won't work without them: ") + users.join(", ");
        if (!window.confirm(question))
            return;
        this.run(async () => {
            await ComponentLibraries.remove(lib);
            return null;
        });
    }

    // do something with the libraries, and show how it went.  One at a time.
    private async run(action: () => Promise<AddResult | null>): Promise<void> {
        if (this.busy)
            return;
        this.busy = true;
        this.setStatus(Locale.LS("Loading..."), false);
        for (const b of this.buttons)
            b.disabled = b.textContent !== Locale.LS("Done");
        try {
            const result = await action();
            this.setStatus(result ? ComponentLibrariesDialog.resultText(result) : "", result != null && !result.saved);
        } catch (e) {
            this.setStatus(e instanceof Error ? e.message : String(e), true);
        }
        this.busy = false;
        for (const b of this.buttons)
            b.disabled = false;
        this.populateList();
        CirSim.theApp.needAnalyze();
    }

    private static resultText(r: AddResult): string {
        const name = r.library.name + (r.library.version ? " " + r.library.version : "");
        const text = r.status === "added" ? Locale.LSF("Added %1.", name)
            : r.status === "updated" ? Locale.LSF("Updated %1.", name)
            : Locale.LSF("%1 is up to date.", name);
        return r.saved ? text
            : text + " " + Locale.LS("It couldn't be saved in this browser, so it's only there until you close the page.");
    }

    private setStatus(text: string, error: boolean): void {
        this.statusEl.textContent = text;
        this.statusEl.classList.toggle("libraryError", error);
    }
}

(window as any).ComponentLibrariesDialog = ComponentLibrariesDialog;
