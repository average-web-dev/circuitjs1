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
// Works out diode and MOSFET models from what's in a part's datasheet.  Voltages and currents of
// p channel parts are given without their signs.

import { Diode } from "./Diode";
import { DiodeModel, type DiodeType } from "./DiodeModel";
import { Locale } from "./Locale";
import { MosfetModel, type Channel } from "./MosfetModel";

// a datasheet value, and what the model gives for it
export interface Check {
    label: string;
    unit: string;
    wanted: number;
    got: number;
}

export interface Result<T> {
    model: T;
    checks: Check[];
    // what the model can't do justice to, for the user
    notes: string[];
}

// a value the user has to correct
export class DatasheetError extends Error {}

const VT = DiodeModel.vt;

// ---- diodes

export type DiodeKind = Exclude<DiodeType, "">;

// the emission coefficient to use if the values don't say, and the highest that's plausible.
// If the voltage rises faster than that with current, it's because of the series resistance
const EMISSION: Record<DiodeKind, { typical: number, max: number }> = {
    silicon: { typical: 1.8, max: 2 },
    schottky: { typical: 1.05, max: 1.2 },
    led: { typical: 2, max: 6 },
    zener: { typical: 1.5, max: 2 },
};

export interface DiodeData {
    kind: DiodeKind;
    // forward voltages at some currents, one to three of them
    forward: { v: number, i: number }[];
    // the breakdown voltage (VRRM, VZ), 0 if it isn't to be simulated, and the current it's at
    breakdown?: number;
    breakdownCurrent?: number;
}

// solve a small system of linear equations, given as rows with the right side last
function solve(m: number[][]): number[] | null {
    const n = m.length;
    for (let i = 0; i < n; i++) {
        let p = i;
        for (let j = i + 1; j < n; j++)
            if (Math.abs(m[j]![i]!) > Math.abs(m[p]![i]!))
                p = j;
        [m[i], m[p]] = [m[p]!, m[i]!];
        if (Math.abs(m[i]![i]!) < 1e-12)
            return null;
        for (let j = 0; j < n; j++) {
            if (j === i)
                continue;
            const f = m[j]![i]! / m[i]![i]!;
            for (let k = i; k <= n; k++)
                m[j]![k]! -= f * m[i]![k]!;
        }
    }
    return m.map((row, i) => row[n]! / row[i]!);
}

// the least squares fit of y to a sum of the columns times the factors it returns
function fit(columns: number[][], y: number[]): number[] | null {
    if (y.length < columns.length)
        return null;
    // (columns of similar size, for the sake of solve's test for singular systems)
    const size = columns.map(c => Math.max(...c.map(Math.abs)));
    const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0);
    const c = columns.map((col, i) => col.map(x => x / size[i]!));
    return solve(c.map(a => [...c.map(b => dot(a, b)), dot(a, y)]))?.map((x, i) => x / size[i]!) ?? null;
}

// The forward voltage is n*VT*ln(i/is) + rs*i, which is linear in n*VT, rs, and n*VT*ln(is)
function fitForward(points: { v: number, i: number }[], { typical, max }: { typical: number, max: number }): { n: number, is: number, rs: number } {
    const v = points.map(p => p.v), i = points.map(p => p.i), ln = i.map(Math.log), one = i.map(() => 1);
    let n: number | undefined, rs = 0;
    if (points.length >= 3) {
        const f = fit([ln, one, i], v);
        if (f && f[2]! >= 0)
            [n, rs] = [f[0]! / VT, f[2]!];
    }
    if (n === undefined && points.length >= 2) {
        const f = fit([ln, one], v);
        if (f)
            [n, rs] = [f[0]! / VT, 0];
    }
    if (n === undefined)
        n = typical;
    else if (n < 1 || n > max) {
        n = n < 1 ? 1 : typical;
        const f = fit([one, i], v.map((x, k) => x - n! * VT * ln[k]!));
        rs = Math.max(f?.[1] ?? 0, 0);
    }
    const mean = points.reduce((s, p, k) => s + p.v - rs * p.i - n! * VT * ln[k]!, 0) / points.length;
    return { n, rs, is: Math.exp(-mean / (n * VT)) };
}

