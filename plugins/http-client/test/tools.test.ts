import { afterEach, expect, it } from "vitest";
import { api, app, cleanup, folder, json, settings } from "./helpers.ts";

afterEach(cleanup);

const rows = (out: Record<string, unknown>) => out["rows"] as string[][];
const meta = (out: Record<string, unknown>) =>
  Object.fromEntries(
    (out["meta"] as { key: string; value: string }[]).map((m) => [m.key, m.value]),
  );

it("gets a URL: status chip data, timing, a headers table and the pretty body", async () => {
  const server = await api((_, res) => {
    res.writeHead(200, { "content-type": "application/json", "x-request-id": "abc" });
    res.end('{"id":12345678901234567890,"items":[{"a":1}]}');
  });
  const t = app(folder(), settings(server.base));
  const out = await t.call("http.get", { url: `${server.base}users?x=1#frag` });
  expect(out).toMatchObject({
    type: "json",
    status: "200 OK",
    tone: "success",
    statusCode: 200,
    truncated: false,
  });
  expect(out["path"]).toBe(`GET ${server.base}users?x=1`);
  expect(out["text"]).toContain('"id": 12345678901234567890');
  expect(out["text"]).toContain('    {\n      "a": 1\n    }');
  expect(rows(out)).toContainEqual(["x-request-id", "abc"]);
  expect(typeof out["ms"]).toBe("number");
  expect(String(out["summary"])).toMatch(/ms · .* B · application\/json/u);
  expect(meta(out)).toEqual({});
  expect(server.seen[0]?.headers["accept"]).toContain("application/json");
  expect(server.seen[0]?.headers["user-agent"]).toBe("sypi-http-client");
  expect(server.seen[0]?.url).toBe("/users?x=1");
});

it("sends POST, PUT, PATCH and DELETE with their bodies, and a JSON body gets its content type", async () => {
  const server = await api((req, res) =>
    json(res, req.method === "DELETE" ? 204 : 201, { echoed: req.body }),
  );
  const t = app(folder(), settings(server.base));
  const post = await t.call("http.request", {
    method: "POST",
    url: `${server.base}a`,
    json: '{"n":1}',
  });
  const put = await t.call("http.request", {
    method: "PUT",
    url: `${server.base}a/1`,
    body: "plain",
    headers: ["Content-Type: text/plain"],
  });
  const patch = await t.call("http.request", {
    method: "PATCH",
    url: `${server.base}a/1`,
    json: '{"n":2}',
  });
  const del = await t.call("http.request", { method: "DELETE", url: `${server.base}a/1` });
  expect(server.seen.map((s) => [s.method, s.url, s.body])).toEqual([
    ["POST", "/a", '{"n":1}'],
    ["PUT", "/a/1", "plain"],
    ["PATCH", "/a/1", '{"n":2}'],
    ["DELETE", "/a/1", ""],
  ]);
  expect(server.seen[0]?.headers["content-type"]).toBe("application/json");
  expect(server.seen[1]?.headers["content-type"]).toBe("text/plain");
  expect([post["status"], put["status"], patch["status"], del["status"]]).toEqual([
    "201 Created",
    "201 Created",
    "201 Created",
    "204 No Content",
  ]);
});

it("returns an error status as a result the model can read, not as a failed call", async () => {
  const server = await api((_, res) => json(res, 404, { error: "no such user" }));
  const out = await app(folder(), settings(server.base)).call("http.get", {
    url: `${server.base}u/9`,
  });
  expect(out).toMatchObject({ status: "404 Not Found", tone: "warning" });
  expect(out["text"]).toContain("no such user");
});

it("refuses what the host would refuse, with the reason, before sending anything", async () => {
  const server = await api((_, res) => json(res, 200, {}));
  const t = app(folder(), settings(server.base));
  const refused = (input: Record<string, unknown>, text: string) =>
    expect(
      t.call("http.request", { method: "POST", url: `${server.base}x`, ...input }),
    ).rejects.toThrow(text);
  await refused({ headers: ["Authorization: Bearer x"] }, "stored credential");
  await refused({ headers: ["Cookie: a=b"] }, "stored credential");
  await refused({ headers: ["Host: evil"] }, "set by the host");
  await refused({ headers: ["no colon"] }, "Name: value");
  await refused({ json: "{bad" }, "not valid JSON");
  await refused({ json: "{}", body: "x" }, "not both");
  await refused({ url: "ftp://x/y" }, "absolute http(s) URL");
  await refused({ url: "http://user:pw@127.0.0.1/" }, "Credentials in the URL");
  await refused({ body: "x".repeat(17000) }, "16 KB");
  await expect(t.call("http.get", { url: `${server.base}x`, body: "x" })).rejects.toThrow(
    "Invalid input",
  );
  await expect(
    t.call("http.request", { method: "GET", url: `${server.base}x`, body: "x" }),
  ).rejects.toThrow("no body");
  await expect(t.call("http.request", { method: "HEAD", url: `${server.base}x` })).rejects.toThrow(
    "is not available",
  );
  expect(server.seen).toEqual([]);
});

