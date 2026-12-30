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
// Component libraries: model library files (see dumpModelLibrary) or SPICE files with .model
// lines (see SpiceModelImport), added by URL, or as a data: URL holding the file itself.
// They're saved in the browser, so their models are there in every session, also offline, until
// the library is removed.
//
// A library's models are global models (see ModelRegistry) that aren't saved one by one.  They
// never replace a model that's already there (built in, saved by the user, or from another
// library).  A circuit using one is saved with a copy, as with any other model, so it works
// without the library.
//
// The URL can also be that of a manifest: a small JSON file with the library's name, version and
// address.  Then only that is loaded to see if there's a new version.

import { CirSim } from "./CirSim";
import { CircuitXMLDeserializer } from "./CircuitXMLDeserializer";
import { HookRegistry } from "./HookRegistry";
import { IndexedDBLibraryStore, type LibraryStore, type StoredLibrary } from "./LibraryStore";
import { Locale } from "./Locale";
import type { RegistryModel } from "./ModelRegistry";
import { isSpice, spiceToLibrary } from "./SpiceModelImport";
import { differentModelNamed, getModelsInUse, modelUsers, readLibraryModels, type TypedModel } from "./ModelTypes";

// a library that's been loaded into this session
export interface ComponentLibrary extends StoredLibrary {
    // its models that are in use here
    models: TypedModel[];
    // names of its models left out because there's a different one with that name
    skipped: string[];
    // names of models that were left out because the same ones are already there
    same: string[];
    // for a SPICE file: parameters that aren't simulated, and models that couldn't be read
    ignored: string[];
    leftOut: string[];
}

export interface LibraryManifest {
    name: string;
    version: string;
    url: string;
}

interface ParsedLibrary {
    text: string;
    root: Element;
    name: string;
    version: string;
    ignored: string[];
    leftOut: string[];
}

export interface AddResult {
    library: ComponentLibrary;
    status: "added" | "updated" | "unchanged";
    // false if it couldn't be saved, so it's only there for this session
    saved: boolean;
}

