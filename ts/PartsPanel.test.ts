import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { Locale } from "./Locale";
import { PartIcons } from "./PartIcons";
import { PartsPanel } from "./PartsPanel";

const load = (lang: string) => {
    Locale.localizationMap = Locale.processLocale(
        readFileSync(join(__dirname, "public", "locale", `locale_${lang}.txt`), "utf-8").replace(/^\uFEFF/, ""));
};

describe("part names", () => {
    afterEach(() => { Locale.localizationMap = new Map(); });

    it("leave out the menu's verb", () => {
        expect(PartsPanel.partName("Add Resistor")).toBe("Resistor");
        expect(PartsPanel.partName("Add Adder")).toBe("Adder");
        // not the start of a longer word
        expect(PartsPanel.partName("Adder")).toBe("Adder");
    });

    it.each([
        ["de", "Add Capacitor", "Kondensator"],
        ["de", "Add Comparator (Hi-Z/GND output)", "Komparator (Hi-Z/GND output)"],
        ["fr", "Add Resistor", "Résistance"],
        ["nb", "Add Resistor", "Motstand"],
        ["ja", "Add Resistor", "抵抗器"],
        ["kr", "Add Resistor", "저항"],
        ["zh", "Add Resistor", "电阻器"],
    ])("in %s: %s", (lang, label, name) => {
        load(lang);
        expect(PartsPanel.partName(Locale.LS(label))).toBe(name);
    });

    it("work for a label that isn't translated", () => {
        load("de");
        expect(PartsPanel.partName("Add Something New")).toBe("Something New");
    });
});

describe("part icons", () => {
    it("find the area that's drawn on", () => {
        const data = new Uint8ClampedArray(5 * 4 * 4);
        const set = (x: number, y: number) => { data[(y * 5 + x) * 4 + 3] = 255; };
        expect(PartIcons.usedArea({ width: 5, height: 4, data })).toBeNull();
        set(1, 2); set(3, 1);
        expect(PartIcons.usedArea({ width: 5, height: 4, data })).toEqual({ x: 1, y: 1, width: 3, height: 2 });
    });

    it("keep bright pixels of any color, and drop black ones", () => {
        const data = new Uint8ClampedArray([255, 255, 255, 255,  0, 0, 0, 255,  0, 200, 0, 100,  64, 64, 64, 255]);
        PartIcons.makeMask(data);
        expect([data[3], data[7], data[11], data[15]]).toEqual([255, 0, 100, 128]);
    });
});
