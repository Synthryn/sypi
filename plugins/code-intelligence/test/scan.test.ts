import { expect, it } from "vitest";
import { DEFAULT_LIMITS, limitsOf } from "../src/limits.ts";
import { scanSymbols } from "../src/scan.ts";

const rows = (language: string, text: string) =>
  scanSymbols(language, text).map(
    (s) => `${String(s.line)} ${"  ".repeat(s.depth)}${s.kind} ${s.name}`,
  );

it("reads Python classes, methods and functions, skipping nested ones and strings", () => {
  const text = [
    "import os",
    "MAX_SIZE: int = 3",
    "def top(a, b=lambda: 1) -> dict[str, int]:",
    '    """def not_real(): pass"""',
    "    def inner(): pass",
    "    return {}",
    "",
    "@decorator",
    "class Box(Base):",
    "    # def commented(self): pass",
    "    def __init__(self,",
    "                 size: int):",
    "        self.size = size",
    "    async def _load(self): ...",
    "    class Meta:",
    "        def deep(self): pass",
    "x = 1",
  ].join("\n");
  expect(rows("python", text)).toEqual([
    "2 const MAX_SIZE",
    "3 function top",
    "9 class Box",
    "11   method __init__",
    "14   method _load",
    "15   class Meta",
    "16     method deep",
  ]);
  const found = scanSymbols("python", text);
  expect(found[1]?.signature).toBe("def top(a, b=lambda: 1) -> dict[str, int]");
  expect(found[3]?.signature).toBe("def __init__(self, size: int)");
  expect(found.find((s) => s.name === "_load")?.exported).toBe(false);
  expect(found.find((s) => s.name === "__init__")?.exported).toBe(true);
});

it("reads Go functions, methods, types, members and grouped declarations", () => {
  const text = [
    "package main",
    "// func Fake() {}",
    "const Pi = 3",
    "const (",
    "\tA = iota",
    "\tb",
    ")",
    "type Server struct {",
    "\tAddr string",
    "\tport, id int",
    "}",
    "type Reader interface {",
    "\tRead(p []byte) (int, error)",
    "}",
    "type ID int",
    "func New(addr string) *Server {",
    "\tx := func() {}",
    "\treturn nil",
    "}",
    "func (s *Server) Start() error {",
    "\ts := `func Raw() {`",
    "\treturn nil",
    "}",
  ].join("\n");
  expect(rows("go", text)).toEqual([
    "3 const Pi",
    "5 const A",
    "6 const b",
    "8 struct Server",
    "9   property Addr",
    "10   property port",
    "10   property id",
    "12 interface Reader",
    "13   method Read",
    "15 type ID",
    "16 function New",
    "20 method Start",
  ]);
  const found = scanSymbols("go", text);
  expect(found.find((s) => s.name === "Start")?.signature).toBe("func (s *Server) Start() error");
  expect(found.find((s) => s.name === "port")?.exported).toBe(false);
  expect(found.find((s) => s.name === "Addr")?.exported).toBe(true);
});

it("reads Rust items, impl members, enum variants and ignores lifetimes, chars and raw strings", () => {
  const text = [
    "use std::fmt;",
    "pub struct Point<'a> {",
    "    pub x: &'a str,",
    "    y: i32,",
    "}",
    "pub enum Shape {",
    "    Circle(f64),",
    "    Square { side: f64 },",
    "    Empty,",
    "}",
    "impl<'a> Point<'a> {",
    "    pub fn new(x: &'a str) -> Self {",
    "        let c = '{'; let s = r#\"fn fake() {\"#;",
    "        fn helper() {}",
    "        Point { x, y: 0 }",
    "    }",
    "    const ORIGIN: i32 = 0;",
    "}",
    "pub trait Draw {",
    "    fn draw(&self);",
    "}",
    "pub async fn run<T>(t: T) where T: Send {}",
    "mod inner {",
    "    pub fn nested() {}",
    "}",
    "macro_rules! twice { () => {}; }",
  ].join("\n");
  expect(rows("rust", text)).toEqual([
    "2 struct Point",
    "3   property x",
    "4   property y",
    "6 enum Shape",
    "7   variant Circle",
    "8   variant Square",
    "9   variant Empty",
    "11 impl <'a> Point<'a>",
    "12   method new",
    "17   const ORIGIN",
    "19 trait Draw",
    "20   method draw",
    "22 function run",
    "23 mod inner",
    "24   function nested",
    "26 macro twice",
  ]);
  const found = scanSymbols("rust", text);
  expect(found.find((s) => s.name === "run")?.signature).toBe(
    "pub async fn run<T>(t: T) where T: Send",
  );
  expect(found.find((s) => s.name === "y")?.exported).toBe(false);
});

