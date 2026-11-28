import { expect, it } from "vitest";
import { parseAny, parseCurl, parseHttpFile, shellWords } from "../src/imports.ts";

const FILE = `@host = https://api.example.test
@token = abc123

### List users
# @name listUsers
GET {{host}}/users
  ?page=2
  &per=5 HTTP/1.1
Accept: application/json
Authorization: Bearer {{token}}

###
POST {{host}}/users
Content-Type: application/json
Cookie: a=b

{
  "name": "Ada"
}

### Remove
DELETE {{host}}/users/9

### not a request
this is prose
`;

it("reads a .http file: names, query continuation, headers, bodies and file variables", () => {
  const parsed = parseHttpFile(FILE);
  expect(parsed.variables).toEqual({ host: "https://api.example.test", token: "abc123" });
  expect(parsed.requests.map((r) => [r.name, r.method, r.url])).toEqual([
    ["listUsers", "GET", "{{host}}/users?page=2&per=5"],
    ["POST /users", "POST", "{{host}}/users"],
    ["Remove", "DELETE", "{{host}}/users/9"],
  ]);
  expect(parsed.requests[0]?.headers).toEqual({ Accept: "application/json" });
  expect(parsed.requests[1]?.headers).toEqual({ "Content-Type": "application/json" });
  expect(JSON.parse(parsed.requests[1]?.body ?? "")).toEqual({ name: "Ada" });
  expect(parsed.notes.join("\n")).toContain("Left out the Authorization header");
  expect(parsed.notes.join("\n")).toContain("Left out the Cookie header");
  expect(parsed.notes.join("\n")).toContain("“this is prose”");
});

it("splits a command into words the way a shell does", () => {
  expect(shellWords(`curl -H 'A: b c' "x \\"y\\"" $'t\\n' plain\\ word \\\n  last`)).toEqual([
    "curl",
    "-H",
    "A: b c",
    'x "y"',
    "t\n",
    "plain word",
    "last",
  ]);
});

it("reads a curl command: method, headers, data, JSON shortcut, query mode; credentials are left out", () => {
  const post = parseCurl(
    `curl -s -L -X PUT 'https://api.test/items/3?x=1' -H 'Content-Type: application/json' -H "Authorization: Bearer s3cret" -u me:pw -d '{"a":1}' --compressed`,
  );
  expect(post.requests).toEqual([
    {
      name: "PUT /items/3",
      method: "PUT",
      url: "https://api.test/items/3?x=1",
      headers: { "Content-Type": "application/json" },
      body: '{"a":1}',
    },
  ]);
  expect(post.notes.join(" ")).toContain("Authorization");
  expect(post.notes.join(" ")).toContain("-u");
  const implied = parseCurl("curl https://api.test/a -d 'k=v' -d 'z=1'").requests[0];
  expect([implied?.method, implied?.body, implied?.headers["Content-Type"]]).toEqual([
    "POST",
    "k=v&z=1",
    "application/x-www-form-urlencoded",
  ]);
  const query = parseCurl("curl -G https://api.test/s -d q=1").requests[0];
  expect([query?.method, query?.url, query?.body]).toEqual(["GET", "https://api.test/s?q=1", ""]);
  const json = parseCurl(`curl --json '{"n":2}' https://api.test/j`).requests[0];
  expect([json?.method, json?.headers["Content-Type"]]).toEqual(["POST", "application/json"]);
  expect(parseCurl("curl -I https://api.test/h").requests[0]?.method).toBe("HEAD");
});

it("refuses text that is not a curl command or has no URL", () => {
  expect(() => parseCurl("wget https://x")).toThrow("Not a curl command");
  expect(() => parseCurl("curl -s")).toThrow("no URL");
  expect(parseAny("curl https://api.test/a").requests).toHaveLength(1);
  expect(parseAny("GET https://api.test/b").requests[0]?.method).toBe("GET");
});
