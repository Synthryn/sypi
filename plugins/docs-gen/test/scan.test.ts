import { expect, it } from "vitest";
import { languageOf, scan } from "../src/scan.ts";

const missing = (language: Parameters<typeof scan>[0], text: string, priv = false) =>
  scan(language, text, priv)
    .filter((sym) => !sym.documented)
    .map((sym) => `${sym.kind} ${sym.name}@${sym.line}`);
const documented = (language: Parameters<typeof scan>[0], text: string) =>
  scan(language, text)
    .filter((sym) => sym.documented)
    .map((sym) => sym.name);

it("knows the language by extension and skips tests and declaration files", () => {
  expect(languageOf("a/b.ts")).toBe("typescript");
  expect(languageOf("a.jsx")).toBe("javascript");
  expect(languageOf("a.py")).toBe("python");
  expect(languageOf("a.go")).toBe("go");
  expect(languageOf("a.rs")).toBe("rust");
  for (const skipped of [
    "a.d.ts",
    "a.test.ts",
    "a.spec.js",
    "a_test.go",
    "test_a.py",
    "conftest.py",
    "a.md",
  ])
    expect(languageOf(skipped)).toBeUndefined();
});

const TS = `/** Adds. */
export function add(a: number, b = 2): number {
  return a + b;
}
export async function load(path: string, { deep }: { deep: boolean }): Promise<string[]> {
  return [];
}
export const plain = 3;
export const arrow = (x: string, ...rest: number[]) => x.length;
/**
 * Documented class.
 */
@Component()
export class Store {}
@Injectable()
export abstract class Base {}
export interface Shape { w: number }
export type Id = string;
export enum Color { Red }
export default function () {}
function hidden() {}
export function over(a: string): void;
export function over(a: number): void;
export function over(a: any): void {}
export { add as sum };
`;

it("finds undocumented TypeScript exports, not private ones, and sees JSDoc above decorators", () => {
  expect(missing("typescript", TS)).toEqual([
    "function load@5",
    "const plain@8",
    "function arrow@9",
    "class Base@16",
    "interface Shape@17",
    "type Id@18",
    "enum Color@19",
    "function default@20",
    "function over@22",
  ]);
  expect(documented("typescript", TS)).toEqual(["add", "Store"]);
});

it("reads TypeScript parameters, return types and decorators' line", () => {
  const syms = scan("typescript", TS);
  const load = syms.find((sym) => sym.name === "load");
  expect(load?.params).toEqual([
    { name: "path", type: "string" },
    { name: "options", type: "{ deep: boolean }" },
  ]);
  expect(load?.returns).toBe("Promise<string[]>");
  expect(syms.find((sym) => sym.name === "arrow")).toMatchObject({
    kind: "function",
    params: [
      { name: "x", type: "string" },
      { name: "rest", type: "number[]" },
    ],
    returns: "",
  });
  expect(syms.find((sym) => sym.name === "add")?.params).toEqual([
    { name: "a", type: "number" },
    { name: "b", type: "" },
  ]);
  const base = syms.find((sym) => sym.name === "Base");
  expect(base).toMatchObject({ line: 16, at: 15 });
});

it("a TypeScript function that returns nothing has no returns, and a multi-line signature parses", () => {
  const syms = scan(
    "typescript",
    "export function go(\n  a: number,\n  b: string,\n): void {\n  console.log(a, b);\n}\nexport function pick<T extends (x: number) => void>(v: T) {\n  return v;\n}\n",
  );
  expect(syms[0]).toMatchObject({ params: [{ name: "a" }, { name: "b" }], returns: null });
  expect(syms[1]).toMatchObject({ params: [{ name: "v", type: "T" }], returns: "" });
});

it("JavaScript uses the same export rules", () => {
  expect(
    missing(
      "javascript",
      "/** ok */\nexport function a() {}\nexport class B {}\nexport const c = () => 1;\n",
    ),
  ).toEqual(["class B@3", "function c@4"]);
});

const PY = `"""Module docstring."""
import os


def public(a, b: int = 2, *args, **kw) -> str:
    """Has docs."""
    return "x"


def bare(self_like, flag: bool):
    if flag:
        return 1


async def fetch(url):
    pass


def _private():
    pass


class Widget(Base):
    """A widget."""

    def __init__(self, size):
        self.size = size

    def draw(self, canvas: Canvas) -> None:
        pass

    def _hide(self):
        pass

    def multi(
        self,
        a,
        b,
    ):
        return a


class Plain:
    x = 1

def one_liner(): return 1

def doc_after_comment():
    # not a docstring
    """Is a docstring."""
    pass
`;

