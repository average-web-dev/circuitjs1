/// <reference types="node" />
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CirSim } from "./CirSim";
import { ComponentLibraries, decodeDataUrl, parseLibrary } from "./ComponentLibraries";
import { DiodeModel } from "./DiodeModel";
import { SubcircuitModel } from "./SubcircuitModel";
import type { StoredLibrary } from "./LibraryStore";
import { ModelRegistry } from "./ModelRegistry";
import { MosfetModel } from "./MosfetModel";
import { ScriptModel } from "./ScriptModel";
import { TransistorModel } from "./TransistorModel";
import { loadCircuit, makeApp } from "./scripts/simHarness";

const lib = (models: string, attrs = `name="Parts" version="1"`) => `<cir lib="1" ${attrs}>${models}</cir>`;
const diode = (name: string, bv = 0) => `<dm nm="${name}" f="0" is="1e-9" rs="0.1" n="1.8" bv="${bv}" fi="0"/>`;
const base64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const dataUrl = (s: string) => "data:text/xml;base64," + base64(s);
const bv = (name: string) => DiodeModel.registry.get(name)?.breakdownVoltage;

let app: any;
let saved: Map<string, StoredLibrary>;
let failStore: boolean;

beforeAll(async () => {
    app = await makeApp();
    app.updateModels = (CirSim.prototype as any).updateModels;
    app.refreshModels = (CirSim.prototype as any).refreshModels;
    app.needAnalyze = () => {};
});

beforeEach(() => {
    vi.stubGlobal("window", { location: { href: "https://sim.example/circuitjs.html" } });
    DiodeModel.registry.reset();
    SubcircuitModel.registry.reset();
    app.elmList.length = 0;
    saved = new Map();
    failStore = false;
    ComponentLibraries.libraries = [];
    ComponentLibraries.store = {
        all: async () => [...saved.values()],
        put: async l => { if (failStore) throw new Error("full"); saved.set(l.id, l); },
        delete: async id => { saved.delete(id); },
    };
});

afterEach(() => { vi.unstubAllGlobals(); });

const serve = (text: string, status = 200) => {
    const f = vi.fn(async (_url: string, _opts?: any) => new Response(text, { status }));
    vi.stubGlobal("fetch", f);
    return f;
};

describe("decodeDataUrl", () => {
    it("decodes base64 as UTF-8", () => {
        expect(decodeDataUrl("data:text/xml;base64," + base64("Ω µ ü"))).toBe("Ω µ ü");
        expect(decodeDataUrl("  data:;base64," + base64("abc") + "\n")).toBe("abc");
        expect(decodeDataUrl("data:text/xml;charset=utf-8;base64," + base64("abc"))).toBe("abc");
    });
    it("accepts wrapped, percent-encoded and URL-safe base64", () => {
        const s = "<a>???>>>~~~</a>", b = base64(s);
        expect(b).toMatch(/[+/]/);
        expect(decodeDataUrl("data:;base64," + b.replace(/(.{5})/g, "$1\n"))).toBe(s);
        expect(decodeDataUrl("data:;base64," + encodeURIComponent(b))).toBe(s);
        expect(decodeDataUrl("data:;base64," + b.replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, ""))).toBe(s);
    });
    it("decodes plain text", () => {
        expect(decodeDataUrl("data:text/xml," + encodeURIComponent("<a b=\"ü,\"/>"))).toBe("<a b=\"ü,\"/>");
    });
    it("rejects what isn't valid", () => {
        for (const u of ["data:abc", "data:;base64,!!!", "data:;base64,/w==", "data:,%E0%A4%A", "https://x"])
            expect(() => decodeDataUrl(u), u).toThrow("isn't valid");
    });
});

describe("parseLibrary", () => {
    it("reads the name and version, and drops what comes before the library", () => {
        const p = parseLibrary("\uFEFF \n<?xml version=\"1.0\"?>\n" + lib(diode("A")));
        expect([p.name, p.version]).toEqual(["Parts", "1"]);
        expect(p.text.startsWith("<cir ")).toBe(true);
    });
    it("rejects anything else, like a circuit or a web page", () => {
        for (const t of ["", "$ 1 5e-6", "<cir f=\"1\"/>", "<html lib=\"1\"/>", "<!DOCTYPE html>"])
            expect(() => parseLibrary(t), t).toThrow("isn't a component library");
    });
});

