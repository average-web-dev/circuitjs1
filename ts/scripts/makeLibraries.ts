/// <reference types="node" />
// Makes the component libraries of libraryParts.ts from their parts' datasheet values:
//
//   npm run -s libraries            write them
//   npm run -s libraries -- --show  also show what each model gives for the datasheet's values

import { writeFileSync } from "fs";
import { join, dirname, basename } from "path";
import { fileURLToPath } from "url";
import { diodeFromDatasheet, mosfetFromDatasheet, type Check } from "../DatasheetModels";
import { DiodeModel } from "../DiodeModel";
import { TransistorModel } from "../TransistorModel";
import { LIBRARIES, type BipolarData, type LibrarySource, type Part } from "./libraryParts";
import { makeHeadlessApp } from "./headlessApp";

const VT = DiodeModel.vt;

// An Ebers-Moll model with the capacitances.  Its parameters follow from the datasheet's values
// directly, unlike for the others
export function bipolarFromDatasheet(d: BipolarData): TransistorModel {
    const m = new TransistorModel("", d.ic * Math.exp(-d.vbe / VT));
    m.type = d.type;
    m.betaF = d.hfe;
    // the junction capacitances at 0 V, from those at a reverse voltage
    const atZero = ({ c, v }: { c: number, v: number }) => c * Math.pow(1 + v / m.junctionPotBE, m.junctionExpBE);
    m.junctionCapBE = d.cib ? atZero(d.cib) : 0;
    m.junctionCapBC = atZero(d.cob);
    // 1/(2*pi*fT) is the transit time, and the time to charge the capacitances
    m.transitTimeF = 1 / (2 * Math.PI * d.ft) - VT / d.ftCurrent * (m.junctionCapBE + d.cob.c);
    return m;
}

export function makeModel(part: Part): { model: { name: string, dumpXml(doc: Document): void }, checks: Check[] } {
    const r = "diode" in part ? diodeFromDatasheet(part.diode) : "mosfet" in part ? mosfetFromDatasheet(part.mosfet)
        : { model: bipolarFromDatasheet(part.bipolar), checks: [] as Check[] };
    r.model.name = part.name;
    return r;
}

export function libraryText(lib: LibrarySource): string {
    const lines = [`<cir lib="1" name="${lib.name}" version="${lib.version}">`];
    for (const part of lib.parts) {
        const doc = new DOMParser().parseFromString("<cir/>", "text/xml") as unknown as Document;
        makeModel(part).model.dumpXml(doc);
        const elem = doc.documentElement.firstElementChild ?? doc.documentElement.children[0]!;
        // (6 digits are plenty, and don't depend on the computer)
        for (const a of Array.from(elem.attributes))
            if (a.name !== "nm" && /[.e]/.test(a.value) && Number.isFinite(+a.value))
                elem.setAttribute(a.name, String(+Number(a.value).toPrecision(6)));
        lines.push(`  <!-- ${part.source}.${part.note ? " " + part.note : ""} -->`, "  " + new XMLSerializer().serializeToString(elem));
    }
    return lines.join("\n") + "\n</cir>\n";
}

export const manifestText = (lib: LibrarySource) => JSON.stringify(
    { type: "circuitjs-library", name: lib.name, version: lib.version, library: basename(lib.file) }, null, 2) + "\n";

if (process.argv[1]?.replace(/\\/g, "/").endsWith("scripts/makeLibraries.ts")) {
    makeHeadlessApp();
    const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
    for (const lib of LIBRARIES) {
        writeFileSync(join(root, lib.file), libraryText(lib));
        if (lib.manifest)
            writeFileSync(join(root, lib.manifest), manifestText(lib));
        console.log(`${lib.file}: ${lib.parts.length} models`);
        if (process.argv.includes("--show"))
            for (const p of lib.parts)
                for (const c of makeModel(p).checks)
                    console.log(`  ${p.name}  ${c.label}: datasheet ${c.wanted} ${c.unit}, model ${+c.got.toPrecision(4)} ${c.unit}`);
    }
}
