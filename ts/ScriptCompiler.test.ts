import { describe, it, expect } from "vitest";
import { compileScript, ScriptError, type ScriptHost } from "./ScriptCompiler";

const host: ScriptHost = {
    functions: { out: [1, 1] },
    variables: ["time"],
    constants: { A: 0, B: 1 },
};

// what the script's step() passes to out(), over some steps
function run(text: string, steps = 1): number[] {
    const values: number[] = [], vars = [0];
    const script = compileScript(text, host).start({ out: x => { values.push(x); return 0; } }, vars);
    for (let i = 0; i < steps; i++) {
        vars[0] = i;
        script.step();
    }
    return values;
}
const evaluate = (expr: string) => run(`function step() { out(${expr}); }`)[0];
const error = (text: string) => {
    try { run(text); } catch (e) {
        expect(e).toBeInstanceOf(ScriptError);
        return `${(e as ScriptError).line}: ${(e as ScriptError).message}`;
    }
    return "no error";
};

describe("scripts", () => {
    it("calculate like JavaScript", () => {
        for (const e of ["1+2*3-4/8", "(1+2)*3", "2**3**2", "-2+5%3", "7>>1|8&12^3", "~5", "-1>>>28", "1<2", "2<=1",
            "3==3&&4!=5", "1===2||!0", "1?2:3?4:5", "0x1f+0b101+1.5e-3+.5", "min(3,1,2)+max(4,5)", "Math.abs(-3)+Math.PI",
            "atan2(1,2)", "true+true", "5-3-1", "10/5/2", "- -3", "1-+2"])
            expect(evaluate(e), e).toBe(Number(new Function("min", "max", "atan2", "return " + e)(Math.min, Math.max, Math.atan2)));
    });

    it("keep their variables between steps", () => {
        expect(run("let n = 0, last = -1;\nfunction step() { n += 2; last = time; out(n * 10 + last); }", 3)).toEqual([20, 41, 62]);
    });

    it("have loops, conditions and functions, which can be defined later", () => {
        expect(run(`
            const n = 5
            function step() {
                let sum = 0
                for (let i = 0; i < n; i++) { if (i == 3) continue; sum += square(i) }
                out(sum)
                let j = 0
                while (true) { if (++j >= 7) break }
                out(j)
                do j--; while (j > 2)
                out(j)
                if (sum > 100) out(1); else if (sum > 10) out(2); else out(3)
                out(fact(5))
            }
            function square(x) { return x * x }
            function fact(x) { if (x <= 1) return 1; return x * fact(x - 1) }`)).toEqual([21, 7, 2, 2, 120]);
    });

    it("have arrays of numbers", () => {
        expect(run(`const a = [1, 2, 3], b = array(4, 7);
            function step() {
                a[0] += 5; a[1]++; b[a.length] = a[0] + a[1]--;
                out(a[0]); out(a[1]); out(b[3]); out(b[0]); out(b[a[1]]++); out(b[2]); out(++a[2]);
            }`)).toEqual([6, 2, 9, 7, 7, 8, 4]);
    });

    it("have the value before or after an increment", () => {
        expect(run("let x = 1; function step() { out(x++); out(x); out(--x); out(x -= 3); }")).toEqual([1, 2, 1, -2]);
    });

    it("keep names in { } apart", () => {
        expect(run("let x = 1; function step() { let x = 2; { let x = 3; out(x); } out(x); f(4); } function f(y) { out(x); out(y); }"))
            .toEqual([3, 2, 1, 4]);
    });

    it("can be saved and restored", () => {
        const text = "let n = 0, on = false; const limit = 3, h = [0, 0]; function step() { n++; h[1] = n; on = n > limit; out(n + h[1]); }";
        const values: number[] = [];
        const start = (t: string) => compileScript(t, host).start({ out: x => { values.push(x); return 0; } }, [0]);
        const a = start(text);
        for (let i = 0; i < 4; i++) a.step();
        const saved = JSON.parse(JSON.stringify(a.save()));
        expect(saved).toEqual([4, true, null, [0, 4]]);
        const b = start(text);
        b.restore(saved);
        b.step();
        expect(values.pop()).toBe(10);
        // something else's values are left alone
        for (const bad of [[1], [1, 2, 3, "x"], [1, 2, 3, ["x"]], [{}, 1, 1, 1]] as any[]) {
            b.restore(bad);
            expect(b.save()).toEqual([5, true, null, [0, 5]]);
        }
    });

    it("say what's wrong, and where", () => {
        const step = "function step() {}\n";
        expect(error("")).toBe("0: there has to be a function step()");
        expect(error("function step(a) {}")).toBe("0: step() can't have parameters");
        expect(error(step + "\nlet x = ;")).toBe("3: unexpected ;");
        expect(error("function step() {\n  out(y);\n}")).toBe("2: y isn't defined");
        expect(error("function step() {\n  foo();\n}")).toBe("2: foo() isn't defined");
        expect(error("function step() {\n  out(1, 2);\n}")).toBe("2: out() needs 1 arguments");
        expect(error(step + "const c = 1;\nc = 2;")).toBe("3: c is constant");
        expect(error(step + "A = 2;")).toBe("2: A can't be changed");
        expect(error(step + "let time = 2;")).toBe("2: time can't be used as a name");
        expect(error(step + "let x; let x;")).toBe("2: x is already defined");
        expect(error(step + "1 = 2;")).toBe("2: this can't be assigned to");
        expect(error(step + 'let x = "a";')).toBe("2: text can't be used in a script");
        expect(error("function step() {")).toMatch(/function without an end/);
        expect(error(step + "let x = 1 2")).toBe("2: expected ; before 2");
        expect(error("let a = [1];\nfunction step() {\n  out(1);\n  out(a[1]);\n}")).toBe("4: index 1 is outside of the array, which has 1 values");
        expect(error("let a = [1];\nfunction step() { out(a + 1); }")).toBe("2: an array can't be used as a number");
    });

    it("can't hang", () => {
        for (const s of ["function step() { while (true) {} }", "function step() { for (;;); }", "function step() { do {} while (1); }",
            "function step() { for (let i = 0; i < 1e9; i++) array(65536); }"])
            expect(error(s)).toMatch(/takes too long/);
        expect(error("while (1); function step() {}")).toMatch(/takes too long/);
        expect(error("function step() { step(); }")).toMatch(/too many calls|takes too long/);
        expect(error("function step() { array(1e9); }")).toMatch(/up to 65536/);
        expect(error("function step() { out(" + "(".repeat(50000) + "1" + ")".repeat(50000) + "); }")).toMatch(/inside each other/);
        // compiling takes no longer for changes inside each other
        const deep = (n: number): string => n === 0 ? "0" : `a[${deep(n - 1)}]++`;
        expect(run(`const a = [0]; function step() { out(${deep(1)}); }`)).toEqual([0]);
        expect(error(`const a = [0]; function step() { out(${deep(60)}); }`)).toMatch(/outside of the array/);
    });
});