export function forwardVoltage(m: DiodeModel, i: number): number {
    return m.vscale * Math.log(i / m.saturationCurrent + 1) + i * m.seriesResistance;
}

export function diodeFromDatasheet(d: DiodeData): Result<DiodeModel> {
    const points = d.forward.filter(p => p.v !== 0 || p.i !== 0).sort((a, b) => a.i - b.i);
    if (points.length === 0)
        throw new DatasheetError(Locale.LS("Please enter the forward voltage and the current it's at."));
    if (points.some(p => !(p.v > 0 && p.i > 0)))
        throw new DatasheetError(Locale.LS("Each forward voltage needs the current it's at, and both have to be positive."));
    if (points.some((p, k) => k > 0 && !(p.i > points[k - 1]!.i && p.v > points[k - 1]!.v)))
        throw new DatasheetError(Locale.LS("The forward voltage has to rise with the current."));
    const { n, is, rs } = fitForward(points, EMISSION[d.kind]);
    if (!(is > 0 && is < points[0]!.i))
        throw new DatasheetError(Locale.LS("There's no diode with these forward voltages."));

    let bv = d.breakdown ?? 0;
    const ibv = d.breakdownCurrent || .005;
    if (bv > 0) {
        // our breakdown voltage is the junction's, at 5mA
        bv -= VT * Math.log(ibv / .005) + ibv * rs;
        if (bv <= 0 || is >= .005)
            throw new DatasheetError(Locale.LS("The breakdown voltage is too low."));
    }
    const model = new DiodeModel(is, rs, n, bv, null).setType(d.kind);
    const checks = points.map(p => ({ label: Locale.LSF("Forward voltage at %1", amps(p.i)), unit: "V", wanted: p.v, got: forwardVoltage(model, p.i) }));
    if (bv > 0)
        checks.push({ label: Locale.LSF("Breakdown voltage at %1", amps(ibv)), unit: "V", wanted: d.breakdown!, got: breakdownVoltage(model, ibv) });
    const notes: string[] = [];
    if (points.length === 1)
        notes.push(Locale.LS("With a second forward voltage at a higher current, the series resistance could be included."));
    notes.push(Locale.LS("The diode's capacitance, reverse recovery and leakage current aren't simulated."));
    return { model, checks, notes };
}

// what the simulator's diode has across it at a reverse current of i
export function breakdownVoltage(m: DiodeModel, i: number): number {
    const zoffset = m.breakdownVoltage - Math.log(.005 / m.saturationCurrent - 1) / Diode.vzcoef;
    return zoffset + VT * Math.log(i / m.saturationCurrent - 1) + i * m.seriesResistance;
}

const amps = (i: number) => i >= 1 ? +i.toPrecision(4) + " A" : i >= 1e-3 ? +(i * 1e3).toPrecision(4) + " mA" : +(i * 1e6).toPrecision(4) + " µA";
const volts = (v: number) => +v.toPrecision(4) + " V";

// ---- MOSFETs

export interface MosfetData {
    channel?: Channel;
    // threshold voltage
    vth: number;
    // on resistance, at one or two gate-source voltages
    ron: { r: number, vgs: number }[];
    // forward transconductance and the drain current it's at, used if there's one on resistance
    gfs?: number;
    gfsCurrent?: number;
    gateResistance?: number;
    // capacitances: input, output, and reverse transfer
    ciss?: number;
    coss?: number;
    crss?: number;
    // gate charges: the total up to a gate-source voltage, and the gate-drain ("Miller") part of
    // it, while the drain falls from a voltage
    qg?: number;
    qgVgs?: number;
    qgd?: number;
    qgVds?: number;
    // drain-source breakdown voltage, and the body diode's forward voltage at a current
    vdss?: number;
    vsd?: number;
    vsdCurrent?: number;
}

