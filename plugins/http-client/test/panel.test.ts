import { afterEach, expect, it } from "vitest";
import { api, app, cleanup, folder, json, settings } from "./helpers.ts";

afterEach(cleanup);

const labelled = (t: ReturnType<typeof app>, nodeId: string) =>
  t.nodes().find((node) => node.nodeId === nodeId);

it("opens empty with how to start, then follows what a tool saves", async () => {
  const t = app(folder(), settings("http://127.0.0.1:1/"));
  await t.open();
  expect(t.texts().join("\n")).toContain("No saved requests yet");
  expect(t.buttons()).toEqual(expect.arrayContaining(["new", "refresh"]));
  await t.call("http.saved.save", { name: "ping", url: "http://127.0.0.1:1/ping" });
  expect(labelled(t, "pick")).toMatchObject({ kind: "choice", label: "Saved requests (1)" });
});

it("runs a GET from the panel and shows the response, then its history with a diff of the last two runs", async () => {
  let n = 0;
  const server = await api((_, res) => json(res, 200, { n: ++n }));
  const t = app(folder(), settings(server.base));
  await t.call("http.saved.save", { name: "count", url: `${server.base}count` });
  await t.open();
  await t.choose("pick", "r1");
  expect(t.buttons()).toEqual(expect.arrayContaining(["run", "edit", "history", "delete"]));
  await t.press("run");
  expect(t.texts().join("\n")).toMatch(/200 OK {2}· .*ms/u);
  expect(t.texts().join("\n")).toContain('"n": 1');
  await t.press("run");
  await t.press("history");
  const text = t.texts().join("\n");
  expect(text).toContain("Last two runs: body +1 −1 lines");
  expect(text).toContain('+  "n": 2');
  expect(text).toMatch(/#2 {2}200/u);
  await t.press("history-close");
  expect(labelled(t, "history-view")).toBeUndefined();
});

it("asks before sending a write from the panel and sends nothing when declined", async () => {
  const server = await api((_, res) => json(res, 201, { ok: true }));
  const t = app(folder(), settings(server.base));
  await t.call("http.saved.save", {
    name: "make",
    method: "POST",
    url: `${server.base}things`,
    json: '{"a":1}',
  });
  await t.open();
  await t.choose("pick", "r1");
  await t.press("run");
  expect(t.texts().join("\n")).toContain("This POST changes data on the server. Send it now?");
  expect(t.buttons()).toEqual(expect.arrayContaining(["send", "cancel"]));
  expect(t.buttons()).not.toContain("run");
  await t.press("cancel");
  expect(server.seen).toEqual([]);
  await t.press("run");
  await t.press("send");
  expect(server.seen.map((s) => [s.method, s.body])).toEqual([["POST", '{"a":1}']]);
  expect(t.texts().join("\n")).toContain("201 Created");
});

it("writes a request in the editor: name, method, URL, header added and removed, body, save", async () => {
  const t = app(folder(), settings("http://127.0.0.1:1/"));
  await t.open();
  await t.press("new");
  await t.type("ed-name", "create user");
  await t.choose("ed-method", "PUT");
  await t.type("ed-url", "http://127.0.0.1:1/users/{{id}}");
  await t.type("ed-header", "X-Trace: on");
  await t.type("ed-header", "X-Other: 1");
  await t.press("ed-hrm:1");
  await t.type("ed-body", '{"name":"Ada"}');
  expect(t.buttons().filter((id) => id.startsWith("ed-hrm"))).toEqual(["ed-hrm:0"]);
  await t.press("ed-save");
  expect(t.store.collection("default").requests["create user"]).toEqual({
    name: "create user",
    method: "PUT",
    url: "http://127.0.0.1:1/users/{{id}}",
    headers: { "X-Trace": "on" },
    body: '{"name":"Ada"}',
    description: "",
  });
  expect(labelled(t, "editor")).toBeUndefined();
  await t.press("edit");
  await t.type("ed-name", "renamed");
  await t.press("ed-save");
  expect(Object.keys(t.store.collection("default").requests)).toEqual(["renamed"]);
});

it("sets variables and environments from the panel and refuses a credential-like variable in words", async () => {
  const t = app(folder(), settings("http://127.0.0.1:1/"));
  await t.open();
  await t.type("var", "region=eu");
  expect(t.store.variables("default")).toEqual({ env: "default", values: { region: "eu" } });
  expect(t.texts().join("\n")).toContain("region = eu");
  await t.type("newenv", "prod");
  await t.type("var", "region=us");
  await t.choose("env", "default");
  expect(t.store.variables("default").values).toEqual({ region: "eu" });
  await t.type("var", "region=");
  expect(t.store.variables("default").values).toEqual({});
  await t.type("var", "apiToken=abc");
  expect(t.texts().join("\n")).toContain("destination's credential");
  expect(t.store.variables("default").values).toEqual({});
  await t.type("var", "no equals");
  expect(t.texts().join("\n")).toContain("name=value");
});

it("imports a curl command and a workspace file typed into the import field; a bad path says why", async () => {
  const t = app(
    folder({ "x.http": "### only\nGET https://h.test/only\n" }),
    settings("http://127.0.0.1:1/"),
  );
  await t.open();
  await t.type("import", "curl -X DELETE https://h.test/gone");
  expect(t.texts().join("\n")).toContain("Imported 1 request.");
  await t.type("import", "x.http");
  expect(Object.keys(t.store.collection("default").requests).toSorted()).toEqual([
    "DELETE /gone",
    "only",
  ]);
  await t.type("import", "missing.http");
  expect(t.texts().join("\n")).toContain("No file missing.http in the workspace.");
});

it("deletes the picked request with its history, and switches collections with /http <name>", async () => {
  const server = await api((_, res) => json(res, 200, {}));
  const t = app(folder(), settings(server.base));
  await t.call("http.saved.save", { name: "a", url: `${server.base}a` });
  await t.call("http.saved.save", { name: "b", url: `${server.base}b`, collection: "other" });
  await t.open();
  await t.choose("pick", "r1");
  await t.press("run");
  await t.press("delete");
  expect(t.texts().join("\n")).toContain("Delete a?");
  await t.press("delete-confirm");
  expect(t.store.collection("default").requests).toEqual({});
  expect(t.store.keys()).toEqual([]);
  await t.open("other");
  expect(labelled(t, "pick")).toMatchObject({ label: "Saved requests (1)" });
  expect(t.texts().join("\n")).toContain("Other collections: default");
  await t.open("../bad");
  expect(t.texts().join("\n")).toContain("A collection name is up to 48");
});

it("lists the panel's own failures as a notice instead of failing the press", async () => {
  const t = app(folder(), settings("http://127.0.0.1:1/"));
  await t.open();
  await t.press("run");
  expect(t.texts().join("\n")).toContain("Pick a saved request first.");
  await t.call("http.saved.save", { name: "dead", url: "http://127.0.0.1:1/x" });
  await t.choose("pick", "r1");
  await t.press("run");
  expect(t.texts().join("\n")).toContain("Network failed");
  await t.press("nothing");
  expect(t.texts().join("\n")).toContain("That action is no longer available.");
});

it("shows fewer requests when requestsShown is lowered", async () => {
  const t = app(folder(), settings("http://127.0.0.1:1/"));
  for (const name of ["a", "b", "c"])
    await t.call("http.saved.save", { name, url: "http://127.0.0.1:1/" });
  await t.open();
  expect((labelled(t, "pick") as { options: unknown[] }).options).toHaveLength(3);
  t.nextConfig(settings("http://127.0.0.1:1/", { requestsShown: 2 }));
  await t.open();
  expect((labelled(t, "pick") as { options: unknown[] }).options).toHaveLength(2);
});