describe("scripts can't get out", () => {
    it("to anything they weren't given", () => {
        for (const name of ["window", "document", "globalThis", "self", "fetch", "eval", "Function", "localStorage", "constructor",
            "arguments", "this", "import", "host", "vars", "rt", "math", "line", "num", "__proto__", "Object", "toString", "hasOwnProperty",
            "v0", "f0", "h0", "location", "undefined", "NaN", "Infinity"]) {
            expect(error(`function step() { out(${name}); }`), name).toMatch(/isn't defined|can't be used/);
            expect(error(`function step() { ${name}(); }`), name).toMatch(/isn't defined|can't be used|unexpected|expected/);
            expect(error(`function step() { ${name} = 1; }`), name).toMatch(/isn't defined|can't be used|unexpected/);
        }
    });

    it("through properties", () => {
        for (const e of ["A.constructor", "[1].constructor", "[1].length.constructor", "Math.constructor", "Math.max.constructor", "abs.constructor",
            "out.constructor", "step.constructor", "(1).toString", "[1]?.at", "`${1}`", "/a/.source", "'a'.length", "\\u0061", "x => x", "function(){}"])
            expect(error(`function step() { out(${e}); }`), e).not.toBe("no error");
        for (const i of ['"constructor"', "[0]", "-1", "1.5", "1e9"])
            expect(error(`const a = [1]; function step() { out(a[${i}]); }`), i).not.toBe("no error");
        expect(error("const a = [1]; function step() { a.length = 5; }")).not.toBe("no error");
        expect(error("function __proto__() {} function step() { __proto__(); }")).toMatch(/no error|can't be used/);
    });

    it("by names that mean something in JavaScript", () => {
        // these are ordinary names here, whatever they'd be outside
        expect(run("let eval_ = 1, window = 2, constructor = 3, v0 = 4, rt = 5, line = 6; function step() { out(window + constructor + v0 + rt + line); }")).toEqual([20]);
        expect(run("let hasOwnProperty = 7; function toString() { return 8; } function step() { out(hasOwnProperty); out(toString()); }")).toEqual([7, 8]);
    });

    it("with comments or line ends that JavaScript sees differently", () => {
        expect(run("function step() { out(1); } // \u2028 out(2); alert(1)\n/* */")).toEqual([1]);
        expect(error("function step() { out(1); <!-- out(2)\n }")).not.toBe("no error");
    });
});
