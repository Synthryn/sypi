import { expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { lint } from "../src/lint.ts";
import { readSpec } from "../src/normalize.ts";
import { fixture } from "./helpers.ts";

const read = (name: string, text = fixture(name)) =>
  readSpec(text, { name, path: name, origin: "", untagged: "untagged" });
const brief = (name: string, ignore: string[] = []) =>
  lint(read(name), ignore).map((issue) => `${issue.severity} ${issue.code} ${issue.where}`);

it("finds each kind of problem in the petstore and nothing else", () => {
  expect(brief("petstore.yaml").toSorted((a, b) => a.localeCompare(b))).toEqual([
    "error duplicate-operation-id GET /owners/{ownerId}",
    "error no-responses GET /ping",
    "error undeclared-path-param GET /owners/{ownerId}",
    "error unresolved-ref components.schemas.Orphan.properties.x",
    "warning missing-operation-id DELETE /pets/{petId}",
    "warning missing-operation-id GET /health",
    "warning unused-schema components/schemas/Orphan",
  ]);
});

it("a clean document, a Swagger 2 one and a type list in 3.1 raise nothing", () => {
  expect(brief("clean.json")).toEqual([]);
  expect(brief("legacy.json")).toEqual([]);
});

it("a schema only another unused schema uses is unused too, and a discriminator mapping counts as use", () => {
  const text = JSON.stringify({
    openapi: "3.0.0",
    info: { title: "t", version: "1" },
    paths: {
      "/a": {
        get: {
          operationId: "a",
          responses: {
            "200": {
              description: "ok",
              content: { "application/json": { schema: { $ref: "#/components/schemas/Base" } } },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        Base: {
          type: "object",
          discriminator: { propertyName: "kind", mapping: { cat: "#/components/schemas/Cat" } },
        },
        Cat: { type: "object" },
        Lonely: { $ref: "#/components/schemas/Leaf" },
        Leaf: { type: "object" },
      },
    },
  });
  const issues = lint(read("t.json", text)).filter((issue) => issue.code === "unused-schema");
  expect(issues.map((issue) => issue.message)).toEqual([
    "schema Lonely is never referenced",
    "schema Leaf is never referenced",
  ]);
});

it("a reference into another document is a warning, not an unresolved reference", () => {
  const text = JSON.stringify({
    swagger: "2.0",
    info: { title: "t", version: "1" },
    paths: {
      "/a": {
        get: {
          operationId: "a",
          responses: { "200": { description: "ok", schema: { $ref: "common.yaml#/Thing" } } },
        },
      },
    },
  });
  expect(lint(read("t.json", text)).map((issue) => `${issue.severity} ${issue.code}`)).toEqual([
    "warning external-ref",
  ]);
});

it("the lintIgnore setting silences the rules it names", () => {
  const ignore = configuration({
    lintIgnore: ["missing-operation-id", "unused-schema"],
  }).lintIgnore;
  const left = brief("petstore.yaml", [...ignore]).map((line) => line.split(" ")[1]);
  expect(left).not.toContain("missing-operation-id");
  expect(left).not.toContain("unused-schema");
  expect(left).toContain("duplicate-operation-id");
  expect(() => configuration({ lintIgnore: ["not-a-rule"] })).toThrow(/names rules/u);
});
