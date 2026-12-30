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
// Reads the .model lines of a SPICE file, and makes models of ours from them: diodes, bipolar
// transistors, MOSFETs (level 1 and VDMOS) and JFETs.  What our models don't have is left out,
// and reported.  .subckt definitions can't be read, and neither can the models inside them,
// which are only parts of the whole.

import { DiodeModel, type DiodeType } from "./DiodeModel";
import { Locale } from "./Locale";
import { MosfetModel } from "./MosfetModel";
import { TransistorModel } from "./TransistorModel";

export interface SpiceImport {
    models: (DiodeModel | TransistorModel | MosfetModel)[];
    // parameters that are in the file and do something in SPICE, but not here
    ignored: string[];
    // .models and .subckts that couldn't be read
    leftOut: string[];
}

interface Card {
    name: string;
    kind: string;                   // in capitals, as the parameters' names are
    params: Map<string, number>;    // NaN for expressions
    flags: Set<string>;
    type?: string;                  // LTspice's "type=Schottky"
}

// parameters that don't matter: ratings and other information, noise and temperature
const HARMLESS = new Set(("LEVEL TNOM T_MEASURED T_ABS TREF XTI EG KF AF FC XTB PTF NK MFG VPK IAVE IRMS VCEO ICRATING " +
    "VDS RON QG IPK VREV MFGR VERSION TRS1 TRS2 TBV1 TBV2 TIKF TRE1 TRE2 TRB1 TRB2 TRC1 TRC2 TRM1 TRM2 VTOTC BETATCE").split(" "));

// a SPICE number: a scale factor may follow, and then a unit, which is ignored
export function parseSpiceNumber(s: string): number {
    const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(?:e([+-]?\d+))?(meg|mil|[tgkmunpfµμ])?[a-zΩ%]*$/i.exec(s.trim());
    if (!m)
        return NaN;
    const exponents: Record<string, number> = { t: 12, g: 9, meg: 6, k: 3, m: -3, u: -6, "µ": -6, "μ": -6, n: -9, p: -12, f: -15 };
    const scale = (m[3] ?? "").toLowerCase();
    // (as text, so 1.5n is the same number as 1.5e-9)
    const v = Number(m[1] + "e" + (Number(m[2] ?? 0) + (exponents[scale] ?? 0)));
    return scale === "mil" ? v * 25.4e-6 : v;
}

export function isSpice(text: string): boolean {
    return !/^\s*</.test(text) && /^\s*\.(model|subckt)\s/im.test(text);
}

// the file's lines, without comments, and with continued lines joined
function logicalLines(text: string): string[] {
    const lines: string[] = [];
    for (const raw of text.split(/\r\n?|\n/)) {
        const line = raw.replace(/;.*$/, "").replace(/(^|\s)\$(\s.*)?$/, "").trim();
        if (line === "" || line.startsWith("*"))
            continue;
        if (line.startsWith("+") && lines.length > 0)
            lines[lines.length - 1] += " " + line.slice(1);
        else
            lines.push(line);
    }
    return lines;
}

function parseCard(line: string, cards: Map<string, Card>): Card | null {
    const m = /^\.model\s+(\S+)\s+(?:ako:\s*([^\s(]+)\s*)?([a-z]\w*(?!\w*\s*=))?\s*([^]*)$/i.exec(line);
    if (!m)
        return null;
    const base = m[2] ? cards.get(m[2].toUpperCase()) : undefined;
    const kind = (m[3] ?? base?.kind ?? "").toUpperCase();
    const card: Card = { name: m[1]!, kind, params: new Map(base?.params), flags: new Set(base?.flags), type: base?.type };
    const body = m[4]!.replace(/\{([^}]*)\}|'([^']*)'|"([^"]*)"/g, (_, a, b, c) => (a ?? b ?? c).replace(/\s+/g, "") || "?")
        .replace(/\s*=\s*/g, "=");
    // (parentheses around the parameters are optional, and not always closed)
    for (const token of body.split(/[\s,()]+/)) {
        const eq = token.indexOf("=");
        if (eq > 0 && token.slice(0, eq).toUpperCase() === "TYPE")
            card.type = token.slice(eq + 1);
        else if (eq > 0)
            card.params.set(token.slice(0, eq).toUpperCase(), parseSpiceNumber(token.slice(eq + 1)));
        else if (token)
            card.flags.add(token.toUpperCase());
    }
    return card;
}

// takes parameters from a card, and keeps track of those nobody asked for
class Params {
    private used = new Set<string>();
    constructor(private card: Card) {}

    has(name: string): boolean { return Number.isFinite(this.card.params.get(name)); }

    // the first of these parameters (some have several names) that's there
    get(names: string, def: number): number {
        let result: number | undefined;
        for (const n of names.split(" ")) {
            if (this.has(n)) {
                this.used.add(n);
                result ??= this.card.params.get(n)!;
            }
        }
        return result ?? def;
    }

    // one that's zero or infinite when it isn't used, as its inverse
    inverse(names: string): number {
        const v = this.get(names, 0);
        return v > 0 ? 1 / v : 0;
    }

