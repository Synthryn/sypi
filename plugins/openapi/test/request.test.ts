import { expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";
import { readSpec } from "../src/normalize.ts";
import { build, curl, draftFor, handoff, serversFor } from "../src/request.ts";
import { fixture } from "./helpers.ts";

const spec = readSpec(fixture("petstore.yaml"), {
  name: "petstore.yaml",
  path: "petstore.yaml",
  origin: "",
  untagged: "untagged",
});
const legacy = readSpec(fixture("legacy.json"), {
  name: "legacy.json",
  path: "legacy.json",
  origin: "",
  untagged: "untagged",
});
const op = (key: string) => {
  const found = spec.operations.find((item) => item.key === key);
  if (!found) throw new Error(key);
  return found;
};

it("the form starts from defaults and examples; a path value is encoded into the URL", () => {
  const list = op("GET /pets");
  const draft = draftFor(list, spec, DEFAULTS);
  expect(draft.values).toEqual({ "query:limit": "20", "query:status": "", "header:X-Trace": "" });
  expect(build(list, draft)).toMatchObject({
    method: "GET",
    url: "https://petstore.example.com/v1/pets?limit=20",
    headers: [],
    missing: [],
  });
  const show = op("GET /pets/{petId}");
  const filled = { ...draftFor(show, spec, DEFAULTS), values: { "path:petId": "a b/7" } };
  expect(build(show, filled).url).toBe("https://petstore.example.com/v1/pets/a%20b%2F7");
  const empty = { ...filled, values: { "path:petId": "" } };
  expect(build(show, empty)).toMatchObject({ missing: ["petId"] });
});

it("a body gets its example, its media type and a Content-Type header; a required one left empty is missing", () => {
  const create = op("POST /pets");
  const draft = draftFor(create, spec, DEFAULTS);
  expect(JSON.parse(draft.body)).toMatchObject({ name: "string", tag: "string" });
  expect(draft.type).toBe("application/json");
  const built = build(create, draft);
  expect(built.headers).toEqual(["Content-Type: application/json"]);
  expect(build(create, { ...draft, body: "" }).missing).toEqual(["body"]);
});

it("curl quotes what it carries and shows a placeholder, never a credential, for the spec's auth", () => {
  const create = op("POST /pets");
  const draft = { ...draftFor(create, spec, DEFAULTS), body: `{"name":"O'Neil"}` };
  const command = curl(build(create, draft), create, spec, DEFAULTS);
  expect(command).toBe(
    [
      "curl -X POST 'https://petstore.example.com/v1/pets' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -H 'Authorization: Bearer $TOKEN' \\",
      `  -d '{"name":"O'\\''Neil"}'`,
    ].join("\n"),
  );
  const keyed = legacy.operations.find((item) => item.key === "POST /orders");
  if (!keyed) throw new Error("order");
  expect(curl(build(keyed, draftFor(keyed, legacy, DEFAULTS)), keyed, legacy, DEFAULTS)).toContain(
    "-H 'X-Shop-Key: $API_KEY'",
  );
});

it("curlAuth and curlMultiline settings change the command", () => {
  const create = op("POST /pets");
  const built = build(create, draftFor(create, spec, DEFAULTS));
  const plain = curl(built, create, spec, configuration({ curlAuth: false, curlMultiline: false }));
  expect(plain).not.toContain("Authorization");
  expect(plain).not.toContain("\n");
  expect(plain.startsWith("curl -X POST 'https://petstore.example.com/v1/pets' -H")).toBe(true);
});

it("a request is handed to the HTTP client without credentials, as JSON when the body is JSON", () => {
  const create = op("POST /pets");
  const built = build(create, draftFor(create, spec, DEFAULTS));
  const handed = handoff(
    { ...built, headers: [...built.headers, "Authorization: Bearer x", "X-Api-Key: k"] },
    "http.request",
  );
  if (!("prompt" in handed)) throw new Error("expected a prompt");
  expect(handed.prompt).toContain("Call http.request with ");
  const args = JSON.parse(
    handed.prompt.slice("Call http.request with ".length, handed.prompt.indexOf(" and show me")),
  );
  expect(args).toMatchObject({
    method: "POST",
    url: "https://petstore.example.com/v1/pets",
    headers: ["Content-Type: application/json"],
  });
  expect(JSON.parse(args.json)).toMatchObject({ name: "string" });
  expect(args.body).toBeUndefined();
  expect(handed.prompt).not.toContain("Bearer");
  expect(handoff({ ...built, method: "HEAD" }, "http.request")).toEqual({
    reason: "http.request sends GET, POST, PUT, PATCH and DELETE, not HEAD.",
  });
});

it("the servers are the operation's, else the spec's (made absolute), else the server setting", () => {
  expect(serversFor(op("GET /pets"), spec, DEFAULTS)).toEqual([
    "https://petstore.example.com/v1",
    "http://localhost:4010/v1",
  ]);
  const relative = { ...spec, servers: ["/v3"], origin: "https://example.org/docs/openapi.json" };
  expect(serversFor(op("GET /pets"), relative, DEFAULTS)).toEqual(["https://example.org/v3"]);
  const none = { ...spec, servers: [] };
  expect(serversFor(op("GET /pets"), none, configuration({ server: "http://dev:9000/" }))).toEqual([
    "http://dev:9000",
  ]);
});