const BODY_EMISSION = 1.2;

export function onResistance(m: MosfetModel, vgs: number): number {
    return m.resD + 1 / (m.beta * (vgs - m.threshold));
}

export function mosfetFromDatasheet(d: MosfetData): Result<MosfetModel> {
    const checks: Check[] = [], notes: string[] = [];
    const m = new MosfetModel();
    m.channel = d.channel ?? "";
    m.threshold = d.vth;
    m.showBodyDiodeSymbol = true;

    // the channel's resistance is 1/(beta*(vgs-vth)), and there's a constant one in series
    const ron = d.ron.filter(p => p.r !== 0 || p.vgs !== 0).sort((a, b) => b.vgs - a.vgs);
    if (ron.length === 0)
        throw new DatasheetError(Locale.LS("Please enter the on resistance and the gate-source voltage it's at."));
    if (ron.some(p => !(p.r > 0 && p.vgs > 0)))
        throw new DatasheetError(Locale.LS("Each on resistance needs the gate-source voltage it's at, and both have to be positive."));
    if (ron.some(p => p.vgs <= d.vth))
        throw new DatasheetError(Locale.LS("The on resistance has to be at a gate-source voltage above the threshold voltage."));
    const x = ron.map(p => 1 / (p.vgs - d.vth));
    const first = ron[0]!;
    m.beta = x[0]! / first.r;
    const gfs = d.gfs ?? 0, gfsCurrent = d.gfsCurrent ?? 0;
    if (gfs > 0 !== gfsCurrent > 0)
        throw new DatasheetError(Locale.LS("The transconductance needs the drain current it's at."));
    if (ron.length > 1) {
        const second = ron[1]!;
        if (second.vgs === first.vgs || second.r <= first.r)
            throw new DatasheetError(Locale.LS("The on resistance has to be higher at the lower gate-source voltage."));
        const perBeta = (second.r - first.r) / (x[1]! - x[0]!);
        const series = first.r - perBeta * x[0]!;
        if (series >= 0) {
            m.beta = 1 / perBeta;
            m.resD = series;
        } else
            notes.push(Locale.LS("The on resistance rises more at the lower gate-source voltage than the threshold voltage explains, so it's only right at the higher one. A higher threshold voltage may fit better."));
    } else if (gfs > 0) {
        // gm = sqrt(2*beta*id)
        const beta = gfs * gfs / (2 * gfsCurrent);
        const series = first.r - x[0]! / beta;
        if (series >= 0) {
            m.beta = beta;
            m.resD = series;
        } else
            notes.push(Locale.LS("The transconductance doesn't go with the on resistance, so it isn't used."));
    } else
        notes.push(Locale.LS("With a second on resistance at a lower gate-source voltage, that range would be more accurate."));
    for (const p of ron)
        checks.push({ label: Locale.LSF("On resistance at %1", volts(p.vgs)), unit: "Ω", wanted: p.r, got: onResistance(m, p.vgs) });
    if (gfs > 0)
        checks.push({ label: Locale.LSF("Transconductance at %1", amps(gfsCurrent)), unit: "S", wanted: gfs, got: Math.sqrt(2 * m.beta * gfsCurrent) });

    m.resG = d.gateResistance ?? 0;

    // The capacitances fall with the drain voltage, mostly the gate-drain one, but ours are
    // constant.  So if possible use the charges, which are what the driver has to supply.  While
    // the drain falls by qgVds, Cgd takes qgd.  In all, the gate rises by qgVgs, and the
    // gate-drain voltage by qgVgs + qgVds
    const [ciss, coss, crss] = [d.ciss ?? 0, d.coss ?? 0, d.crss ?? 0];
    const charges = [d.qg, d.qgVgs, d.qgd, d.qgVds].map(q => q ?? 0) as [number, number, number, number];
    const [qg, qgVgs, qgd, qgVds] = charges;
    if (charges.some(q => q > 0)) {
        if (!charges.every(q => q > 0))
            throw new DatasheetError(Locale.LS("The gate charge needs all four values: total and gate-drain charge, and the gate-source and drain-source voltages they're at."));
        m.capGD = qgd / qgVds;
        m.capGS = (qg - qgd) / qgVgs - m.capGD;
        if (m.capGS <= 0)
            throw new DatasheetError(Locale.LS("The gate-drain charge is too high for this total gate charge."));
        checks.push({ label: Locale.LSF("Total gate charge at %1", volts(qgVgs)), unit: "C", wanted: qg, got: m.capGS * qgVgs + m.capGD * (qgVgs + qgVds) });
        notes.push(Locale.LS("The gate capacitances come from the gate charge, so the time a driver needs is right for the voltage it's given at."));
    } else if (ciss > 0) {
        if (!(crss > 0 && crss < ciss))
            throw new DatasheetError(Locale.LS("The input capacitance needs the reverse transfer capacitance, which has to be lower."));
        m.capGD = crss;
        m.capGS = ciss - crss;
        notes.push(Locale.LS("The capacitances are constant, but a real MOSFET's rise a lot at low drain voltages, so it switches slower than this. The gate charge would give better values."));
    } else if (crss > 0)
        throw new DatasheetError(Locale.LS("The reverse transfer capacitance needs the input capacitance."));
    if (ciss > 0 && ciss <= crss)
        throw new DatasheetError(Locale.LS("The input capacitance needs the reverse transfer capacitance, which has to be lower."));
    if (coss > 0) {
        if (coss <= crss)
            throw new DatasheetError(Locale.LS("The output capacitance has to be higher than the reverse transfer capacitance."));
        m.capDS = coss - crss;
    }

    const vsd = d.vsd ?? 0, vsdCurrent = d.vsdCurrent ?? 0;
    if (vsd > 0 !== vsdCurrent > 0)
        throw new DatasheetError(Locale.LS("The body diode's forward voltage needs the current it's at."));
    if (vsd > 0) {
        m.bodyEmissionCoeff = BODY_EMISSION;
        m.bodySatCur = vsdCurrent * Math.exp(-vsd / (BODY_EMISSION * VT));
        checks.push({ label: Locale.LSF("Body diode's forward voltage at %1", amps(vsdCurrent)), unit: "V", wanted: vsd, got: forwardVoltage(m.getBodyDiodeModel(), vsdCurrent) });
    }
    m.bodyBreakdown = d.vdss ?? 0;
    return { model: m, checks, notes };
}

