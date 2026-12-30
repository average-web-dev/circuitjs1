// The parts in the libraries made by makeLibraries.ts, with the values from their datasheets.
// Typical values are used where the datasheet has them, and otherwise the maximum (or for a range,
// its middle).  Voltages and currents of p channel and PNP parts are without their signs.

import type { DiodeData, MosfetData } from "../DatasheetModels";

export interface BipolarData {
    type: "npn" | "pnp";
    // DC current gain
    hfe: number;
    // base-emitter voltage, and the collector current it's at
    vbe: number; ic: number;
    // transition frequency, and the collector current it's at
    ft: number; ftCurrent: number;
    // input and output capacitance, and the reverse voltages they're at
    cib?: { c: number, v: number };
    cob: { c: number, v: number };
}

interface Common {
    name: string;
    // the datasheet the values are from
    source: string;
    // what to know about the values
    note?: string;
}
export type Part = Common & ({ diode: DiodeData } | { mosfet: MosfetData } | { bipolar: BipolarData });

const VISHAY = (doc: string, rev: string) => `Vishay ${doc}, ${rev}`;
const MAX = "Maximum values.";
const WORST = "The on resistance, gate charge and body diode voltage are maximum values, so real ones are better.";
const bzx79 = (name: string, vz: number): Part => ({
    name, source: "onsemi BZX79C2V4/D, Rev. 5",
    note: "Nominal breakdown voltage. The forward voltage is the maximum. The impedance isn't simulated.",
    diode: { kind: "zener", forward: [{ v: 1.2, i: .2 }], breakdown: vz, breakdownCurrent: .005 },
});
const smallSchottky = [{ v: .24, i: 1e-4 }, { v: .32, i: 1e-3 }, { v: .4, i: .01 }, { v: .5, i: .03 }, { v: .8, i: .1 }];