describe("ComponentLibraries", () => {
    it("adds a library from a data: URL and saves it", async () => {
        const r = await ComponentLibraries.add(dataUrl(lib(diode("LD1", 40) + diode("LD2"))));
        expect(r.status).toBe("added");
        expect(r.library.models.map(tm => tm.model.name)).toEqual(["LD1", "LD2"]);
        expect(bv("LD1")).toBe(40);
        expect(saved.get("data:Parts")).toMatchObject({ url: null, name: "Parts", version: "1" });
        expect(saved.get("data:Parts")).not.toHaveProperty("models");
    });

    it("has a saved library's models again in the next session", async () => {
        await ComponentLibraries.add(dataUrl(lib(diode("LD1", 40))));
        ComponentLibraries.libraries = [];
        DiodeModel.registry.reset();
        expect(DiodeModel.registry.has("LD1")).toBe(false);
        await ComponentLibraries.loadSaved();
        expect(bv("LD1")).toBe(40);
        // and they outlive loading another circuit
        ModelRegistry.clearAllLocal();
        expect(bv("LD1")).toBe(40);
    });

    it("adds a library from a file, and replaces it with a new version", async () => {
        const bytes = (s: string) => new Uint8Array(Buffer.from(s, "utf8")).buffer;
        const r = await ComponentLibraries.addFile("my parts.xml", bytes(lib(diode("LD1", 40))));
        expect(r.status).toBe("added");
        expect(saved.get("data:Parts")).toMatchObject({ url: null, name: "Parts", fileName: "my parts.xml" });
        await expect(ComponentLibraries.update(r.library)).rejects.toThrow("didn't come from a URL");
        expect((await ComponentLibraries.addFile("renamed.xml", bytes(lib(diode("LD1", 60))))).status).toBe("updated");
        expect(ComponentLibraries.libraries.length).toBe(1);
        expect(bv("LD1")).toBe(60);
        // without a name of its own, it's named for its file
        expect((await ComponentLibraries.addFile("other.v2.lib", bytes(".model LD9 D(IS=1e-9)"))).library.name).toBe("other.v2");
        expect(ComponentLibraries.libraries.length).toBe(2);
        await expect(ComponentLibraries.addFile("a.json", bytes(`\uFEFF {"type":"circuitjs-library"}`))).rejects.toThrow("only works by URL");
        await expect(ComponentLibraries.addFile("a.txt", bytes("hello"))).rejects.toThrow("isn't a component library");
        await expect(ComponentLibraries.addFile("a.txt", new ArrayBuffer(10e6 + 1))).rejects.toThrow("too large");
        expect(ComponentLibraries.libraries.length).toBe(2);
    });

    it("starts even if a saved library is broken or the storage fails", async () => {
        await ComponentLibraries.add(dataUrl(lib(diode("LD1"))));
        saved = new Map([["bad", { ...saved.get("data:Parts")!, id: "bad", text: "junk" }], ...saved]);
        ComponentLibraries.libraries = [];
        DiodeModel.registry.reset();
        await ComponentLibraries.loadSaved();
        expect(ComponentLibraries.libraries.map(l => l.id)).toEqual(["data:Parts"]);
        ComponentLibraries.libraries = [];
        ComponentLibraries.store.all = async () => { throw new Error("no"); };
        await ComponentLibraries.loadSaved();
        expect(ComponentLibraries.libraries).toEqual([]);
    });

    it("replaces a data: library with a new version of the same name", async () => {
        await ComponentLibraries.add(dataUrl(lib(diode("LD1", 40) + diode("Old"))));
        const r = await ComponentLibraries.add(dataUrl(lib(diode("LD1", 60), `name="Parts" version="2"`)));
        expect(r.status).toBe("updated");
        expect(ComponentLibraries.libraries).toHaveLength(1);
        expect(bv("LD1")).toBe(60);
        expect(DiodeModel.registry.has("Old")).toBe(false);
        expect((await ComponentLibraries.add(dataUrl(lib(diode("LD1", 60), `name="Parts" version="2"`)))).status).toBe("unchanged");
    });

    it("never replaces built-in or other models, and says so", async () => {
        const mine = new DiodeModel();
        mine.name = "Mine";
        DiodeModel.registry.setGlobal(mine);
        const before = bv("1N4148");
        const r = await ComponentLibraries.add(dataUrl(lib(diode("1N4148", 9) + diode("Mine", 9) + diode("New"))));
        expect(r.library.skipped).toEqual(["1N4148", "Mine"]);
        expect(bv("1N4148")).toBe(before);
        expect(DiodeModel.registry.get("Mine")).toBe(mine);
        await ComponentLibraries.remove(r.library);
        expect(DiodeModel.registry.get("Mine")).toBe(mine);
        expect(DiodeModel.registry.has("1N4148")).toBe(true);
    });

    it("lets another library's model step in when one is removed", async () => {
        const a = (await ComponentLibraries.add(dataUrl(lib(diode("LD1", 1), `name="A"`)))).library;
        const b = (await ComponentLibraries.add(dataUrl(lib(diode("LD1", 2), `name="B"`)))).library;
        expect([bv("LD1"), b.skipped]).toEqual([1, ["LD1"]]);
        await ComponentLibraries.remove(a);
        expect([bv("LD1"), b.skipped]).toEqual([2, []]);
        expect([...saved.keys()]).toEqual(["data:B"]);
    });

    it("keeps models the circuit uses when the library is removed", async () => {
        const l = (await ComponentLibraries.add(dataUrl(lib(diode("Used", 40) + diode("Unused"))))).library;
        const model = DiodeModel.registry.get("Used")!;
        app.elmList.push({ model, updateModels() {} });
        await ComponentLibraries.remove(l);
        expect(DiodeModel.registry.isLocal(model)).toBe(true);
        expect(DiodeModel.registry.has("Unused")).toBe(false);
    });

    it("finds models outside the library that need it", async () => {
        const l = (await ComponentLibraries.add(dataUrl(lib(diode("LD1"))))).library;
        const doc = new DOMParser().parseFromString(`<elms><d nn="1 0" mo="LD1"/></elms>`, "text/xml");
        SubcircuitModel.registry.setGlobal(Object.assign(new SubcircuitModel(), { name: "Clamp", elmDoc: doc }));
        expect(ComponentLibraries.usersOf(l)).toEqual(["Clamp"]);
    });

    it("loads and updates from a URL, without sending credentials", async () => {
        const f = serve(lib(diode("LD1", 40), ""));
        const r = await ComponentLibraries.add("https://parts.example/my%20diodes.txt#x");
        expect(f.mock.calls[0]![0]).toBe("https://parts.example/my%20diodes.txt");
        expect(f.mock.calls[0]![1]).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
        expect(r.library.name).toBe("my diodes");
        expect((await ComponentLibraries.update(r.library)).status).toBe("unchanged");
        serve(lib(diode("LD1", 50), ""));
        expect((await ComponentLibraries.update(r.library)).status).toBe("updated");
        expect(bv("LD1")).toBe(50);
    });

    it("keeps the old version if an update fails", async () => {
        serve(lib(diode("LD1", 40)));
        const l = (await ComponentLibraries.add("https://parts.example/a.txt")).library;
        serve("gone", 404);
        await expect(ComponentLibraries.update(l)).rejects.toThrow("404");
        serve("<html></html>");
        await expect(ComponentLibraries.update(l)).rejects.toThrow("isn't a component library");
        serve(lib(""));
        await expect(ComponentLibraries.update(l)).rejects.toThrow("no models");
        vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
        await expect(ComponentLibraries.update(l)).rejects.toThrow("CORS");
        expect(bv("LD1")).toBe(40);
        expect(ComponentLibraries.libraries).toEqual([l]);
    });

    describe("with a manifest", () => {
        const URL1 = "https://parts.example/libs/fets.json";
        const manifest = (o: object = {}) => JSON.stringify({ type: "circuitjs-library", name: "FETs", version: "1.0", library: "files/fets.xml", ...o });
        // serve files by URL, and list what was loaded
        const site = (files: Record<string, string>) => {
            const loaded: string[] = [];
            vi.stubGlobal("fetch", async (url: string) => {
                loaded.push(url);
                return new Response(files[url] ?? "", { status: url in files ? 200 : 404 });
            });
            return loaded;
        };
        const FILE = "https://parts.example/libs/files/fets.xml";

        it("only loads the library if the version changed", async () => {
            const files = { [URL1]: manifest(), [FILE]: lib(diode("LD1", 40)) };
            const loaded = site(files);
            const l = (await ComponentLibraries.add(URL1)).library;
            expect(loaded).toEqual([URL1, FILE]);
            expect(l).toMatchObject({ id: URL1, url: URL1, libraryUrl: FILE, name: "FETs", version: "1.0" });

            loaded.length = 0;
            files[FILE] = lib(diode("LD1", 50));
            expect((await ComponentLibraries.update(l)).status).toBe("unchanged");
            expect(loaded).toEqual([URL1]);
            expect(bv("LD1")).toBe(40);

            files[URL1] = manifest({ version: 2 });
            const r = await ComponentLibraries.update(l);
            expect([r.status, r.library.version, bv("LD1")]).toEqual(["updated", "2", 50]);
        });

        it("still knows the version in the next session", async () => {
            const loaded = site({ [URL1]: manifest(), [FILE]: lib(diode("LD1", 40)) });
            await ComponentLibraries.add(URL1);
            ComponentLibraries.libraries = [];
            DiodeModel.registry.reset();
            await ComponentLibraries.loadSaved();
            loaded.length = 0;
            expect((await ComponentLibraries.update(ComponentLibraries.libraries[0]!)).status).toBe("unchanged");
            expect(loaded).toEqual([URL1]);
        });

        it("saves the new version even if the library is the same", async () => {
            const files = { [URL1]: manifest(), [FILE]: lib(diode("LD1", 40)) };
            const loaded = site(files);
            const l = (await ComponentLibraries.add(URL1)).library;
            files[URL1] = manifest({ version: "1.1" });
            const r = await ComponentLibraries.update(l);
            expect([r.status, saved.get(URL1)!.version]).toEqual(["updated", "1.1"]);
            loaded.length = 0;
            await ComponentLibraries.update(r.library);
            expect(loaded).toEqual([URL1]);
        });

        it("keeps the old version if the new one can't be loaded", async () => {
            const files: Record<string, string> = { [URL1]: manifest(), [FILE]: lib(diode("LD1", 40)) };
            site(files);
            const l = (await ComponentLibraries.add(URL1)).library;
            files[URL1] = manifest({ version: "2", library: "gone.xml" });
            await expect(ComponentLibraries.update(l)).rejects.toThrow("404");
            expect([bv("LD1"), saved.get(URL1)!.version]).toEqual([40, "1.0"]);
        });

        it("rejects one that isn't valid", async () => {
            for (const m of ["{", "{}", manifest({ version: "" }), manifest({ library: undefined }), manifest({ library: "javascript:alert(1)" }), manifest({ library: "data:,x" }), manifest({ type: "x" })]) {
                site({ [URL1]: m });
                await expect(ComponentLibraries.add(URL1), m).rejects.toThrow("manifest isn't valid");
            }
            // or that points to another manifest
            site({ [URL1]: manifest(), [FILE]: manifest() });
            await expect(ComponentLibraries.add(URL1)).rejects.toThrow("isn't a component library");
        });
    });

    it("takes SPICE files", async () => {
        serve(".model LD1 D(IS=1n N=1.8 BV=40 CJO=2p)\n.subckt X1 1 2\n.ends\n");
        const l = (await ComponentLibraries.add("https://parts.example/diodes.lib")).library;
        expect([l.name, l.ignored, l.leftOut, bv("LD1")]).toEqual(["diodes", ["CJO"], ["X1 (.subckt)"], 40]);
        expect(saved.get(l.id)).not.toHaveProperty("ignored");
        ComponentLibraries.libraries = [];
        DiodeModel.registry.reset();
        await ComponentLibraries.loadSaved();
        expect([ComponentLibraries.libraries[0]!.ignored, bv("LD1")]).toEqual([["CJO"], 40]);
        // LTspice's own are in UTF-16
        const text = ".model LD16 D(IS=1n BV=16)\n";
        vi.stubGlobal("fetch", async () => new Response(new Uint8Array(Buffer.from(text, "utf16le"))));
        await ComponentLibraries.add("https://parts.example/standard.dio");
        expect(bv("LD16")).toBe(16);
        serve(".subckt X1 1 2\n.model D1 D(IS=1n)\n.ends\n");
        await expect(ComponentLibraries.add("https://parts.example/x.lib")).rejects.toThrow("X1 (.subckt)");
    });

    it("only takes http(s) and data: URLs", async () => {
        const f = serve(lib(diode("LD1")));
        for (const u of ["", "javascript:alert(1)", "file:///etc/passwd", "blob:https://x/1"])
            await expect(ComponentLibraries.add(u), u).rejects.toThrow("https:// or data:");
        expect(f).not.toHaveBeenCalled();
    });

    it("says when a library couldn't be saved, but still has its models", async () => {
        failStore = true;
        const r = await ComponentLibraries.add(dataUrl(lib(diode("LD1"))));
        expect(r.saved).toBe(false);
        expect(DiodeModel.registry.has("LD1")).toBe(true);
    });

    it("loads the example in LIBRARIES.md as described there", async () => {
        const doc = readFileSync(join(__dirname, "..", "LIBRARIES.md"), "utf-8");
        const r = await ComponentLibraries.add(dataUrl(/```xml\n([^]*?)```/.exec(doc)![1]!));
        expect([r.library.name, r.library.version, r.library.skipped]).toEqual(["Example parts", "1.0", []]);
        expect(r.library.models.map(tm => tm.model.name)).toEqual(expect.arrayContaining(["EX-DIODE", "EX-NPN", "EX-NMOS", "EX-CLAMP"]));
        expect(bv("EX-DIODE")).toBe(75);
        // vaf is 1/VAF, here for 74 V
        expect(1 / TransistorModel.registry.get("EX-NPN")!.invEarlyVoltF).toBeCloseTo(74, 0);
        expect(MosfetModel.registry.get("EX-NMOS")).toMatchObject({ threshold: 2.1, beta: 0.3, bodyDiode: true, bodyTerminal: false });
        // the subcircuit can be built: 1k in series, and a diode from ground to the output
        const ce = CirSim.constructElement("SubcircuitElm:EX-CLAMP", 0, 0);
        expect(ce.compElmList.map((e: any) => e.getClassName())).toEqual(["ResistorElm", "DiodeElm"]);
        expect(ce.compElmList[1].model.name).toBe("EX-DIODE");
        expect(ce.getPostCount()).toBe(2);
    });
});

describe("script models", () => {
    const script = (right: string, volts: number) =>
        `<scm nm="driver" f="0" l="IN" r="${right}">function step() { drive(OUT, ${volts}); }</scm>`;

    it("come from libraries, and chips follow an update", async () => {
        ScriptModel.registry.reset();
        const url = "https://parts.example/lib.xml";
        serve(lib(script("OUT", 5)));
        await ComponentLibraries.add(url);
        const model = ScriptModel.registry.get("driver")!;
        expect(model.error).toBeNull();
        loadCircuit(`<cir f="1" ts="1e-6"><ScriptChip x="0 0 32 0" f="0" mo="driver"/></cir>`, app);
        const chip = app.elmList[0];
        expect(chip.model).toBe(ScriptModel.registry.get("driver"));
        expect(chip.getPostCount()).toBe(2);

        serve(lib(script("OUT,EXTRA", 7), `name="Parts" version="2"`));
        await ComponentLibraries.update(ComponentLibraries.libraries[0]!);
        expect(chip.model.script.includes("drive(OUT, 7)")).toBe(true);
        expect(chip.model).toBe(ScriptModel.registry.get("driver"));
        expect(chip.getPostCount()).toBe(3);
    });
});
