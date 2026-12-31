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

// The language of scripted chips: a small part of JavaScript, with numbers, booleans and arrays
// of numbers as its only values.
//
// Circuits come from links and files that others made, so a script must not be able to reach
// the page.  It isn't run as it is: it's parsed here, and the JavaScript that is run is written
// from the parsed program.  Every name in it is one of ours, and there are no strings, objects,
// property names or function values, so there is no way to get to anything but the script's own
// variables and the functions given to it.  Loops and calls are counted, so a script can't
// hang the page either.

export class ScriptError extends Error {
    constructor(message: string, readonly line: number = 0) { super(message); }
}

// what a script can call besides its own functions and the ones for numbers
export interface ScriptHost {
    // the names of the functions, with the fewest and the most arguments they take
    functions: Record<string, [number, number]>;
    // names that can be read but not set, like time, which are asked for each time they're used
    variables: string[];
    // names with a fixed value, like the pins
    constants: Record<string, number>;
}

export type ScriptFunctions = Record<string, (...args: number[]) => any>;

export interface ScriptInstance {
    // run the script's step() function
    step(): void;
    // the script's variables, and putting them back
    save(): ScriptValue[];
    restore(values: ScriptValue[]): void;
}

export type ScriptValue = number | boolean | number[] | null;

export interface CompiledScript {
    // run the script from the start, which gives its variables their first values.  The values of
    // the host's variables are read from the array, in their order, whenever they're used
    start(functions: ScriptFunctions, variables: number[]): ScriptInstance;
}

// how many times a script can go around a loop or call a function in one step
const maxOperations = 100000;
const maxArrayLength = 65536;
const maxScriptLength = 200000;

const mathFunctions: Record<string, [number, number]> = {
    abs: [1, 1], sqrt: [1, 1], exp: [1, 1], log: [1, 1], sin: [1, 1], cos: [1, 1], tan: [1, 1],
    asin: [1, 1], acos: [1, 1], atan: [1, 1], atan2: [2, 2], floor: [1, 1], ceil: [1, 1],
    round: [1, 1], trunc: [1, 1], sign: [1, 1], pow: [2, 2], min: [1, 100], max: [1, 100],
    random: [0, 0],
};

const keywords = new Set(["let", "const", "var", "function", "if", "else", "while", "do", "for",
    "break", "continue", "return", "true", "false"]);

// words JavaScript has a meaning for and we don't, so the error can say so
const unsupported = new Set(["switch", "case", "class", "new", "this", "try", "catch", "throw",
    "import", "export", "typeof", "delete", "in", "of", "instanceof", "null", "undefined", "async",
    "await", "yield", "with", "void", "default", "finally", "super", "enum", "debugger"]);

interface Token { kind: "number" | "name" | "op" | "end"; text: string; line: number; }

const operators = [">>>=", "===", "!==", "**=", "<<=", ">>=", ">>>", "=>", "==", "!=", "<=", ">=", "&&",
    "||", "??", "++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<", ">>", "**", "?.",
    ..."+-*/%<>=!&|^~?:;,.()[]{}"];