const PARTS: Part[] = [
    // ---- diodes
    { name: "1N4007", source: VISHAY("88503", "29-Apr-2020"), note: MAX,
      diode: { kind: "silicon", forward: [{ v: 1.1, i: 1 }], breakdown: 1000 } },
    { name: "UF4007", source: VISHAY("88755", "06-Apr-2020"), note: MAX,
      diode: { kind: "silicon", forward: [{ v: 1.7, i: 1 }], breakdown: 1000 } },
    { name: "1N5817", source: VISHAY("88525", "01-Jul-2020"), note: MAX,
      diode: { kind: "schottky", forward: [{ v: .45, i: 1 }, { v: .75, i: 3.1 }], breakdown: 20 } },
    { name: "1N5819", source: VISHAY("88525", "01-Jul-2020"), note: MAX,
      diode: { kind: "schottky", forward: [{ v: .6, i: 1 }, { v: .9, i: 3.1 }], breakdown: 40 } },
    { name: "1N5822", source: VISHAY("88526", "05-Apr-2019"), note: MAX,
      diode: { kind: "schottky", forward: [{ v: .525, i: 3 }, { v: .95, i: 9.4 }], breakdown: 40 } },
    { name: "BAT54", source: "onsemi BAT54/D, Rev. 3", note: MAX,
      diode: { kind: "schottky", forward: smallSchottky, breakdown: 30, breakdownCurrent: 1e-5 } },
    bzx79("BZX79-C3V3", 3.3), bzx79("BZX79-C5V1", 5.1), bzx79("BZX79-C12", 12), bzx79("BZX79-C15", 15),

    // ---- MOSFETs, n channel
    { name: "2N7000", source: "onsemi NDS7002A/D, Rev. 11",
      mosfet: { channel: "n", vth: 2.1, ron: [{ r: 1.2, vgs: 10 }, { r: 1.8, vgs: 4.5 }], ciss: 20e-12, coss: 11e-12, crss: 4e-12, vdss: 60 } },
    { name: "2N7002", source: "onsemi NDS7002A/D, Rev. 11",
      mosfet: { channel: "n", vth: 2.1, ron: [{ r: 1.2, vgs: 10 }, { r: 1.7, vgs: 5 }], ciss: 20e-12, coss: 11e-12, crss: 4e-12, vdss: 60,
                vsd: .88, vsdCurrent: .115 } },
    { name: "AO3400A", source: "Alpha and Omega AO3400A, Rev. 3.1",
      mosfet: { channel: "n", vth: 1.05, ron: [{ r: .018, vgs: 10 }, { r: .024, vgs: 2.5 }], gateResistance: 3, coss: 75e-12, crss: 50e-12, ciss: 630e-12,
                qg: 6e-9, qgVgs: 4.5, qgd: 1.8e-9, qgVds: 15, vdss: 30, vsd: .7, vsdCurrent: 1 } },
    { name: "IRFZ44N", source: "Infineon IRFZ44NPbF, Rev. 2.1", note: WORST,
      mosfet: { channel: "n", vth: 3, ron: [{ r: .0175, vgs: 10 }], ciss: 1470e-12, coss: 360e-12, crss: 88e-12,
                qg: 63e-9, qgVgs: 10, qgd: 23e-9, qgVds: 44, vdss: 55, vsd: 1.3, vsdCurrent: 25 } },
    { name: "IRLZ44N", source: "Infineon IRLZ44NPbF, Rev. 2.1", note: WORST,
      mosfet: { channel: "n", vth: 1.5, ron: [{ r: .022, vgs: 10 }, { r: .025, vgs: 5 }], ciss: 1700e-12, coss: 400e-12, crss: 150e-12,
                qg: 48e-9, qgVgs: 5, qgd: 25e-9, qgVds: 44, vdss: 55, vsd: 1.3, vsdCurrent: 25 } },
    { name: "IRF540N", source: "Infineon IRF540NPbF, Rev. 2.1", note: WORST,
      mosfet: { channel: "n", vth: 3, ron: [{ r: .044, vgs: 10 }], gfs: 21, gfsCurrent: 16, ciss: 1960e-12, coss: 250e-12, crss: 40e-12,
                qg: 71e-9, qgVgs: 10, qgd: 21e-9, qgVds: 80, vdss: 100, vsd: 1.2, vsdCurrent: 16 } },
    { name: "IRLB8721", source: "International Rectifier PD-97390",
      mosfet: { channel: "n", vth: 1.8, ron: [{ r: .0065, vgs: 10 }, { r: .0131, vgs: 4.5 }], gateResistance: 2.3, ciss: 1077e-12, coss: 360e-12, crss: 110e-12,
                qg: 7.6e-9, qgVgs: 4.5, qgd: 3.4e-9, qgVds: 15, vdss: 30, vsd: 1, vsdCurrent: 25 } },

    // ---- MOSFETs, p channel
    { name: "AO3401A", source: "Alpha and Omega AO3401A, Rev. 3.1",
      mosfet: { channel: "p", vth: .9, ron: [{ r: .041, vgs: 10 }, { r: .06, vgs: 2.5 }], gateResistance: 7.8, ciss: 645e-12, coss: 80e-12, crss: 55e-12,
                qg: 7e-9, qgVgs: 4.5, qgd: 2.5e-9, qgVds: 15, vdss: 30, vsd: .7, vsdCurrent: 1 } },
    { name: "IRF9540N", source: "Infineon IRF9540NPbF, Rev. 2.1", note: WORST,
      mosfet: { channel: "p", vth: 3, ron: [{ r: .117, vgs: 10 }], gfs: 5.3, gfsCurrent: 11, ciss: 1300e-12, coss: 400e-12, crss: 240e-12,
                qg: 97e-9, qgVgs: 10, qgd: 51e-9, qgVds: 80, vdss: 100, vsd: 1.6, vsdCurrent: 11 } },
    { name: "IRF4905", source: "Infineon IRF4905PbF, Rev. 2.2", note: WORST,
      mosfet: { channel: "p", vth: 3, ron: [{ r: .02, vgs: 10 }], ciss: 3400e-12, coss: 1400e-12, crss: 640e-12,
                qg: 180e-9, qgVgs: 10, qgd: 86e-9, qgVds: 44, vdss: 55, vsd: 1.6, vsdCurrent: 38 } },

    // ---- bipolar transistors
    { name: "BC547B", source: "onsemi BC550/D, Rev. 6", note: "hFE is the middle of 200 to 450.",
      bipolar: { type: "npn", hfe: 325, vbe: .66, ic: .002, ft: 300e6, ftCurrent: .01, cib: { c: 9e-12, v: .5 }, cob: { c: 3.5e-12, v: 10 } } },
    { name: "BC557B", source: "onsemi BC556B/D, Rev. 3", note: "The datasheet has no input capacitance.",
      bipolar: { type: "pnp", hfe: 290, vbe: .62, ic: .002, ft: 320e6, ftCurrent: .01, cob: { c: 3e-12, v: 10 } } },
    { name: "2N3904", source: "onsemi 2N3903/D, Rev. 9", note: "Middle of the range for hFE and VBE, maximum capacitances, minimum fT.",
      bipolar: { type: "npn", hfe: 200, vbe: .75, ic: .01, ft: 300e6, ftCurrent: .01, cib: { c: 8e-12, v: .5 }, cob: { c: 4e-12, v: 5 } } },
    { name: "2N3906", source: "onsemi 2N3906, Rev. 1.2.2", note: "Middle of the range for hFE and VBE, maximum capacitances, minimum fT.",
      bipolar: { type: "pnp", hfe: 200, vbe: .75, ic: .01, ft: 250e6, ftCurrent: .01, cib: { c: 10e-12, v: .5 }, cob: { c: 4.5e-12, v: 5 } } },
];

export interface LibrarySource { file: string; manifest?: string; name: string; version: string; parts: Part[]; }

const pick = (names: string) => names.split(" ").map(n => {
    const part = PARTS.find(p => p.name === n);
    if (!part)
        throw new Error("no part " + n);
    return part;
});

// (raise the version when a library changes, so Update notices)
export const LIBRARIES: LibrarySource[] = [
    { file: "ts/public/libraries/starter.xml", manifest: "ts/public/libraries/starter.json", name: "Starter Library", version: "1.2",
      parts: pick("1N4007 UF4007 1N5817 1N5819 1N5822 BAT54 BZX79-C3V3 BZX79-C5V1 BZX79-C12 BZX79-C15 " +
                  "2N7000 2N7002 AO3400A IRFZ44N IRLZ44N IRF540N IRLB8721 AO3401A IRF9540N IRF4905 BC547B BC557B 2N3904 2N3906") },
];
