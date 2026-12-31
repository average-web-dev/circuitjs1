import { describe, expect, it } from "vitest";
import { ElementFactory, type ElmCtor } from "./ElementFactory";

const lazy = (name: string, deps: string[], load: () => Promise<ElmCtor>) =>
    ElementFactory.registerLazyClass({ name, deps, load, dumpType: 0, xmlDumpType: name, dumpClass: name, shortcut: 0 });

describe("loading element classes", () => {
    it("counts a class as missing something until those it depends on are loaded too", async () => {
        let finish!: () => void;
        lazy("SlowElm", [], () => new Promise(r => { finish = () => r(class {} as any); }));
        lazy("OuterElm", ["SlowElm"], async () => class {} as any);
        expect(ElementFactory.missing(["OuterElm"])).toEqual(["OuterElm", "SlowElm"]);

        const first = ElementFactory.ensureLoaded(["OuterElm"]);
        await new Promise(r => setTimeout(r));
        expect(ElementFactory.hasClass("OuterElm")).toBe(true);
        expect(ElementFactory.missing(["OuterElm"])).toEqual(["SlowElm"]);

        // asking again meanwhile waits for it as well
        let done = false;
        const second = ElementFactory.ensureLoaded(["OuterElm"]).then(() => { done = true; });
        await new Promise(r => setTimeout(r));
        expect(done).toBe(false);
        finish();
        await Promise.all([first, second]);
        expect(ElementFactory.missing(["OuterElm"])).toEqual([]);
    });
});