    unused(): string[] {
        return [...this.card.params].filter(([n, v]) => !this.used.has(n) && !HARMLESS.has(n) && v !== 0).map(([n]) => n);
    }
}

// The average of a junction's capacitance c0/(1+v/vj)^m from 0 to v: what charging it to v takes
export function averageJunctionCap(c0: number, vj: number, m: number, v: number): number {
    if (c0 <= 0 || v <= 0)
        return Math.max(c0, 0);
    const x = 1 + v / vj;
    return c0 * vj / v * (Math.abs(1 - m) < 1e-6 ? Math.log(x) : (Math.pow(x, 1 - m) - 1) / (1 - m));
}

// The average of VDMOS's gate-drain capacitance while the drain is 0 to v above the gate.  It's
// s*atan(a*vgd) + y there, and tends to cgdmin as vgd falls
export function averageVdmosCgd(min: number, max: number, a: number, v: number): number {
    const s = (max - min) / (1 + Math.PI / 2), y = max - s;
    if (v <= 0 || a <= 0)
        return y;
    const x = a * v;
    return y - s * (Math.atan(x) - Math.log(1 + x * x) / (2 * x));
}

// which type of diode LTspice's "type" is
function diodeType(type: string | undefined): DiodeType {
    const t = (type ?? "").toLowerCase();
    return t.includes("schottky") ? "schottky" : t.includes("zener") || t === "tvs" ? "zener" : t === "led" ? "led" : t === "silicon" ? "silicon" : "";
}

function makeDiode(p: Params, card: Card): DiodeModel | string {
    if (p.has("VFWD") || (p.has("RON") && !p.has("IS")))
        return "RON/VFWD";
    const is = p.get("IS JS", 1e-14), n = p.get("N", 1);
    if (!(is > 0 && n > 0))
        return "IS, N";
    // ours has 5mA at the breakdown voltage
    let bv = Math.abs(p.get("BV VB", 0));
    const ibv = Math.abs(p.get("IBV", 0));
    if (bv > 0 && ibv > 0)
        bv += DiodeModel.vt * Math.log(.005 / ibv);
    return new DiodeModel(is, Math.max(p.get("RS", 0), 0), n, Math.max(bv, 0), null).setType(diodeType(card.type));
}

function makeBjt(p: Params, pnp: boolean): TransistorModel | string {
    if (p.get("LEVEL", 1) !== 1)
        return "LEVEL";
    const is = p.get("IS", 1e-16);
    if (!(is > 0))
        return "IS";
    const m = new TransistorModel("", is);
    m.description = null;
    m.type = pnp ? "pnp" : "npn";
    m.betaF = p.get("BF", 100);
    m.betaR = p.get("BR", 1);
    m.emissionCoeffF = p.get("NF", 1);
    m.emissionCoeffR = p.get("NR", 1);
    m.invEarlyVoltF = p.inverse("VAF VA");
    m.invEarlyVoltR = p.inverse("VAR VB");
    m.invRollOffF = p.inverse("IKF IK");
    m.invRollOffR = p.inverse("IKR");
    m.BEleakCur = p.get("ISE", 0);
    m.leakBEemissionCoeff = p.get("NE", 1.5);
    m.BCleakCur = p.get("ISC", 0);
    m.leakBCemissionCoeff = p.get("NC", 2);
    m.junctionCapBE = p.get("CJE", 0);
    m.junctionPotBE = p.get("VJE PE", .75);
    m.junctionExpBE = p.get("MJE ME", .33);
    m.junctionCapBC = p.get("CJC", 0);
    m.junctionPotBC = p.get("VJC PC", .75);
    m.junctionExpBC = p.get("MJC MC", .33);
    m.transitTimeF = p.get("TF", 0);
    m.transitTimeR = p.get("TR", 0);
    if (!(m.betaF > 0 && m.betaR > 0 && m.emissionCoeffF > 0 && m.emissionCoeffR > 0))
        return "BF, BR, NF, NR";
    return m;
}

function setBodyDiode(m: MosfetModel, p: Params): void {
    m.bodySatCur = p.get("IS", 1e-14);
    m.bodyDiode = m.bodySatCur > 0;
    m.bodyEmissionCoeff = p.get("N", 1);
    m.bodyBreakdown = Math.max(p.get("BV", 0), 0);
}

