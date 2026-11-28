import { describe, expect, it } from "vitest";
import { functionsOf } from "../src/functions.ts";
import type { Kind } from "../src/languages.ts";
import { lex } from "../src/lex.ts";

/** Function name to complexity, in source order. */
const measure = (text: string, kind: Kind) =>
  Object.fromEntries(functionsOf(lex(text, kind), kind).map((fn) => [fn.name, fn.complexity]));

describe("TypeScript and JavaScript", () => {
  const source = `export function simple(a: number) {
  return a;
}
function branchy(a: number, b: string): number {
  if (a > 0 && b) {
    for (const x of [1]) {
      console.log(x ? 1 : 2);
    }
  }
  switch (a) { case 1: break; case 2: break; default: break; }
  try { run(); } catch (e) { fail(e); }
  return a || 0;
}
class K {
  constructor(private v: number) {}
  method(x?: number): string {
    if (x) { return "a?b || c"; }
    while (x) { x -= 1; }
    return \`t \${x && 1}\`;
  }
}
const arrow = (n: number): number => {
  if (n) return 1;
  return [1].map((m) => { if (m) { return 2; } return 3; }).length;
};
const pattern = /a||b[/]if/;
const later = async function (q) { return q ?? 0; };
function typed(a: number): { ok: boolean } {
  return a > 1 ? { ok: true } : { ok: false };
}
`;
  it("counts decision points per named function and leaves strings, templates and regexes out", () => {
    expect(measure(source, "js")).toEqual({
      simple: 1,
      branchy: 9,
      constructor: 1,
      method: 3,
      arrow: 3,
      typed: 2,
    });
  });

  it("reports where a function starts and ends", () => {
    const fns = functionsOf(lex(source, "js"), "js");
    expect(fns.find((fn) => fn.name === "simple")).toMatchObject({ line: 1, end: 3 });
    expect(fns.find((fn) => fn.name === "branchy")).toMatchObject({ line: 4, end: 13 });
  });

  it("does not take calls, control statements or interface members for functions", () => {
    const text = `interface I { run(a: number): void; }
if (x) { go(1); }
foo(1)
while (y) { z(); }
const total = items.map((i) => { return i; });
`;
    expect(measure(text, "js")).toEqual({});
  });
});

describe("Python", () => {
  const source = `def simple(a):
    return a

class K:
    async def run(self, items):
        """doc with if and or"""
        for x in items:
            if x and x > 1:
                yield x
            elif x:
                continue
        try:
            pass
        except ValueError:
            pass
        return [y for y in items if y]

    def short(self): return 1 if self else 2

    def outer(self):
        def inner(z):
            return z or 1
        return inner(self) and 3
x = lambda q: q if q else 0
`;
  it("counts branches, boolean operators and comprehensions, nested functions apart", () => {
    expect(measure(source, "py")).toEqual({ simple: 1, run: 8, short: 2, outer: 2, inner: 2 });
  });

  it("ends a function at the next line indented no deeper than its def", () => {
    const fns = functionsOf(lex(source, "py"), "py");
    expect(fns.find((fn) => fn.name === "run")).toMatchObject({ line: 5, end: 16 });
    expect(fns.find((fn) => fn.name === "short")).toMatchObject({ line: 18, end: 18 });
  });
});

describe("Go", () => {
  const source = `package main

func Add(a, b int) int { return a + b }
func (s *Server) Handle(r *Req) (int, error) {
	if r == nil || r.Bad {
		return 0, errors.New("x")
	}
	for i := 0; i < 3; i++ {
		switch i {
		case 1:
		case 2, 3:
		default:
		}
	}
	go func() { if ok { run() } }()
	return 1, nil
}
func Gen[T any](v T) T { return v }
var handler func(int) int
`;
  it("counts if, for, case and boolean operators, with function literals inside their parent", () => {
    expect(measure(source, "go")).toEqual({ Add: 1, Handle: 7, Gen: 1 });
  });
});

describe("Rust", () => {
  const source = `fn plain() -> i32 { 1 }
pub fn pick<T: Copy>(v: &[T], n: usize) -> Option<T> where T: Copy {
    if n > 3 && !v.is_empty() {
        return None;
    }
    let f = |x: i32| x + 1;
    let g = || 5;
    for i in 0..n { if i == 1 { continue; } }
    match n { 0 => Some(v[0]), 1 | 2 => None, _ => None }
    let c = 'a'; let s = "if && ||"; let l: &'static str = r#"if "x" ||"#;
    fn inner() -> bool { true || false }
    v.get(0).copied()?
}
impl Foo for Bar { fn m(&self) {} }
trait T { fn declared(&self); }
`;
  it("counts if, loops, match arms and boolean operators, but not closures, strings or ?", () => {
    expect(measure(source, "rs")).toEqual({ plain: 1, pick: 8, inner: 2, m: 1 });
  });
});