// decode a data: URL as UTF-8 text.  Done here rather than with fetch(), which a page's
// security policy may not allow for data: URLs.
export function decodeDataUrl(url: string): string {
    const m = /^data:([^,]*),([^]*)$/i.exec(url.trim());
    if (!m)
        throw new Error(Locale.LS("This data: URL isn't valid."));
    try {
        if (!/;\s*base64\s*$/i.test(m[1]))
            return decodeURIComponent(m[2]);
        // base64 may be wrapped, percent-encoded, or use the URL-safe alphabet
        const b64 = decodeURIComponent(m[2]).replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
        const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (e) {
        throw new Error(Locale.LS("This data: URL isn't valid."));
    }
}

// check the text of a library file, and get its root element and what it says about itself
export function parseLibrary(text: string): ParsedLibrary {
    const notLibrary = () => new Error(Locale.LS("This isn't a component library."));
    // the app recognizes a library by how it starts, so drop what may come before that
    text = text.replace(/^\uFEFF/, "");
    if (isSpice(text))
        return { text, name: "", version: "", ...spiceToLibrary(text) };
    text = text.trimStart().replace(/^<\?xml[^>]*\?>\s*/, "");
    if (!/^<cir\b[^>]*\b(sub)?lib="1"/.test(text))
        throw notLibrary();
    let root: Element;
    try {
        const doc = new DOMParser().parseFromString(text, "text/xml");
        root = doc.documentElement;
        if (root.tagName !== "cir" || doc.getElementsByTagName("parsererror").length > 0)
            throw notLibrary();
    } catch (e) {
        throw notLibrary();
    }
    return { text, root, name: (root.getAttribute("name") ?? "").trim(), version: (root.getAttribute("version") ?? "").trim(),
             ignored: [], leftOut: [] };
}

// read a manifest, whose addresses are relative to its own.  null if this isn't one
export function parseManifest(text: string, base: string): LibraryManifest | null {
    text = text.replace(/^\uFEFF/, "").trim();
    if (!text.startsWith("{"))
        return null;
    try {
        const m = JSON.parse(text);
        const url = new URL(m.library, base);
        // the version can be a number.  Without one, there'd be no telling when to update
        const version = String(m.version ?? "").trim();
        if (m.type === "circuitjs-library" && typeof m.library === "string" && version !== "" && /^https?:$/.test(url.protocol)) {
            url.hash = "";
            return { name: String(m.name ?? "").trim(), version, url: url.href };
        }
    } catch (e) {}
    throw new Error(Locale.LS("This library manifest isn't valid."));
}

// decode a file: UTF-8, or UTF-16, which SPICE libraries may be in
function decodeText(data: ArrayBuffer): string {
    const b = new Uint8Array(data);
    const encoding = b[0] === 0xFE && b[1] === 0xFF ? "utf-16be"
        : (b[0] === 0xFF && b[1] === 0xFE) || (b.length > 1 && b[0] !== 0 && b[1] === 0) ? "utf-16le" : "utf-8";
    return new TextDecoder(encoding).decode(b);
}

export class ComponentLibraries {
    static readonly MAX_SIZE = 10e6;    // bytes
    static readonly FETCH_TIMEOUT = 30000;
    static readonly STORE_TIMEOUT = 3000;

    static store: LibraryStore = new IndexedDBLibraryStore();
    static libraries: ComponentLibrary[] = [];

    // load the saved libraries, at startup
    static async loadSaved(): Promise<void> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            // don't keep the app from starting if the browser's storage doesn't answer
            const timeout = new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error("timeout")), ComponentLibraries.STORE_TIMEOUT);
            });
            for (const stored of await Promise.race([ComponentLibraries.store.all(), timeout])) {
                try {
                    const lib: ComponentLibrary = { ...stored, models: [], skipped: [], same: [], ignored: [], leftOut: [] };
                    ComponentLibraries.install(lib);
                    ComponentLibraries.libraries.push(lib);
                } catch (e) {
                    CirSim.console("can't load library " + stored.name + ": " + e);
                }
            }
        } catch (e) {
            CirSim.console("can't read saved libraries: " + e);
        } finally {
            clearTimeout(timer);
        }
    }

    // add a library, given its URL or a data: URL.  One that's already there is updated: the
    // same URL, or for data: URLs, the same name.
    static async add(input: string): Promise<AddResult> {
        input = input.trim();
        if (/^data:/i.test(input)) {
            const text = decodeDataUrl(input);
            const { name } = parseLibrary(text);
            return ComponentLibraries.put("data:" + (name || ComponentLibraries.hash(text)), { url: null, text });
        }
        const url = ComponentLibraries.resolveUrl(input);
        return ComponentLibraries.load(url);
    }

    // add a library from a file on the user's computer.  Like with data: URLs, one with the same
    // name is replaced
    static async addFile(fileName: string, data: ArrayBuffer): Promise<AddResult> {
        if (data.byteLength > ComponentLibraries.MAX_SIZE)
            throw new Error(Locale.LS("The library is too large."));
        const text = decodeText(data);
        if (text.replace(/^\uFEFF/, "").trimStart().startsWith("{"))
            throw new Error(Locale.LS("This may be a manifest, which only works by URL. Choose the library file itself."));
        const name = parseLibrary(text).name || ComponentLibraries.fileStem(fileName);
        return ComponentLibraries.put("data:" + name, { url: null, text, fileName });
    }

    // load a library from its URL again, or if that's a manifest's, only if there's a new version
    static async update(lib: ComponentLibrary): Promise<AddResult> {
        if (lib.url === null)
            throw new Error(Locale.LS("This library didn't come from a URL, so it has no updates. Add the new version instead."));
        return ComponentLibraries.load(lib.url);
    }

    // load a library, given its URL or its manifest's
    private static async load(url: string): Promise<AddResult> {
        const text = await ComponentLibraries.fetchText(url);
        const manifest = parseManifest(text, url);
        if (!manifest)
            return ComponentLibraries.put(url, { url, text });
        const old = ComponentLibraries.libraries.find(l => l.id === url);
        if (old && old.libraryUrl === manifest.url && old.version === manifest.version)
            return { library: old, status: "unchanged", saved: true };
        return ComponentLibraries.put(url, { url, text: await ComponentLibraries.fetchText(manifest.url), manifest });
    }

    // remove a library and its models.  Models the circuit uses stay, as local models.
    static async remove(lib: ComponentLibrary): Promise<void> {
        await ComponentLibraries.store.delete(lib.id);
        ComponentLibraries.libraries = ComponentLibraries.libraries.filter(l => l !== lib);
        ComponentLibraries.uninstall(lib, []);
        ComponentLibraries.installSkipped();
    }

    // models outside a library that use its models, and would break without them
    static usersOf(lib: ComponentLibrary): string[] {
        const own = new Set<RegistryModel>(lib.models.map(tm => tm.model));
        const users = new Set<string>();
        for (const tm of ComponentLibraries.owned(lib))
            for (const u of modelUsers(tm.model))
                if (!own.has(u.model))
                    users.add(u.model.name);
        return [...users];
    }

    // the library a model is from, if it's still the library's (and not saved by the user)
    static libraryOf(m: RegistryModel): ComponentLibrary | undefined {
        return ComponentLibraries.libraries.find(lib => ComponentLibraries.owned(lib).some(tm => tm.model === m));
    }

    private static resolveUrl(input: string): string {
        let url: URL | null = null;
        try {
            url = new URL(input, window.location.href);
        } catch (e) {}
        if (input === "" || url === null || (url.protocol !== "https:" && url.protocol !== "http:"))
            throw new Error(Locale.LS("Please enter an https:// or data: URL."));
        url.hash = "";
        return url.href;
    }

    private static async fetchText(url: string): Promise<string> {
        const tooBig = () => new Error(Locale.LS("The library is too large."));
        let response: Response;
        let text: string;
        try {
            // the user's logins on that site are none of the library's business
            response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", cache: "no-cache",
                                          signal: AbortSignal.timeout(ComponentLibraries.FETCH_TIMEOUT) });
            if (response.ok && Number(response.headers.get("content-length") ?? 0) > ComponentLibraries.MAX_SIZE)
                throw tooBig();
            text = response.ok ? decodeText(await response.arrayBuffer()) : "";
        } catch (e) {
            if (e instanceof Error && e.message === tooBig().message)
                throw e;
            CirSim.console("can't load library " + url + ": " + e);
            throw new Error(Locale.LS("Can't load the library. The address may be wrong, or its server doesn't allow other sites to load it (CORS)."));
        }
        if (!response.ok)
            throw new Error(Locale.LSF("Can't load the library: the server answered %1.", String(response.status)));
        return text;
    }

    // add a library with this text, or replace the one with this id
    private static async put(id: string, { url, text: rawText, manifest, fileName }:
            { url: string | null, text: string, manifest?: LibraryManifest, fileName?: string }): Promise<AddResult> {
        if (rawText.length > ComponentLibraries.MAX_SIZE)
            throw new Error(Locale.LS("The library is too large."));
        const parsed = parseLibrary(rawText);
        const { text, root } = parsed;
        const name = manifest?.name || parsed.name || (fileName ? ComponentLibraries.fileStem(fileName) : ComponentLibraries.nameFor(manifest?.url ?? url));
        const version = manifest?.version ?? parsed.version;
        const old = ComponentLibraries.libraries.find(l => l.id === id);
        if (old && old.text === text && old.name === name && old.version === version && old.libraryUrl === manifest?.url)
            return { library: old, status: "unchanged", saved: true };
        const lib: ComponentLibrary = { id, url, name, version, text, loadedAt: Date.now(), models: [], skipped: [], same: [],
                                        ignored: parsed.ignored, leftOut: parsed.leftOut };
        if (manifest)
            lib.libraryUrl = manifest.url;
        if (fileName)
            lib.fileName = fileName;
        // parts in the circuit may change to models made of other elements
        await CirSim.loadClassesFor(text);
        const models = readLibraryModels(new CircuitXMLDeserializer(CirSim.theApp), root);
        if (models.length === 0)
            throw new Error(Locale.LS("The library has no models."));

        // nothing can fail from here on, so the old version isn't lost if the new one is bad
        if (old) {
            ComponentLibraries.uninstall(old, models);
            ComponentLibraries.libraries[ComponentLibraries.libraries.indexOf(old)] = lib;
        } else
            ComponentLibraries.libraries.push(lib);
        ComponentLibraries.installModels(lib, models);
        if (old)
            ComponentLibraries.installSkipped();
        ComponentLibraries.refreshCircuit(lib.models);

        let saved = true;
        try {
            const { models: _m, skipped: _s, same: _e, ignored: _i, leftOut: _l, ...stored } = lib;
            await ComponentLibraries.store.put(stored);
        } catch (e) {
            CirSim.console("can't save library: " + e);
            saved = false;
        }
        return { library: lib, status: old ? "updated" : "added", saved };
    }

    private static install(lib: ComponentLibrary): void {
        const { root, ignored, leftOut } = parseLibrary(lib.text);
        Object.assign(lib, { ignored, leftOut });
        ComponentLibraries.installModels(lib, readLibraryModels(new CircuitXMLDeserializer(CirSim.theApp), root));
    }

    // make a library's models available, except where there's one with that name
    private static installModels(lib: ComponentLibrary, models: TypedModel[]): void {
        lib.skipped = [];
        lib.same = [];
        for (const tm of models) {
            const reg = tm.type.registry;
            // (a local model, which belongs to the circuit, just hides the library's)
            if (!reg.hasGlobal(tm.model.name)) {
                reg.setGlobal(tm.model);
                lib.models.push(tm);
            } else if (differentModelNamed(tm, true))
                lib.skipped.push(tm.model.name);
            else if (reg.globalMap.get(tm.model.name) !== tm.model && !lib.models.some(m => m.type === tm.type && m.model.name === tm.model.name))
                lib.same.push(tm.model.name);
        }
    }

    // after models were removed, other libraries' models of those names can take their place
    private static installSkipped(): void {
        for (const lib of ComponentLibraries.libraries)
            if (lib.skipped.length > 0 || lib.same.length > 0)
                ComponentLibraries.install(lib);
    }

    // the library's models that are still there as it added them.  The user may have deleted
    // or replaced some, or saved some for themself with the model manager.
    private static owned(lib: ComponentLibrary): TypedModel[] {
        return lib.models.filter(tm => tm.type.registry.isGlobal(tm.model) && !tm.type.registry.isSaved(tm.model.name));
    }

    // take out a library's models.  Those the circuit uses are kept as local ones, unless one
    // of replacements (the library's new version) takes their place.
    private static uninstall(lib: ComponentLibrary, replacements: TypedModel[]): void {
        const inUse = getModelsInUse();
        for (const tm of ComponentLibraries.owned(lib)) {
            const reg = tm.type.registry;
            const replaced = replacements.some(r => r.type.tag === tm.type.tag && r.model.name === tm.model.name);
            if (inUse.has(tm.model) && !replaced && !reg.isShadowed(tm.model))
                reg.makeLocal(tm.model);
            else
                reg.removeGlobal(tm.model.name);
        }
        lib.models = [];
    }

    // make elements in the circuit use the new versions of models
    private static refreshCircuit(models: TypedModel[]): void {
        const app = CirSim.theApp;
        app.updateModels();
        for (const tm of models)
            if (tm.type.tag === "ccm")
                app.refreshModels(tm.model.name);
    }

    // a name for a library that doesn't say what it's called: its file name
    private static nameFor(url: string | null): string {
        let file = "";
        try {
            file = decodeURIComponent(new URL(url!).pathname.split("/").pop()!);
        } catch (e) {}
        return ComponentLibraries.fileStem(file);
    }

    private static fileStem(file: string): string {
        return file.replace(/\.\w+$/, "") || Locale.LS("Unnamed library");
    }

    // tells apart data: libraries without a name (FNV-1a)
    private static hash(s: string): string {
        let h = 0x811c9dc5;
        for (let i = 0; i < s.length; i++)
            h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
        return (h >>> 0).toString(16);
    }
}

HookRegistry.loadLibraries = () => ComponentLibraries.loadSaved();