// ---- input

// A value as it's in a datasheet, with the unit its table gives.  A number alone is in that unit
// (like 22 for 22 mΩ).  One with a prefix, a unit or an exponent isn't (like 22m, 0.022 Ω or
// 2.2e-2).  NaN if it can't be read, 0 if there's none
export function parseDatasheetValue(s: string, unit: string): number {
    s = s.trim().replace(",", ".").replace(/\s+/g, "");
    if (s === "")
        return 0;
    const [, unitPrefix, base] = /^([pnµm]?)(.)$/.exec(unit)!;
    const units = base === "Ω" ? "ohms?|[\u03a9\u2126]" : base!;
    const m = new RegExp(`^(\\d+\\.?\\d*|\\.\\d+)(?:e([+-]?\\d+))?([pnuµμmkM]?)((?:${units})?)$`).exec(s.replace(/OHM/i, "ohm"));
    if (!m)
        return NaN;
    const exponents: Record<string, number> = { "": 0, p: -12, n: -9, u: -6, "µ": -6, "μ": -6, m: -3, k: 3, M: 6 };
    const alone = !m[2] && !m[3] && !m[4];
    return Number(m[1] + "e" + (Number(m[2] ?? 0) + exponents[alone ? unitPrefix! : m[3]!]!));
}