function tokenize(text: string): Token[] {
    const tokens: Token[] = [];
    let line = 1;
    let i = 0;
    while (i < text.length) {
        const c = text[i];
        if (c === "\n") { line++; i++; continue; }
        if (/\s/.test(c)) { i++; continue; }
        if (text.startsWith("//", i)) {
            while (i < text.length && text[i] !== "\n") i++;
            continue;
        }
        if (text.startsWith("/*", i)) {
            const end = text.indexOf("*/", i + 2);
            if (end < 0)
                throw new ScriptError("comment without an end", line);
            line += text.substring(i, end).split("\n").length - 1;
            i = end + 2;
            continue;
        }
        const rest = text.substring(i, i + 100);
        const num = /^(0[xX][0-9a-fA-F]+|0[bB][01]+|(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?)/.exec(rest);
        if (num) {
            if (/^[A-Za-z_0-9]/.test(rest.substring(num[0].length)))
                throw new ScriptError("invalid number: " + /^[\w.]+/.exec(rest)![0], line);
            tokens.push({ kind: "number", text: num[0], line });
            i += num[0].length;
            continue;
        }
        const name = /^[A-Za-z_][A-Za-z_0-9]*/.exec(rest);
        if (name) {
            tokens.push({ kind: "name", text: name[0], line });
            i += name[0].length;
            continue;
        }
        const op = operators.find(o => text.startsWith(o, i));
        if (op === undefined)
            throw new ScriptError(/["'`]/.test(c) ? "text can't be used in a script" : "unexpected " + c, line);
        tokens.push({ kind: "op", text: op, line });
        i += op.length;
    }
    tokens.push({ kind: "end", text: "", line });
    return tokens;
}

interface Variable { js: string; constant: boolean; }
interface UserFunction { js: string; params: number; }

const binaryLevels = [["||"], ["&&"], ["|"], ["^"], ["&"], ["===", "!==", "==", "!="],
    ["<", ">", "<=", ">="], ["<<", ">>", ">>>"], ["+", "-"], ["*", "/", "%"]];
const assignments = new Set(["=", "+=", "-=", "*=", "/=", "%=", "**=", "&=", "|=", "^=", "<<=", ">>=", ">>>="]);
const increments = new Set(["++", "--"]);

// parses the script and writes the JavaScript for it in one go
class Compiler {
    private tokens: Token[];
    private pos = 0;
    private scopes: Map<string, Variable>[] = [new Map()];
    private functions = new Map<string, UserFunction>();
    private count = 0;
    private inFunction = false;
    private loops = 0;
    // the script's own variables, outside of any function
    readonly stateVars: Variable[] = [];

    constructor(text: string, private readonly host: ScriptHost) {
        this.tokens = tokenize(text);
    }

    private get token(): Token { return this.tokens[this.pos]; }
    private is(text: string): boolean { return this.token.kind !== "end" && this.token.text === text; }
    private accept(text: string): boolean {
        if (!this.is(text))
            return false;
        this.pos++;
        return true;
    }
    private expect(text: string): void {
        if (!this.accept(text))
            this.fail("expected " + text + this.found());
    }
    private found(): string {
        return this.token.kind === "end" ? " at the end" : " before " + this.token.text;
    }
    private fail(message: string, line = this.token.line): never { throw new ScriptError(message, line); }

    private checkNewName(name: string, line: number): void {
        if (keywords.has(name) || unsupported.has(name) || this.isBuiltIn(name))
            this.fail(name + " can't be used as a name", line);
    }

    private isBuiltIn(name: string): boolean {
        return Object.hasOwn(mathFunctions, name) || Object.hasOwn(this.host.functions, name) ||
            Object.hasOwn(this.host.constants, name) || this.host.variables.includes(name) ||
            name === "PI" || name === "array" || name === "length";
    }

    private newName(): string {
        const t = this.token;
        if (t.kind !== "name")
            this.fail("expected a name" + this.found());
        this.checkNewName(t.text, t.line);
        this.pos++;
        return t.text;
    }

    private declare(name: string, constant: boolean, line: number): Variable {
        const scope = this.scopes[this.scopes.length - 1];
        if (scope.has(name) || (this.scopes.length === 1 && this.functions.has(name)))
            this.fail(name + " is already defined", line);
        const v = { js: "v" + this.count++, constant };
        scope.set(name, v);
        return v;
    }

    private lookup(name: string): Variable | undefined {
        for (let i = this.scopes.length - 1; i >= 0; i--) {
            const v = this.scopes[i].get(name);
            if (v)
                return v;
        }
        return undefined;
    }

    // functions can be called before they're defined, and can use all of the script's variables
    // wherever those are.  So the functions are found first, and written last
    program(): { functions: string; main: string; step: string } {
        const bodies: number[] = [];
        for (let i = 0, depth = 0; i < this.tokens.length; i++) {
            const t = this.tokens[i];
            if (t.text === "{") depth++;
            if (t.text === "}") depth--;
            if (t.text !== "function" || depth !== 0)
                continue;
            this.pos = i + 1;
            const name = this.newName();
            if (this.functions.has(name))
                this.fail(name + " is already defined", t.line);
            this.expect("(");
            let params = 0;
            while (!this.is(")") && this.token.kind !== "end") {
                this.newName();
                params++;
                if (!this.accept(","))
                    break;
            }
            this.functions.set(name, { js: "f" + this.count++, params });
        }
        this.pos = 0;
        let main = "";
        while (this.token.kind !== "end") {
            if (this.is("function")) {
                bodies.push(this.pos);
                this.skipFunction();
            } else
                main += this.statement();
        }
        const step = this.functions.get("step");
        if (step === undefined)
            this.fail("there has to be a function step()", 0);
        if (step.params !== 0)
            this.fail("step() can't have parameters", 0);
        let functions = "";
        for (const p of bodies) {
            this.pos = p;
            functions += this.functionDefinition();
        }
        return { functions, main, step: step.js };
    }

    private skipFunction(): void {
        let depth = 0;
        const line = this.token.line;
        while (true) {
            if (this.token.kind === "end")
                this.fail("function without an end", line);
            if (this.is("{")) depth++;
            if (this.is("}") && --depth === 0) { this.pos++; return; }
            this.pos++;
        }
    }

    private functionDefinition(): string {
        this.expect("function");
        const f = this.functions.get(this.newName())!;
        this.expect("(");
        const scope = new Map<string, Variable>();
        this.scopes.push(scope);
        const params: string[] = [];
        while (!this.is(")")) {
            const line = this.token.line;
            params.push(this.declare(this.newName(), false, line).js);
            if (!this.accept(","))
                break;
        }
        this.expect(")");
        this.inFunction = true;
        const body = this.block();
        this.inFunction = false;
        this.scopes.pop();
        return `function ${f.js}(${params.join(",")}){count();${body}return 0;}\n`;
    }

    private block(): string {
        this.expect("{");
        this.scopes.push(new Map());
        let s = "";
        while (!this.is("}")) {
            if (this.token.kind === "end")
                this.fail("missing }");
            s += this.statement();
        }
        this.pos++;
        this.scopes.pop();
        return `{${s}}`;
    }

    // a statement after if, while, ..., which gets its own scope
    private body(): string {
        if (this.is("{"))
            return this.block();
        if (["let", "const", "var", "function"].some(k => this.is(k)))
            this.fail(this.token.text + " has to be in { } here");
        return `{${this.statement()}}`;
    }

    private loopBody(): string {
        this.loops++;
        const s = this.body();
        this.loops--;
        return `{count();${s}}`;
    }

    // the end of a statement: a semicolon, or a new line
    private endStatement(): void {
        if (this.accept(";") || this.is("}") || this.token.kind === "end")
            return;
        if (this.pos > 0 && this.tokens[this.pos - 1].line < this.token.line)
            return;
        this.fail("expected ;" + this.found());
    }

    private statement(): string {
        const t = this.token;
        if (this.accept(";"))
            return "";
        if (this.is("{"))
            return this.block();
        // the line is kept for errors while running
        const at = `line=${t.line};`;
        if (t.kind === "name") {
            switch (t.text) {
            case "function":
                this.fail("functions can't be inside others");
                break;
            case "let": case "const": case "var": {
                const s = this.declaration();
                this.endStatement();
                return at + s;
            }
            case "if": {
                this.pos++;
                let s = `${at}if(${this.condition()})${this.body()}`;
                if (this.accept("else"))
                    s += "else " + (this.is("if") ? `{${this.statement()}}` : this.body());
                return s;
            }
            case "while":
                this.pos++;
                return `${at}while(${this.condition()})${this.loopBody()}`;
            case "do": {
                this.pos++;
                const s = this.loopBody();
                this.expect("while");
                const c = this.condition();
                this.endStatement();
                return `do${s}while(${c});`;
            }
            case "for": return at + this.forLoop();
            case "break": case "continue":
                if (this.loops === 0)
                    this.fail(t.text + " can only be in a loop");
                this.pos++;
                this.endStatement();
                return t.text + ";";
            case "return": {
                if (!this.inFunction)
                    this.fail("return can only be in a function");
                this.pos++;
                const nothing = this.is(";") || this.is("}") || this.token.line > t.line;
                const s = nothing ? "0" : this.expression();
                this.endStatement();
                return `${at}return ${s};`;
            }
            }
        }
        const s = this.expression();
        this.endStatement();
        return `${at}${s};`;
    }

    private condition(): string {
        this.expect("(");
        const s = this.expression();
        this.expect(")");
        return s;
    }

    private declaration(): string {
        const constant = this.is("const");
        this.pos++;
        let s = "";
        do {
            const line = this.token.line;
            const name = this.newName();
            // the value comes first, so it can't use the variable itself
            let value = "0";
            if (this.accept("="))
                value = this.assignment();
            else if (constant)
                this.fail(name + " needs a value", line);
            const v = this.declare(name, constant, line);
            if (this.scopes.length === 1) {
                // the script's own variables are declared outside, for the functions to use
                this.stateVars.push(v);
                s += `${v.js}=${value};`;
            } else
                s += `let ${v.js}=${value};`;
        } while (this.accept(","));
        return s;
    }

    private forLoop(): string {
        this.pos++;
        this.expect("(");
        this.scopes.push(new Map());
        let init = "";
        if (!this.is(";"))
            init = ["let", "const", "var"].some(k => this.is(k)) ? this.declaration() : this.expression() + ";";
        this.expect(";");
        const cond = this.is(";") ? "true" : this.expression();
        this.expect(";");
        const next = this.is(")") ? "" : this.expression();
        this.expect(")");
        const body = this.loopBody();
        this.scopes.pop();
        return `{${init}for(;${cond};${next})${body}}`;
    }

    private expression(): string {
        let s = this.assignment();
        while (this.accept(","))
            s = `(${s},${this.assignment()})`;
        return s;
    }

    private assignment(): string {
        const t = this.token;
        // a variable or array element, followed by an assignment
        if (t.kind === "name" && !keywords.has(t.text)) {
            const target = this.target(assignments);
            if (target) {
                const op = this.token.text;
                this.pos++;
                const value = this.assignment();
                return target.set(op === "=" ? null : op.slice(0, -1), value);
            }
        }
        const cond = this.binary(0);
        if (!this.accept("?")) {
            if (assignments.has(this.token.text) && this.token.kind === "op")
                this.fail("this can't be assigned to", t.line);
            return cond;
        }
        const a = this.assignment();
        this.expect(":");
        return `(${cond}?${a}:${this.assignment()})`;
    }

    // something that can be changed, if it's followed by one of the given operators.  Leaves the
    // position at the operator
    private target(followedBy: Set<string>): { set(op: string | null, value: string): string } | null {
        const t = this.token;
        const next = this.tokens[this.pos + 1].text;
        if (next === "[") {
            // look for the end of the index first, so that it isn't compiled twice for nothing
            let i = this.pos + 1, depth = 0;
            for (; i < this.tokens.length; i++) {
                if (this.tokens[i].text === "[") depth++;
                if (this.tokens[i].text === "]" && --depth === 0) break;
            }
            if (i >= this.tokens.length - 1 || !followedBy.has(this.tokens[i + 1].text))
                return null;
            const v = this.variable(t);
            this.pos += 2;
            const index = this.expression();
            this.expect("]");
            return { set: (op, value) => `setItem(${v.js},${index},${op ? `"${op}"` : "null"},${value})` };
        }
        if (!followedBy.has(next))
            return null;
        const v = this.variable(t);
        if (v.constant)
            this.fail(t.text + " is constant", t.line);
        this.pos++;
        return { set: (op, value) => op === null ? `(${v.js}=${value})`
            : `(${v.js}=${arithmetic(op, v.js, value)})` };
    }

    private variable(t: Token): Variable {
        const v = this.lookup(t.text);
        if (v)
            return v;
        if (this.isBuiltIn(t.text))
            this.fail(t.text + " can't be changed", t.line);
        this.fail(t.text + " isn't defined", t.line);
    }

    private binary(level: number): string {
        if (level === binaryLevels.length)
            return this.unary();
        let left = this.binary(level + 1);
        while (this.token.kind === "op" && binaryLevels[level].includes(this.token.text)) {
            const op = this.token.text;
            this.pos++;
            const right = this.binary(level + 1);
            if (op === "||" || op === "&&")
                left = `(${left}${op}${right})`;
            else if (op.startsWith("==") || op.startsWith("!="))
                left = `(num(${left})${op[0]}==num(${right}))`;
            else
                left = arithmetic(op, left, right);
        }
        return left;
    }

    private unary(): string {
        const t = this.token;
        if (this.accept("-")) return `(-num(${this.unary()}))`;
        if (this.accept("+")) return `num(${this.unary()})`;
        if (this.accept("~")) return `(~num(${this.unary()}))`;
        if (this.accept("!")) return `(!${this.unary()})`;
        if (this.is("++") || this.is("--")) {
            this.pos++;
            if (this.token.kind !== "name")
                this.fail(t.text + " needs a variable", t.line);
            return this.prefixTarget().set(t.text[0], "1");
        }
        const base = this.postfix();
        if (this.accept("**"))
            return arithmetic("**", base, this.unary());
        return base;
    }

    private prefixTarget() {
        const t = this.token;
        if (this.tokens[this.pos + 1].text === "[") {
            const v = this.variable(t);
            this.pos += 2;
            const index = this.expression();
            this.expect("]");
            return { set: (op: string, value: string) => `setItem(${v.js},${index},"${op}",${value})` };
        }
        const v = this.variable(t);
        if (v.constant)
            this.fail(t.text + " is constant", t.line);
        this.pos++;
        return { set: (op: string, value: string) => `(${v.js}=${arithmetic(op, v.js, value)})` };
    }

    private postfix(): string {
        const t = this.token;
        if (t.kind === "name" && !keywords.has(t.text)) {
            const target = this.target(increments);
            if (target) {
                // the value before the change
                const op = this.token.text[0];
                this.pos++;
                return `(${target.set(op, "1")}${op === "+" ? "-" : "+"}1)`;
            }
        }
        let s = this.primary();
        while (true) {
            if (this.accept("[")) {
                s = `item(${s},${this.expression()})`;
                this.expect("]");
            } else if (this.accept(".")) {
                if (!this.accept("length"))
                    this.fail("only .length can be used here");
                s = `len(${s})`;
            } else
                return s;
        }
    }

    private args(name: string, min: number, max: number): string[] {
        const line = this.token.line;
        this.expect("(");
        const args: string[] = [];
        while (!this.is(")")) {
            args.push(this.assignment());
            if (!this.accept(","))
                break;
        }
        this.expect(")");
        if (args.length < min || args.length > max)
            this.fail(`${name}() needs ${min === max ? min : min + " to " + max} arguments`, line);
        return args;
    }

    private primary(): string {
        const t = this.token;
        this.pos++;
        if (t.kind === "number")
            return "(" + Number(t.text) + ")";
        if (t.text === "(" && t.kind === "op") {
            const s = this.expression();
            this.expect(")");
            return `(${s})`;
        }
        if (t.text === "[" && t.kind === "op") {
            const items: string[] = [];
            while (!this.is("]")) {
                items.push(`num(${this.assignment()})`);
                if (!this.accept(","))
                    break;
            }
            this.expect("]");
            return `[${items.join(",")}]`;
        }
        if (t.kind === "name") {
            if (t.text === "true" || t.text === "false")
                return t.text;
            // Math.abs() is the same as abs()
            if (t.text === "Math" && this.is(".")) {
                this.pos++;
                const m = this.token;
                if (m.text !== "PI" && !Object.hasOwn(mathFunctions, m.text))
                    this.fail("Math." + m.text + " can't be used");
                return this.primary();
            }
            if (unsupported.has(t.text) || keywords.has(t.text))
                this.fail(t.text + " can't be used here", t.line);
            if (this.is("("))
                return this.call(t);
            const v = this.lookup(t.text);
            if (v)
                return v.js;
            if (Object.hasOwn(this.host.constants, t.text))
                return "(" + Number(this.host.constants[t.text]) + ")";
            if (this.host.variables.includes(t.text))
                return `vars[${this.host.variables.indexOf(t.text)}]`;
            if (t.text === "PI")
                return "(" + Math.PI + ")";
            if (this.functions.has(t.text) || this.isBuiltIn(t.text))
                this.fail(t.text + " is a function", t.line);
            this.fail(t.text + " isn't defined", t.line);
        }
        this.pos--;
        this.fail(t.kind === "end" ? "the script ends too early" : "unexpected " + t.text);
    }

    private call(t: Token): string {
        const f = this.functions.get(t.text);
        if (f)
            return `${f.js}(${this.args(t.text, f.params, f.params).join(",")})`;
        const num = (args: string[]) => args.map(a => `num(${a})`).join(",");
        if (Object.hasOwn(mathFunctions, t.text))
            return `math.${t.text}(${num(this.args(t.text, ...mathFunctions[t.text]))})`;
        if (Object.hasOwn(this.host.functions, t.text)) {
            const index = Object.keys(this.host.functions).indexOf(t.text);
            return `host.h${index}(${num(this.args(t.text, ...this.host.functions[t.text]))})`;
        }
        if (t.text === "array")
            return `newArray(${num(this.args("array", 1, 2))})`;
        this.fail(t.text + "() isn't defined", t.line);
    }
}

function arithmetic(op: string, a: string, b: string): string {
    return `(num(${a})${op}num(${b}))`;
}

// how many more operations the script that's running can do
let operationsLeft = 0;

function count(): void {
    if (--operationsLeft < 0)
        throw new ScriptError("the script takes too long (does it have an endless loop?)");
}

function num(x: unknown): number {
    if (typeof x === "number")
        return x;
    if (typeof x === "boolean")
        return x ? 1 : 0;
    throw new ScriptError("an array can't be used as a number");
}

function checkIndex(a: unknown, index: unknown): number {
    if (!Array.isArray(a))
        throw new ScriptError("[ ] can only be used with an array");
    const i = num(index);
    if (!Number.isInteger(i) || i < 0 || i >= a.length)
        throw new ScriptError(`index ${i} is outside of the array, which has ${a.length} values`);
    return i;
}

const operations: Record<string, (a: number, b: number) => number> = {
    "+": (a, b) => a + b, "-": (a, b) => a - b, "*": (a, b) => a * b, "/": (a, b) => a / b,
    "%": (a, b) => a % b, "**": (a, b) => a ** b, "&": (a, b) => a & b, "|": (a, b) => a | b,
    "^": (a, b) => a ^ b, "<<": (a, b) => a << b, ">>": (a, b) => a >> b, ">>>": (a, b) => a >>> b,
};

// what the compiled scripts use
const runtime = {
    count, num,
    item: (a: any, index: unknown): number => a[checkIndex(a, index)],
    setItem(a: any, index: unknown, op: string | null, value: unknown): number {
        const i = checkIndex(a, index);
        return a[i] = op === null ? num(value) : operations[op](a[i], num(value));
    },
    len(a: unknown): number {
        if (!Array.isArray(a))
            throw new ScriptError(".length can only be used with an array");
        return a.length;
    },
    newArray(length: number, value = 0): number[] {
        if (!Number.isInteger(length) || length < 0 || length > maxArrayLength)
            throw new ScriptError("an array can have up to " + maxArrayLength + " values");
        operationsLeft -= length >> 4;
        count();
        return new Array(length).fill(value);
    },
};

const math = Object.fromEntries(Object.keys(mathFunctions).map(name => [name, (Math as any)[name]]));

function isSavedValue(v: unknown): boolean {
    const isNumber = (x: unknown) => typeof x === "number" || x === null;
    return isNumber(v) || typeof v === "boolean" ||
        (Array.isArray(v) && v.length <= maxArrayLength && v.every(isNumber));
}

// compile a script, or throw a ScriptError
export function compileScript(text: string, host: ScriptHost): CompiledScript {
    if (text.length > maxScriptLength)
        throw new ScriptError("the script is too long");
    const compiler = new Compiler(text, host);
    let program: ReturnType<Compiler["program"]>;
    try {
        program = compiler.program();
    } catch (e) {
        if (e instanceof RangeError)
            throw new ScriptError("too many ( ) or { } inside each other");
        throw e;
    }
    const vars = compiler.stateVars;
    const names = vars.map(v => v.js);
    // (everything in here was written by the compiler, see above)
    const create = new Function("host", "vars", "math", "rt", `"use strict";
const {count,num,item,setItem,len,newArray}=rt;
let line=0;
${names.length ? `let ${names.map(n => n + "=0").join(",")};` : ""}
${program.functions}
return {
main(){${program.main}},
step(){${program.step}();},
line(){return line;},
get(){return [${names.join(",")}];},
set(a){${names.map((n, i) => `${n}=a[${i}];`).join("")}}
};`);

    return {
        start(functions: ScriptFunctions, variables: number[]): ScriptInstance {
            const hostFunctions = Object.fromEntries(Object.keys(host.functions).map((name, i) => ["h" + i, functions[name]]));
            const code = create(hostFunctions, variables, math, runtime);
            const run = (f: () => void) => {
                operationsLeft = maxOperations;
                try {
                    f();
                } catch (e) {
                    if (e instanceof ScriptError)
                        throw new ScriptError(e.message, code.line());
                    if (e instanceof RangeError)
                        throw new ScriptError("too many calls inside each other", code.line());
                    throw e;
                }
            };
            run(code.main);
            return {
                step: () => run(code.step),
                // constants are what the script says, unless they're arrays, whose values can change
                save: () => code.get().map((v: ScriptValue, i: number) => vars[i].constant && !Array.isArray(v) ? null : v),
                restore(values: ScriptValue[]): void {
                    const old = code.get();
                    if (values.length !== old.length || !values.every(isSavedValue))
                        return;
                    // (NaN is saved as null)
                    const load = (v: ScriptValue) => Array.isArray(v) ? v.map(x => x ?? NaN) : v ?? NaN;
                    code.set(old.map((v: ScriptValue, i: number) =>
                        vars[i].constant && !(Array.isArray(v) && Array.isArray(values[i])) ? v : load(values[i])));
                },
            };
        },
    };
}
