import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, afterAll } from "vitest";
import { UsageError } from "../../../../apps/sypi/src/cli/usage.ts";
import { parseHeadless } from "../../../../apps/sypi/src/headless/args.ts";
import { checkAnswer, loadOutputSchema } from "../../../../apps/sypi/src/headless/output-schema.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const dir = mkdtempSync(join(tmpdir(), "sypi-schema-"));
temporaryRoots.push(dir);
const schema = {
  type: "object",
  required: ["name", "count"],
  properties: {
    name: { type: "string", minLength: 1 },
    count: { type: "integer", minimum: 0 },
    tags: { type: "array", items: { enum: ["a", "b"] } },
  },
  additionalProperties: false,
};
writeFileSync(join(dir, "s.json"), JSON.stringify(schema));
const strict = loadOutputSchema("s.json", dir);

it("accepts a matching answer, bare or in a json fence", () => {
  expect(checkAnswer(strict, '{"name":"x","count":2,"tags":["a"]}')).toEqual([]);
  expect(checkAnswer(strict, '```json\n{"name":"x","count":2}\n```')).toEqual([]);
});

it("names each way the answer breaks the schema", () => {
  expect(checkAnswer(strict, "not json")).toEqual(["the final answer is not JSON"]);
  expect(checkAnswer(strict, '{"name":"","count":1.5,"tags":["z"],"extra":1}')).toEqual([
    "$.name: shorter than 1",
    "$.count: expected integer, got number",
    '$.tags[0]: must be one of ["a","b"]',
    "$: unexpected extra",
  ]);
  expect(checkAnswer(strict, "{}")).toEqual(["$: missing name", "$: missing count"]);
});

it("reads strict (default) or lenient after the file name, and refuses what it cannot check", () => {
  expect(strict.strict).toBe(true);
  expect(loadOutputSchema("s.json:lenient", dir).strict).toBe(false);
  expect(loadOutputSchema("s.json:strict", dir).strict).toBe(true);
  writeFileSync(join(dir, "ref.json"), '{"$ref":"#/x"}');
  expect(() => loadOutputSchema("ref.json", dir)).toThrow(UsageError);
  expect(() => loadOutputSchema("missing.json", dir)).toThrow(UsageError);
});

const load = (body: unknown) => {
  writeFileSync(join(dir, "k.json"), JSON.stringify(body));
  return () => loadOutputSchema("k.json", dir);
};

it("refuses by name every keyword it does not check, at any depth", () => {
  for (const key of [
    "multipleOf",
    "prefixItems",
    "minProperties",
    "maxProperties",
    "propertyNames",
    "dependentRequired",
    "format",
    "minimun",
  ]) {
    const message = `the keyword ${key} is not supported`;
    expect(load({ [key]: 1 })).toThrow(message);
    expect(load({ properties: { a: { anyOf: [{ items: { [key]: 1 } }] } } })).toThrow(message);
  }
  expect(load({ items: [{ type: "string" }] })).toThrow("items");
  expect(load({ pattern: String.raw`^\d{3}\-\d{4}$` })).toThrow("pattern");
  expect(load({ properties: { a: false } })).toThrow("properties");
});

it("refuses a boolean branch before the run instead of failing on the answer", () => {
  for (const key of ["anyOf", "oneOf", "allOf"])
    expect(load({ [key]: [true] })).toThrow(`${key} with true`);
  expect(load({ items: true, properties: { a: true } })).not.toThrow();
});

it("is a flag of the command line", () => {
  const options = parseHeadless(["--print", "--output-schema", "s.json", "--workspace", dir], {});
  expect(options.outputSchema).toEqual({ schema, strict: true });
});

it("allows annotations, and reads no keywords out of names or values", () => {
  const annotated = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "urn:x",
    $comment: "c",
    title: "t",
    description: "d",
    examples: [{ multipleOf: 2 }],
    default: { not: 1 },
    additionalProperties: false,
    properties: { multipleOf: { const: { format: 1 } }, b: { enum: [{ $ref: 1 }] } },
  };
  expect(load(annotated)).not.toThrow();
});
