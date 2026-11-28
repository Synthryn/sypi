import { expect, it } from "vitest";
import { readSpec } from "../src/normalize.ts";
import { briefType, describeType, exampleOf } from "../src/schema.ts";
import { Refusal } from "../src/spec.ts";
import { fixture } from "./helpers.ts";

const info = (name: string) => ({ name, path: name, origin: "", untagged: "untagged" });
const petstore = () => readSpec(fixture("petstore.yaml"), info("petstore.yaml"));
const legacy = () => readSpec(fixture("legacy.json"), info("legacy.json"));
const op = (spec: ReturnType<typeof petstore>, key: string) => {
  const found = spec.operations.find((item) => item.key === key);
  if (!found) throw new Error(`no ${key}`);
  return found;
};

it("reads an OpenAPI 3 yaml into tags, operations, servers and schemes", () => {
  const spec = petstore();
  expect(spec.kind).toBe("OpenAPI 3.0.3");
  expect(spec.tags).toEqual(["pets", "owners", "untagged"]);
  expect(spec.servers).toEqual(["https://petstore.example.com/v1", "http://localhost:4010/v1"]);
  expect(spec.operations.map((item) => item.key)).toEqual([
    "GET /pets",
    "POST /pets",
    "GET /pets/{petId}",
    "DELETE /pets/{petId}",
    "GET /owners/{ownerId}",
    "GET /health",
    "GET /ping",
  ]);
  expect(spec.schemes["bearerAuth"]?.kind).toBe("bearer");
});

it("an operation inherits its path's parameters, keeps its own and knows what it needs", () => {
  const spec = petstore();
  expect(op(spec, "GET /pets/{petId}").params.map((param) => `${param.in}:${param.name}`)).toEqual([
    "path:petId",
  ]);
  expect(op(spec, "GET /pets").params.map((param) => param.name)).toEqual([
    "limit",
    "status",
    "X-Trace",
  ]);
  expect(op(spec, "POST /pets").security).toEqual(["bearerAuth"]);
  expect(op(spec, "POST /pets").body?.required).toBe(true);
  expect(op(spec, "DELETE /pets/{petId}")).toMatchObject({ deprecated: true, named: false });
  expect(op(spec, "GET /health").tags).toEqual(["untagged"]);
});

it("a Swagger 2 document gets a server, a body, a form body and response examples", () => {
  const spec = legacy();
  expect(spec.kind).toBe("Swagger 2.0");
  expect(spec.servers).toEqual(["https://api.example.com/v2"]);
  const order = op(spec, "POST /orders");
  expect(order.body?.contents[0]?.type).toBe("application/json");
  expect(order.replies[0]?.contents[0]?.example).toEqual({ id: 7, sku: "abc", quantity: 2 });
  expect(order.security).toEqual(["key"]);
  expect(spec.schemes["key"]).toMatchObject({ kind: "header", name: "X-Shop-Key" });
  const upload = op(spec, "POST /upload");
  expect(upload.body?.contents[0]?.type).toBe("multipart/form-data");
  expect(describeType(spec.root, upload.body?.contents[0]?.schema, 2)).toContain("file: file;");
  expect(describeType(spec.root, upload.body?.contents[0]?.schema, 2)).toContain("note?: string;");
});

it("a document that is neither OpenAPI 3 nor Swagger 2 is refused, as is invalid text", () => {
  expect(() => readSpec('{"name": "package"}', info("package.json"))).toThrow(Refusal);
  expect(() => readSpec("openapi: [unclosed", info("bad.yaml"))).toThrow(/not valid JSON or YAML/u);
  expect(() => readSpec("openapi: 2.9\n", info("v.yaml"))).toThrow(/not an OpenAPI 3/u);
});

it("describes a schema with named references expanded to the depth and cycles left as names", () => {
  const spec = petstore();
  const body = op(spec, "POST /pets").body?.contents[0]?.schema;
  const shallow = describeType(spec.root, body, 1);
  expect(shallow).toContain("NewPet {");
  expect(shallow).toContain("name: string; // What the pet is called");
  expect(shallow).toContain("tag?: string;");
  expect(shallow).toContain("owner?: Owner;");
  const deep = describeType(spec.root, body, 5);
  // Owner → Pet → NewPet → Owner: the second Owner stays a name.
  expect(deep.match(/Owner \{/gu)).toHaveLength(1);
  expect(describeType(spec.root, { $ref: "#/components/schemas/Status" }, 2)).toBe(
    'Status ("available" | "pending" | "sold")',
  );
  expect(briefType(spec.root, { type: "array", items: { type: "integer", format: "int64" } })).toBe(
    "integer (int64)[]",
  );
  expect(describeType(spec.root, { $ref: "#/components/schemas/Nope" }, 2)).toContain("unresolved");
});

it("makes an example from the schema, honouring examples, defaults, enums and cycles", () => {
  const spec = petstore();
  expect(exampleOf(spec.root, { $ref: "#/components/schemas/Pet" })).toEqual({
    name: "string",
    tag: "string",
    owner: { name: "string", pets: [] },
    id: 0,
  });
  expect(exampleOf(spec.root, { $ref: "#/components/schemas/Status" })).toBe("available");
  expect(exampleOf(spec.root, { type: "integer", default: 20 })).toBe(20);
  expect(exampleOf(spec.root, { type: "string", format: "date-time" })).toBe(
    "2024-01-01T00:00:00Z",
  );
  expect(exampleOf(spec.root, { type: ["string", "null"], format: "uuid" })).toBe(
    "00000000-0000-4000-8000-000000000000",
  );
});

it("a YAML alias bomb is refused, not expanded", () => {
  const lines = ["a: &a [x, x, x, x, x, x, x, x, x, x]"];
  for (let level = 0; level < 12; level++)
    lines.push(
      `${String.fromCharCode(98 + level)}: &${String.fromCharCode(98 + level)} [${Array(10)
        .fill(`*${String.fromCharCode(97 + level)}`)
        .join(", ")}]`,
    );
  expect(() => readSpec(`openapi: 3.0.0\n${lines.join("\n")}\n`, info("bomb.yaml"))).toThrow(
    Refusal,
  );
});