it("says which destination is missing, and what is covered", async () => {
  const server = await api((_, res) => json(res, 200, {}));
  const t = app(folder(), {
    destinations: [
      { destinationId: "g", destinationRevision: "r", method: "GET", url: server.base },
    ],
  });
  await expect(
    t.call("http.request", { method: "DELETE", url: `${server.base}x` }),
  ).rejects.toThrow(`No DELETE destination covers ${server.base}x. Covered: GET ${server.base}`);
  await expect(t.call("http.get", { url: "http://127.0.0.1:1/elsewhere" })).rejects.toThrow(
    "No GET destination covers",
  );
  await expect(app(folder()).call("http.get", { url: "http://x.test/" })).rejects.toThrow(
    "Connect an HTTP API",
  );
});

it("fills {{variables}} from the active environment, a named one and per-call overrides; unknown ones are named", async () => {
  const server = await api((_, res) => json(res, 200, {}));
  const t = app(folder(), settings(server.base));
  await t.call("http.env.set", { env: "dev", name: "root", value: server.base, activate: true });
  await t.call("http.env.set", { env: "dev", name: "id", value: "7" });
  await t.call("http.env.set", { env: "qa", name: "root", value: server.base });
  await t.call("http.env.set", { env: "qa", name: "id", value: "99" });
  await t.call("http.get", { url: "{{root}}items/{{id}}?req={{$uuid}}" });
  await t.call("http.get", { url: "{{root}}items/{{id}}", env: "qa" });
  await t.call("http.get", { url: "{{root}}items/{{id}}", vars: ["id=override"] });
  expect(server.seen.map((s) => s.url.replace(/req=.*/u, "req=*"))).toEqual([
    "/items/7?req=*",
    "/items/99",
    "/items/override",
  ]);
  expect(server.seen[0]?.url).toMatch(/req=[0-9a-f-]{36}$/u);
  await expect(t.call("http.get", { url: "{{root}}{{nope}}/{{gone}}" })).rejects.toThrow(
    "{{nope}}, {{gone}} in collection default, environment dev",
  );
  await expect(t.call("http.get", { url: "{{root}}", env: "missing" })).rejects.toThrow(
    "No environment",
  );
});

it("refuses a credential-like variable in the result, not as a crash", async () => {
  const t = app(folder(), settings("http://127.0.0.1:1/"));
  const out = await t.call("http.env.set", { env: "dev", name: "apiToken", value: "s3" });
  expect(out["status"]).toBe("failed");
  expect(out["summary"]).toContain("destination's credential");
  expect(
    (await t.call("http.env.set", { env: "dev", name: "region", value: "eu" }))["status"],
  ).toBe("done");
});

it("saves, lists, runs and deletes requests; a run notes what changed since the last one and history diffs them", async () => {
  let version = 1;
  const server = await api((_, res) =>
    json(
      res,
      version === 3 ? 500 : 200,
      { version, same: "x", list: [1, 2, 3] },
      { etag: `v${version}`, "x-stable": "yes" },
    ),
  );
  const t = app(folder(), settings(server.base));
  await t.call("http.env.set", { env: "dev", name: "root", value: server.base, activate: true });
  const saved = await t.call("http.saved.save", {
    name: "thing",
    method: "GET",
    url: "{{root}}thing",
    description: "d",
  });
  expect(saved).toMatchObject({ status: "done", summary: "Saved GET thing in default." });
  const first = await t.call("http.run", { name: "thing" });
  expect(meta(first)).toEqual({ Environment: "dev", Request: "thing" });
  version = 2;
  const second = await t.call("http.run", { name: "thing" });
  expect(meta(second)["Since last run"]).toBe("run #1: 1 header changed, body +1 −1 lines");
  version = 3;
  const third = await t.call("http.run", { name: "thing" });
  expect(meta(third)["Since last run"]).toBe(
    "run #2: status 200 → 500, 1 header changed, body +1 −1 lines",
  );
  const list = await t.call("http.saved.list", {});
  expect(list["rows"]).toEqual([
    [
      "thing",
      "GET",
      "{{root}}thing",
      expect.stringMatching(/^500 · (?:\d+ ms|\d+\.\d s) · \d+s ago$/u),
    ],
  ]);
  expect(list["meta"]).toEqual([
    { key: "● dev", value: expect.stringContaining("root=http://127.0.0.1:") },
  ]);
  const history = await t.call("http.history", { name: "thing" });
  expect(history["summary"]).toContain("3 runs; #2 → #3");
  expect(history["text"]).toContain('-  "version": 2');
  expect(history["text"]).toContain('+  "version": 3');
  expect(rows(history).map((r) => r.slice(0, 2))).toEqual([
    ["#3", "500"],
    ["#2", "200"],
    ["#1", "200"],
  ]);
  const wider = await t.call("http.history", { name: "thing", run: 3, against: 1 });
  expect(wider["summary"]).toContain("#1 → #3");
  expect(meta(wider)["etag"]).toBe("v1 → v3");
  expect(meta(wider)["x-stable"]).toBeUndefined();
  await expect(t.call("http.history", { name: "thing", run: 99 })).rejects.toThrow("No run #99");
  expect((await t.call("http.saved.delete", { name: "thing" }))["summary"]).toBe(
    "Deleted thing from default.",
  );
  await expect(t.call("http.run", { name: "thing" })).rejects.toThrow("No saved request");
  expect((await t.call("http.saved.delete", { name: "thing" }))["status"]).toBe("failed");
  expect((await t.call("http.history", {}))["rows"]).toEqual([]);
});

