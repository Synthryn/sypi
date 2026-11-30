import { describe, expect, it } from "vitest";
import { run, value } from "./helpers.ts";

describe("the language", () => {
  it("runs variables, functions, closures, destructuring, spread and template strings", async () => {
    expect(
      await value(`
        const make = (n) => { let c = n; return () => ++c; };
        const next = make(5); next();
        const { a, b: [x, , z = 9], ...rest } = { a: 1, b: [2, 3], c: 4, d: 5 };
        function fact(n) { return n <= 1 ? 1 : n * fact(n - 1); }
        return { c: next(), a, x, z, rest, f: fact(6), s: \`\${a}-\${[...'ab'].join('+')}\`, m: Math.max(...[1, 7, 3]) };`),
    ).toEqual({ c: 7, a: 1, x: 2, z: 9, rest: { c: 4, d: 5 }, f: 720, s: "1-a+b", m: 7 });
  });

  it("runs control flow: loops, switch, break/continue, try/catch/finally and per-pass loop variables", async () => {
    expect(
      await value(`
        const out = []; const fns = [];
        for (let i = 0; i < 6; i++) { if (i === 1) continue; if (i === 5) break; fns.push(() => i); out.push(i); }
        let k = 0; do { k += 2; } while (k < 5);
        const kind = (v) => { switch (v) { case 1: return 'one'; case 2: case 3: return 'few'; default: return 'many'; } };
        let log = ''; try { try { throw new Error('boom'); } finally { log += 'f'; } } catch (e) { log += e.message; }
        const keys = []; for (const key in { p: 1, q: 2 }) keys.push(key);
        for (const [i, v] of ['a', 'b'].entries()) keys.push(i + v);
        return { out, closures: fns.map((f) => f()), k, kinds: [1, 3, 9].map(kind), log, keys };`),
    ).toEqual({
      out: [0, 2, 3, 4],
      closures: [0, 2, 3, 4],
      k: 6,
      kinds: ["one", "few", "many"],
      log: "fboom",
      keys: ["p", "q", "0a", "1b"],
    });
  });

  it("covers the Array, String, Object, Math, JSON, Date, RegExp, Map and Set helpers", async () => {
    expect(
      await value(`
        const people = [{ n: 'b', a: 30 }, { n: 'a', a: 20 }, { n: 'c', a: 30 }];
        const byAge = people.reduce((m, p) => { (m[p.a] ??= []).push(p.n); return m; }, {});
        const m = new Map([['x', 1]]); m.set('y', 2); const s = new Set([1, 2, 2, 3]);
        return {
          sorted: people.toSorted((p, q) => p.a - q.a || p.n.localeCompare(q.n)).map((p) => p.n),
          byAge, any: people.some((p) => p.a > 25), all: people.every((p) => p.a > 25),
          found: people.find((p) => p.a === 20).n, flat: [[1], [2, [3]]].flat(2), idx: [5, 6].indexOf(6),
          str: 'Hello, World'.replace(/o/g, '0').toUpperCase().split(', '), pad: '7'.padStart(3, '0'),
          rx: /(\\d+)-(\\d+)/.exec('10-20').slice(1), matches: 'a1b22'.match(/\\d+/g),
          obj: Object.entries({ q: 1 }).map(([k, v]) => k + v), from: Object.fromEntries([['k', 2]]),
          json: JSON.parse(JSON.stringify({ a: [1, { b: null }] })), maps: [...m.keys(), m.size, s.size, [...s].length],
          num: [Math.round(2.5), Math.floor(-1.5), (3.14159).toFixed(2), Number('42'), parseInt('7px'), Number.isInteger(2.0)],
          date: new Date('2024-02-29T12:00:00Z').toISOString(), time: new Date(0).getTime(), ok: Array.isArray([]) };`),
    ).toMatchObject({
      sorted: ["a", "b", "c"],
      byAge: { 20: ["a"], 30: ["b", "c"] },
      any: true,
      all: false,
      found: "a",
      flat: [1, 2, 3],
      idx: 1,
      str: ["HELL0", "W0RLD"],
      pad: "007",
      rx: ["10", "20"],
      matches: ["1", "22"],
      obj: ["q1"],
      from: { k: 2 },
      json: { a: [1, { b: null }] },
      maps: ["x", "y", 2, 3, 3],
      num: [3, -2, "3.14", 42, 7, true],
      date: "2024-02-29T12:00:00.000Z",
      time: 0,
      ok: true,
    });
  });

  it("supports promises: await, then/catch/finally, Promise.all/allSettled/race/any and new Promise", async () => {
    expect(
      await value(`
        const slow = async (n) => n * 2;
        const [a, b] = await Promise.all([slow(1), slow(2)]);
        const settled = await Promise.allSettled([slow(3), Promise.reject(new Error('no'))]);
        const chained = await slow(4).then((v) => v + 1).catch(() => -1).finally(() => 0);
        const raced = await Promise.race([slow(5), new Promise(() => {})]);
        const manual = await new Promise((resolve) => resolve('done'));
        const any = await Promise.any([Promise.reject(1), slow(6)]);
        let caught; try { await Promise.reject({ code: 7 }); } catch (e) { caught = e.code; }
        return { a, b, settled: settled.map((r) => r.status), reason: settled[1].reason.message, chained, raced, manual, any, caught };`),
    ).toEqual({
      a: 2,
      b: 4,
      settled: ["fulfilled", "rejected"],
      reason: "no",
      chained: 9,
      raced: 10,
      manual: "done",
      any: 12,
      caught: 7,
    });
  });

  it("returns console output as logs and treats a missing return as null", async () => {
    const outcome = await run(`console.log('hi', { a: 1 }); console.warn('careful');`);
    expect(outcome).toMatchObject({ ok: true, result: "null", logs: ['hi {"a":1}', "careful"] });
  });

  it("crosses the boundary as JSON: dates are text, undefined drops out, functions are refused", async () => {
    expect(
      await value(`return { d: new Date(0), u: undefined, n: NaN, l: [undefined, new Map()] }`),
    ).toEqual({ d: "1970-01-01T00:00:00.000Z", n: null, l: [null, {}] });
    expect((await run(`return { f: () => 1 }`)).diagnostics[0]).toMatchObject({
      kind: "invalid-output",
      message: expect.stringContaining("function"),
    });
    expect((await run(`return tools.echo`)).diagnostics[0]?.kind).toBe("invalid-output");
    expect((await run(`return Promise.resolve(1)`)).diagnostics[0]?.kind).toBe("invalid-output");
  });
});
