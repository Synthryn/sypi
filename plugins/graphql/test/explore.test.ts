import { buildSchema } from "graphql";
import { expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { search, skeleton, typeText, userTypes } from "../src/explore.ts";
import { prepare, tableOf } from "../src/run.ts";
import { SDL } from "./helpers.ts";

const schema = buildSchema(SDL);
const config = configuration(null);

it("lists the roots first, then types by kind and name, never the built-in scalars", () => {
  const names = userTypes(schema).map((type) => type.name);
  expect(names.slice(0, 3)).toEqual(["Query", "Mutation", "Subscription"]);
  expect(names.slice(3)).toEqual([
    "Post",
    "User",
    "Node",
    "SearchResult",
    "Role",
    "CreateUserInput",
    "DateTime",
  ]);
  expect(names).not.toContain("String");
});

it("search needs every word and looks at field names, enum values and descriptions", () => {
  const found = (text: string) => search(schema, text).map((hit) => hit.type.name);
  expect(found("markdown")).toEqual(["Post"]);
  expect(found("guest")).toEqual(["Role"]);
  expect(found("email")).toEqual(expect.arrayContaining(["User", "CreateUserInput"]));
  expect(found("email zebra")).toEqual([]);
  expect(search(schema, "email").find((hit) => hit.type.name === "User")?.via).toEqual(["email"]);
});

it("a type reads as SDL with its description, arguments, defaults and deprecations", () => {
  const user = schema.getType("User");
  if (!user) throw new Error("fixture");
  const { text } = typeText(schema, user, 50, 200);
  expect(text).toContain("# A person with an account.");
  expect(text).toContain("type User implements Node {");
  expect(text).toContain("posts(first: Int = 10): [Post!]!");
  expect(text).toContain("nickname: String  # deprecated: Use name.");
  const cut = typeText(schema, user, 2, 200);
  expect(cut).toMatchObject({ truncated: true });
  expect(cut.text).toContain("… 5 more");
});

it("a generated skeleton is a query the schema accepts, with variables for the required arguments", () => {
  const user = skeleton(schema, "Query", "user");
  expect(user?.query).toContain("query User($id: ID!)");
  expect(user?.variables).toBe('{"id":""}');
  expect(prepare(schema, user?.query ?? "", user?.variables ?? "", "").findings).toEqual([]);
  const made = skeleton(schema, "Mutation", "createUser");
  expect(made?.variables).toBe('{"input":{"name":""}}');
  expect(prepare(schema, made?.query ?? "", made?.variables ?? "", "").findings).toEqual([]);
  for (const field of ["users", "search", "node", "legacyUsers"]) {
    const item = skeleton(schema, "Query", field);
    expect(prepare(schema, item?.query ?? "", item?.variables ?? "", "").findings, field).toEqual(
      [],
    );
  }
  expect(skeleton(schema, "User", "name")).toBeUndefined();
});

it("offline checking names what is wrong and where", () => {
  const check = (query: string, variables = "", operation = "") =>
    prepare(schema, query, variables, operation);
  expect(check("{ users { id name } }")).toMatchObject({
    kind: "query",
    findings: [],
    validated: true,
  });
  expect(check("{ users { id nme } }").findings[0]).toContain(
    '1:14 Cannot query field "nme" on type "User"',
  );
  expect(check("{ users { ").findings[0]).toContain("syntax 1:");
  expect(check("query Q($id: ID!) { user(id: $id) { name } }", '{"id": 5}').findings).toEqual([]);
  expect(check("query Q($id: ID!) { user(id: $id) { name } }", "{}").findings[0]).toContain(
    "variables:",
  );
  expect(check("query Q($id: ID!) { user(id: $id) { name } }", "[1]").findings).toContain(
    "variables: must be a JSON object",
  );
  expect(check("query Q($id: ID!) { user(id: $id) { name } }", "{").findings).toContain(
    "variables: not valid JSON",
  );
  expect(check("query A { users { id } } query B { users { name } }").findings[0]).toContain(
    "several operations",
  );
  expect(check("query A { users { id } } query B { users { name } }", "", "B")).toMatchObject({
    kind: "query",
    name: "B",
    findings: [],
  });
  expect(check('mutation { createUser(input: {name: "x"}) { id } }').kind).toBe("mutation");
  expect(check("subscription { userCreated { id } }").kind).toBe("subscription");
  expect(prepare(undefined, "{ whatever }", "", "")).toMatchObject({
    findings: [],
    validated: false,
  });
});

it("the table of a result is the first list of objects, relay edges unwrapped, scalars first", () => {
  const data = {
    viewer: {
      users: [
        { id: "1", meta: { a: 1 }, name: "Ada" },
        { id: "2", meta: null, name: "Grace" },
      ],
    },
  };
  expect(tableOf(data, config)).toMatchObject({
    path: "viewer.users",
    columns: ["id", "name", "meta"],
    rows: [
      ["1", "Ada", '{"a":1}'],
      ["2", "Grace", "null"],
    ],
    total: 2,
  });
  const relay = {
    users: {
      edges: [
        { cursor: "c", node: { id: "1" } },
        { cursor: "d", node: { id: "2" } },
      ],
    },
  };
  expect(tableOf(relay, config)).toMatchObject({
    path: "users.edges",
    columns: ["id"],
    rows: [["1"], ["2"]],
  });
  expect(tableOf({ user: { id: "1" } }, config)).toBeUndefined();
  expect(tableOf(data, configuration({ tableRows: 1, tableColumns: 2 }))).toMatchObject({
    columns: ["id", "name"],
    rows: [["1", "Ada"]],
    total: 2,
  });
});