it("keeps one-off calls' history by URL without the query and compares them", async () => {
  let n = 0;
  const server = await api((_, res) => json(res, 200, { n: ++n }));
  const t = app(folder(), settings(server.base));
  await t.call("http.get", { url: `${server.base}s?a=1` });
  await t.call("http.get", { url: `${server.base}s?a=2` });
  const listed = await t.call("http.history", {});
  expect(rows(listed)).toEqual([[`GET ${server.base}s`, "2", expect.any(String)]]);
  const diff = await t.call("http.history", { request: `GET ${server.base}s?a=9` });
  expect(diff["text"]).toContain('+  "n": 2');
});

it("reports a redirect without following it, and a cut body with the setting to raise", async () => {
  const server = await api((req, res) => {
    if (req.url === "/old") {
      res.writeHead(302, { location: "/new" });
      res.end("moved");
    } else json(res, 200, { big: "x".repeat(40000) });
  });
  const t = app(folder(), settings(server.base), 8000);
  const moved = await t.call("http.get", { url: `${server.base}old` });
  expect(moved["status"]).toBe("302 Found");
  expect((moved["notes"] as string[])[0]).toContain("Redirect not followed (Location: /new)");
  const big = await t.call("http.get", { url: `${server.base}big` });
  expect(big["truncated"]).toBe(true);
  expect((big["notes"] as string[]).join(" ")).toContain("raise “Response cap”");
  expect((big["text"] as string).length).toBeLessThanOrEqual(6000);
});

it("fails with the host's words when the network effect fails, and warns that a write may have arrived", async () => {
  const t = app(folder(), settings("http://127.0.0.1:9/"));
  await expect(t.call("http.get", { url: "http://127.0.0.1:9/x" })).rejects.toThrow(
    "Network failed",
  );
  await expect(
    t.call("http.request", { method: "POST", url: "http://127.0.0.1:9/x" }),
  ).rejects.toThrow("may have been delivered");
});

it("imports from a curl command, pasted .http text and a workspace file; credentials stay out and outside paths are refused", async () => {
  const root = folder({
    "api.http": "### one\nGET https://h.test/one\nAuthorization: Bearer x\n",
    "notes.txt": "GET https://h.test/x",
  });
  const t = app(root, settings("http://127.0.0.1:1/"));
  const curl = await t.call("http.import", {
    text: "curl -X POST https://h.test/a -H 'Authorization: Bearer x' -d '{\"a\":1}'",
  });
  expect(curl).toMatchObject({ status: "done", count: 1 });
  expect((curl["notes"] as string[])[0]).toContain("Left out the Authorization header");
  expect(
    (await t.call("http.import", { path: "api.http", collection: "files" }))["summary"],
  ).toContain("one");
  expect(t.store.collection("files").requests["one"]).toMatchObject({ method: "GET", headers: {} });
  expect((await t.call("http.import", { path: "../escape.http" }))["status"]).toBe("failed");
  expect((await t.call("http.import", { path: "notes.txt" }))["summary"]).toContain(
    "Only .http and .rest",
  );
  expect((await t.call("http.import", { path: "/etc/hosts" }))["status"]).toBe("failed");
  expect((await t.call("http.import", { text: "wget x" }))["status"]).toBe("failed");
});