it("finds undocumented public Python functions, classes and methods", () => {
  expect(missing("python", PY)).toEqual([
    "function bare@10",
    "function fetch@15",
    "method draw@29",
    "method multi@35",
    "class Plain@43",
  ]);
  expect(documented("python", PY)).toEqual(["public", "Widget", "doc_after_comment"]);
  expect(missing("python", PY, true)).toContain("function _private@19");
});

it("Python comments go on the line below the signature, in the body's indent, with its parameters", () => {
  const syms = scan("python", PY);
  expect(syms.find((sym) => sym.name === "multi")).toMatchObject({
    at: 40,
    indent: "        ",
    params: [{ name: "a" }, { name: "b" }],
    returns: "",
  });
  expect(syms.find((sym) => sym.name === "draw")).toMatchObject({
    params: [{ name: "canvas", type: "Canvas" }],
    returns: null,
  });
  expect(syms.find((sym) => sym.name === "public")).toMatchObject({
    params: [{ name: "a" }, { name: "b", type: "int" }, { name: "args" }, { name: "kw" }],
    returns: "str",
  });
  expect(syms.find((sym) => sym.name === "bare")?.returns).toBe("");
});

it("a docstring inside a docstring's example is not a declaration", () => {
  const text =
    'def a():\n    """Doc.\n\n    def fake():\n        pass\n    """\n\n\ndef b():\n    pass\n';
  expect(missing("python", text)).toEqual(["function b@9"]);
});

const GO = `// Package demo does things.
package demo

// Add sums.
func Add(a, b int, label string) int { return a + b }

func Sub(a int) int { return a }

func helper() {}

type Server struct {
	Port int
}

// Reader reads.
type Reader interface{ Read() }

type Meta map[string]string

type secret struct{}

func (s *Server) Start(ctx context.Context) error { return nil }

func (s *secret) Hidden() {}

//go:generate stringer
const Limit = 5

var Default = New()

const (
	A = 1
)
`;

it("finds undocumented exported Go declarations, treating //go: directives as no doc", () => {
  expect(missing("go", GO)).toEqual([
    "function Sub@7",
    "struct Server@11",
    "type Meta@18",
    "method Start@22",
    "const Limit@27",
    "var Default@29",
  ]);
  expect(documented("go", GO)).toEqual(["Add", "Reader"]);
  expect(missing("go", GO, true)).toEqual(
    expect.arrayContaining(["function helper@9", "struct secret@20"]),
  );
  expect(scan("go", GO).find((sym) => sym.name === "Add")?.params).toEqual([
    { name: "a", type: "int" },
    { name: "b", type: "int" },
    { name: "label", type: "string" },
  ]);
});

const RS = `//! Crate docs.

/// Adds.
pub fn add(a: i32, b: i32) -> i32 { a + b }

pub fn parse(input: &str, mut limit: usize) -> Result<Vec<u8>, Error> {
    Ok(vec![])
}

#[derive(Debug, Clone)]
pub struct Point {
    pub x: f64,
}

/// Docs above the attribute.
#[derive(Debug)]
pub enum Mode { A }

pub(crate) fn internal() {}

fn private() {}

impl Point {
    pub fn norm(&self) -> f64 { 0.0 }

    /// Documented.
    pub async fn run(self: Box<Self>) {}
}

pub const MAX: usize = 4;
pub trait Shape {}
pub mod util;
`;

it("finds undocumented pub Rust items, looking past attributes for the doc comment", () => {
  expect(missing("rust", RS)).toEqual([
    "function parse@6",
    "struct Point@11",
    "method norm@24",
    "const MAX@30",
    "trait Shape@31",
    "module util@32",
  ]);
  expect(documented("rust", RS)).toEqual(["add", "Mode", "run"]);
  const syms = scan("rust", RS);
  expect(syms.find((sym) => sym.name === "parse")).toMatchObject({
    params: [
      { name: "input", type: "&str" },
      { name: "limit", type: "usize" },
    ],
    returns: "Result<Vec<u8>, Error>",
  });
  expect(syms.find((sym) => sym.name === "Point")).toMatchObject({ line: 11, at: 10 });
  expect(syms.find((sym) => sym.name === "norm")).toMatchObject({
    indent: "    ",
    params: [],
    returns: "f64",
  });
});