// level 1: ours is the same, with beta = KP * W/L
function makeMosfet(p: Params, pChannel: boolean): MosfetModel | string {
    const level = p.get("LEVEL", 1);
    if (level !== 1)
        return "LEVEL=" + level;
    // SPICE's default size is 100um * 100um.  A model line for one kind of part may have its size
    const w = p.get("W", 1e-4), l = p.get("L", 1e-4) - 2 * p.get("LD", 0);
    const tox = p.get("TOX", 1e-7);
    const kp = p.get("KP", p.has("TOX") || p.has("UO") ? p.get("UO U0", 600) * 1e-4 * 3.9 * 8.854e-12 / tox : 2e-5);
    const m = new MosfetModel();
    m.channel = pChannel ? "p" : "n";
    m.threshold = p.get("VTO VT0", 0) * (pChannel ? -1 : 1);
    m.beta = kp * w / l;
    m.lambda = Math.max(p.get("LAMBDA", 0), 0);
    if (p.has("W")) {
        m.capGS = p.get("CGSO", 0) * w;
        m.capGD = p.get("CGDO", 0) * w;
    }
    m.resD = p.get("RD", 0) + p.get("RS", 0);
    m.resG = p.get("RG", 0);
    setBodyDiode(m, p);
    m.capDS = averageJunctionCap(p.get("CBD", 0), p.get("PB", .8), p.get("MJ", .5), 10);
    return m.beta > 0 && Number.isFinite(m.beta) ? m : "KP, W, L";
}

// LTspice's and ngspice's power MOSFET.  Our capacitances don't change with the voltage, so
// use their averages for switching half the rated voltage
function makeVdmos(p: Params, card: Card): MosfetModel | string {
    const pChannel = card.flags.has("PCHAN");
    const m = new MosfetModel();
    m.channel = pChannel ? "p" : "n";
    m.threshold = p.get("VTO VTH0 VT0", 0) * (pChannel ? -1 : 1);
    m.beta = p.get("KP", 1);
    m.lambda = Math.max(p.get("LAMBDA", 0), 0);
    m.resD = p.get("RD", 0) + p.get("RS", 0);
    m.resG = p.get("RG", 0);
    setBodyDiode(m, p);
    const rated = Math.abs(p.get("VDS", 0)) || m.bodyBreakdown || 40;
    m.capGS = p.get("CGS", 0);
    m.capGD = averageVdmosCgd(p.get("CGDMIN", 0), p.get("CGDMAX", 0), p.get("A", 1), rated / 2);
    m.capDS = averageJunctionCap(p.get("CJO CJ0", 0), p.get("VJ", 1), p.get("M", .5), rated / 2);
    m.showBodyDiodeSymbol = m.bodyDiode;
    return m.beta > 0 ? m : "KP";
}

// our beta is twice SPICE's
function makeJfet(p: Params, pChannel: boolean): MosfetModel | string {
    const m = new MosfetModel().setJfet();
    m.showBulk = m.bodyDiode = false;
    m.channel = pChannel ? "p" : "n";
    m.threshold = p.get("VTO VT0", -2);
    m.beta = 2 * p.get("BETA", 1e-4);
    m.lambda = Math.max(p.get("LAMBDA", 0), 0);
    m.capGS = p.get("CGS", 0);
    m.capGD = p.get("CGD", 0);
    return m.beta > 0 ? m : "BETA";
}

export function importSpiceModels(text: string): SpiceImport {
    const cards = new Map<string, Card>();
    const result: SpiceImport = { models: [], ignored: [], leftOut: [] };
    let depth = 0;
    for (const line of logicalLines(text)) {
        const word = line.split(/\s/, 1)[0]!.toLowerCase();
        if (word === ".subckt") {
            if (depth++ === 0)
                result.leftOut.push((line.split(/\s+/)[1] ?? "?") + " (.subckt)");
        } else if (word === ".ends")
            depth = Math.max(depth - 1, 0);
        else if (word === ".model" && depth === 0) {
            const card = parseCard(line, cards);
            // (the first of several with the same name counts)
            if (card && !cards.has(card.name.toUpperCase()))
                cards.set(card.name.toUpperCase(), card);
        }
    }
    const ignored = new Set<string>();
    for (const card of cards.values()) {
        const p = new Params(card), k = card.kind;
        const m = k === "D" ? makeDiode(p, card)
            : k === "NPN" || k === "PNP" ? makeBjt(p, k === "PNP")
            : k === "NMOS" || k === "PMOS" ? makeMosfet(p, k === "PMOS")
            : k === "VDMOS" ? makeVdmos(p, card)
            : k === "NJF" || k === "PJF" ? makeJfet(p, k === "PJF")
            : "";
        if (typeof m === "string") {
            result.leftOut.push(`${card.name} (${[k, m].filter(s => s).join(" ")})`);
            continue;
        }
        m.name = card.name;
        result.models.push(m);
        for (const n of p.unused())
            ignored.add(n);
    }
    result.ignored = [...ignored].sort();
    return result;
}

// a SPICE file's models as the root element of a library file
export function spiceToLibrary(text: string): { root: Element, ignored: string[], leftOut: string[] } {
    const { models, ignored, leftOut } = importSpiceModels(text);
    if (models.length === 0)
        throw new Error(leftOut.length === 0 ? Locale.LS("The library has no models.") :
            Locale.LS("None of these can be imported, only .model lines for diodes, transistors, MOSFETs and JFETs: ") + leftOut.join(", "));
    const doc = new DOMParser().parseFromString(`<cir lib="1"/>`, "text/xml");
    for (const m of models)
        m.dumpXml(doc);
    return { root: doc.documentElement, ignored, leftOut };
}