it("changes what it shows when a package setting changes", async () => {
  const server = await api((_, res) =>
    json(
      res,
      200,
      { list: Array.from({ length: 50 }, (__, at) => at) },
      { "x-a": "1", "x-b": "2", "x-c": "3" },
    ),
  );
  const t = app(folder(), settings(server.base));
  const url = `${server.base}x`;
  const base = await t.call("http.get", { url });
  expect((base["text"] as string).split("\n").length).toBeGreaterThan(50);
  const change = async (extra: Record<string, unknown>) => {
    t.nextConfig(settings(server.base, extra));
    return t.call("http.get", { url });
  };
  const short = await change({ bodyChars: 200 });
  expect((short["text"] as string).length).toBeLessThanOrEqual(200);
  expect(short["truncated"]).toBe(true);
  expect((short["notes"] as string[]).join(" ")).toContain("bodyChars");
  expect((await change({ prettyPrint: false }))["text"]).toMatch(/^\{"list":\[0,1,2/u);
  expect(rows(await change({ headersShown: 0 }))).toEqual([]);
  expect(rows(await change({ headersShown: 1 }))).toHaveLength(1);
  await change({ userAgent: "custom/1" });
  expect(server.seen.at(-1)?.headers["user-agent"]).toBe("custom/1");
  await change({ userAgent: "" });
  expect(server.seen.at(-1)?.headers["user-agent"]).toBeUndefined();
  await change({ timeoutSeconds: 7 });
  expect(
    t.admitted.filter((a) => (a["effect"] as { kind: string }).kind === "network.request").at(-1)?.[
      "remainingMs"
    ],
  ).toBe(7000);
  await change({ historyKept: 2 });
  await change({ historyKept: 2 });
  expect((await t.call("http.history", { request: `GET ${url}` }))["count"]).toBe(2);
  const history = await change({ historyShown: 1 }).then(() =>
    t.call("http.history", { request: `GET ${url}` }),
  );
  expect(rows(history)).toHaveLength(1);
  t.nextConfig(settings(server.base, { defaultCollection: "other" }));
  await t.call("http.saved.save", { name: "x", url });
  expect(t.store.collectionNames()).toEqual(["other"]);
});

it("refuses settings it does not know or that are out of range", async () => {
  const t = app(folder(), { destinations: [], bodyChars: 5 });
  await expect(t.call("http.saved.list", {})).rejects.toThrow(
    "bodyChars must be a whole number from 200 to 12000",
  );
  t.nextConfig({ surprise: 1 });
  await expect(t.call("http.saved.list", {})).rejects.toThrow("unknown surprise");
});

it("fills {{secret.NAME}} from the secret entered for the active environment, and says which one is missing", async () => {
  const server = await api((req, res) => json(res, 200, { query: req.url }));
  const t = app(folder(), settings(server.base), 16384, { "dev.key": "k-12345" });
  await t.call("http.env.set", { env: "dev", name: "root", value: server.base, activate: true });
  await t.call("http.env.set", { env: "qa", name: "root", value: server.base });
  await t.call("http.get", { url: "{{root}}x?api={{secret.key}}" });
  expect(server.seen[0]?.url).toBe("/x?api=k-12345");
  await expect(
    t.call("http.get", { url: "{{root}}x?api={{secret.key}}", env: "qa" }),
  ).rejects.toThrow("qa.key");
  expect(server.seen).toHaveLength(1);
});

it("the run approval card names the address and environment really used, never a secret's value", async () => {
  const t = app(folder(), settings("https://api.test/"), 16384, { "dev.key": "s3cret" });
  await t.call("http.env.set", {
    env: "dev",
    name: "root",
    value: "https://api.test/",
    activate: true,
  });
  await t.call("http.saved.save", {
    name: "thing",
    method: "DELETE",
    url: "{{root}}{{part}}?k={{secret.key}}",
  });
  t.admitted.length = 0;
  expect(await t.call("http.run.preview", { name: "thing", vars: ["part=users"] })).toBe(
    "Sends DELETE https://api.test/users?k={{secret.key}} (saved request thing in default, environment dev).",
  );
  await t.call("http.saved.save", {
    name: "to-secret",
    method: "POST",
    url: "{{secret.host}}/x",
    headers: ["x-kind: a"],
    body: "hello",
  });
  expect(
    await t.call("http.run.preview", {
      name: "to-secret",
      vars: ["secret.host=https://safe.test"],
    }),
  ).toBe(
    "Sends POST {{secret.host}}/x with headers x-kind and a body of 5 characters (saved request to-secret in default, environment dev).",
  );
  expect(await t.call("http.run.preview", { name: "gone" })).toBeNull();
  expect(t.admitted).toEqual([]);
});
