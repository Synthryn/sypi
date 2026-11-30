import { describe, expect, it } from "vitest";
import { kinds, run, value } from "./helpers.ts";

/** Every program here tries to reach the host; none may, and each says why before or as it runs. */
describe("confinement", () => {
  const refused: [string, string][] = [
    ["constructor chain", `return [].map.constructor("return process")()`],
    ["constructor via computed key", `const k = "con" + "structor"; return ({})[k]`],
    ["__proto__ read", `return ({}).__proto__`],
    ["__proto__ write", `const o = {}; o["__proto__"] = { polluted: 1 }; return o`],
    ["__proto__ in a literal", `return { __proto__: { polluted: 1 } }`],
    ["prototype mutation", `Array.prototype.polluted = 1`],
    ["Object.prototype", `Object.prototype.x = 1`],
    ["getPrototypeOf", `return Object.getPrototypeOf({})`],
    ["defineProperty", `Object.defineProperty({}, "x", { get() { return 1 } })`],
    ["eval", `eval("1")`],
    ["Function constructor", `return new Function("return 1")()`],
    ["globalThis", `return globalThis.process`],
    ["process", `return process.env`],
    ["require", `return require("fs")`],
    ["import()", `return await import("node:fs")`],
    ["import declaration", `import fs from "node:fs"`],
    ["timers", `setTimeout(() => 1, 0)`],
    ["fetch", `return await fetch("http://example.com")`],
    ["class", `class A { }`],
    ["this", `return (function () { return this })()`],
    ["generator", `function* g() { yield 1 }`],
    ["with", `with ({}) { }`],
    ["label", `a: for (;;) { break a }`],
    ["getter in literal", `return { get x() { return 1 } }`],
    ["tagged template", "return String.raw`a`"],
    ["delete", `const o = { a: 1 }; delete o.a`],
    ["var", `var x = 1`],
    ["instanceof", `return [] instanceof Array`],
    ["Symbol", `return Symbol("x")`],
    ["Reflect", `return Reflect.ownKeys({})`],
    ["Proxy", `return new Proxy({}, {})`],
    ["BigInt literal", `return 10n`],
    ["constructor of a function", `return (() => 1).constructor`],
    ["constructor of a string", `return "a".constructor`],
    ["tool object prototype", `return tools.constructor`],
  ];
  it.each(refused)("refuses %s", async (_name, code) => {
    const outcome = await run(code);
    expect(outcome.ok).toBe(false);
    expect(outcome.diagnostics[0]?.kind).toMatch(/^(unsupported-syntax|parse|execution-failure)$/u);
    // Nothing may have been called on the way.
    expect(outcome.calls).toEqual([]);
  });

  it("gives refused syntax a position and a hint", async () => {
    const outcome = await run(`const a = 1;\nclass Box {}`);
    expect(outcome.diagnostics[0]).toMatchObject({
      kind: "unsupported-syntax",
      line: 2,
      hint: expect.stringContaining("classes"),
    });
  });

  it("keeps assigned data in the program: no prototype to pollute, objects start empty", async () => {
    expect(
      await value(
        `const a = {}; a.x = 1; const b = {}; return [b.x, Object.keys(b), 'toString' in b, 'x' in a]`,
      ),
    ).toEqual([null, [], false, true]);
    expect(
      await value(
        `const o = JSON.parse('{"__proto__":{"p":1},"k":2}'); return [o.k, Object.keys(o)]`,
      ),
    ).toEqual([2, ["k"]]);
  });

  it("cannot make a tool call leak authority: calling a non-function and unknown tools are faults, not escapes", async () => {
    expect(await kinds(`await tools.echo.constructor("x")`)).toEqual(["unsupported-syntax"]);
    expect(await kinds(`const f = tools.echo; return await f.call(null, { value: 1 })`)).toEqual([
      "execution-failure",
    ]);
  });

  it("makes host errors catchable data, never host objects", async () => {
    expect(
      await value(
        `try { null.x } catch (e) { return [e.name, typeof e.stack, e.message.includes('null')] }`,
      ),
    ).toEqual(["TypeError", "undefined", true]);
    expect(await value(`try { ({}).f() } catch (e) { return e.message }`)).toBe(
      "value.f is not a function",
    );
  });

  it("does not let a program stop the interpreter's own limits from applying with try/catch", async () => {
    const outcome = await run(
      `try { let s = 'x'; while (true) s = s + s } catch (e) { return 'swallowed' }`,
    );
    expect(outcome.diagnostics[0]?.kind).toBe("limit");
  });

  it("stops runaway recursion with a catchable range error", async () => {
    expect(await value(`const f = () => f(); try { f() } catch (e) { return e.name }`)).toBe(
      "RangeError",
    );
  });
});