it("reads Java types, constructors, methods, fields and enum constants", () => {
  const text = [
    "package app;",
    "import java.util.List;",
    "@Entity",
    "public class Account<T> extends Base implements Comparable<Account<T>> {",
    '    private final String id = "a(b)";',
    "    private static int count, other;",
    "    public Account(String id) { this.id = id; }",
    "    @Override",
    "    public <R> List<R> map(",
    "            Function<T, R> f) throws IOException {",
    "        int local = compute(1);",
    "        return null;",
    "    }",
    "    static class Node {",
    "        int value;",
    "    }",
    "    enum Color {",
    "        RED,",
    "        GREEN(1);",
    "        Color() {}",
    "    }",
    "}",
    "interface Shape {",
    "    double area();",
    "}",
    "record Pair(int a, int b) {",
    "    Pair { }",
    "}",
  ].join("\n");
  expect(rows("java", text)).toEqual([
    "4 class Account",
    "5   property id",
    "6   property count",
    "7   constructor Account",
    "9   method map",
    "14   class Node",
    "15     property value",
    "17   enum Color",
    "18     constant RED",
    "19     constant GREEN",
    "20     constructor Color",
    "23 interface Shape",
    "24   method area",
    "26 record Pair",
    "27   constructor Pair",
  ]);
  const found = scanSymbols("java", text);
  expect(found.find((s) => s.name === "map")?.signature).toBe(
    "public <R> List<R> map( Function<T, R> f) throws IOException",
  );
  expect(found.find((s) => s.name === "id")?.exported).toBe(false);
  expect(found.find((s) => s.name === "area")?.exported).toBe(true);
});

it("reads C functions, prototypes, types, variables and macros, ignoring braces in macros and strings", () => {
  const text = [
    "#include <stdio.h>",
    "#define MAX 10",
    "#define BLOCK(x) \\",
    "  { x; }",
    "typedef struct {",
    "  int x;",
    "} Point;",
    "struct node { struct node *next; };",
    "enum color { RED, GREEN };",
    "typedef int (*handler)(int);",
    "static int counter = 0;",
    'const char *names[] = { "}", "{" };',
    "int add(int a, int b);",
    "static unsigned long",
    "hash(const char *s)",
    "{",
    "  if (s) { return 1; }",
    "  return 0;",
    "}",
    'int main(void) { printf("{"); return 0; }',
  ].join("\n");
  expect(rows("c", text)).toEqual([
    "2 macro MAX",
    "3 macro BLOCK",
    "5 struct Point",
    "8 struct node",
    "9 enum color",
    "10 typedef handler",
    "11 variable counter",
    "12 variable names",
    "13 prototype add",
    "14 function hash",
    "20 function main",
  ]);
  const found = scanSymbols("c", text);
  expect(found.find((s) => s.name === "hash")?.signature).toBe(
    "static unsigned long hash(const char *s)",
  );
  expect(found.find((s) => s.name === "hash")?.exported).toBe(false);
  expect(found.find((s) => s.name === "add")?.exported).toBe(true);
});

it("outlineLanguages narrows the languages and names unknown ones", () => {
  expect(DEFAULT_LIMITS.outlineLanguages).toEqual(
    expect.arrayContaining(["typescript", "javascript", "python", "go", "rust", "java", "c"]),
  );
  expect(limitsOf({ outlineLanguages: " Python, go " }).outlineLanguages).toEqual(["python", "go"]);
  expect(() => limitsOf({ outlineLanguages: "python,cobol" })).toThrow('unknown language "cobol"');
});
