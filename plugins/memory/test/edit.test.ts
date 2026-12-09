import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { fakeHost, type FakeHost } from "./fake-host.ts";

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

const ids = (out: Record<string, unknown>) =>
  (out["results"] as { id: string }[]).map(({ id }) => id);
const recalled = async (host: FakeHost, query: string) =>
  await host.call("memory.recall", { query, limit: 8 });

it("update replaces the recalled text and keeps the source", async () => {
  const host = fakeHost();
  await host.save("port", "The database port is 5432", "chat");
  expect(
    await host.call("memory.edit", { id: "port", op: "update", text: "The database port is 6543" }),
  ).toEqual({ kind: "written", id: "port" });
  expect(ids(await recalled(host, "5432"))).toEqual([]);
  expect(await recalled(host, "6543")).toMatchObject({
    results: [{ id: "port", text: "The database port is 6543", source: { label: "chat" } }],
  });
  expect(await host.call("memory.edit", { id: "port", op: "update" })).toMatchObject({
    kind: "refused",
  });
});

it("update re-embeds, so semantic recall never serves the old content", async () => {
  const seen: string[][] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const { input } = JSON.parse(body) as { input: string[] };
      seen.push(input);
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          data: input.map((text) => ({ embedding: /cat|kitten/u.test(text) ? [1, 0] : [0, 1] })),
        }),
      );
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/embeddings`;
  const host = fakeHost({ config: { semantic: true, semanticUrl: url } });
  await host.save("pet", "A cat sleeps here");
  expect(ids(await recalled(host, "kitten"))).toEqual(["pet"]);
  await host.call("memory.edit", { id: "pet", op: "update", text: "The database port is 5432" });
  expect(ids(await recalled(host, "kitten"))).toEqual([]);
  expect(seen.at(-1)).toEqual(["The database port is 5432"]);
});

it("forget and invalidate remove the memory from recall; invalidate checks its replacement", async () => {
  const host = fakeHost();
  await host.save("old", "Deploys run from the main branch");
  await host.save("new", "Deploys run from the release branch");
  await host.save("gone", "Deploys need a ticket");
  expect(await host.call("memory.edit", { id: "gone", op: "forget" })).toMatchObject({
    kind: "deleted",
    existed: true,
  });
  expect(
    await host.call("memory.edit", { id: "old", op: "invalidate", replacedBy: "missing" }),
  ).toMatchObject({ kind: "refused" });
  expect(ids(await recalled(host, "deploys")).toSorted()).toEqual(["new", "old"]);
  await host.call("memory.edit", { id: "old", op: "invalidate", replacedBy: "new" });
  expect(ids(await recalled(host, "deploys"))).toEqual(["new"]);
});

it("refuses an unknown id and an id saved in another project", async () => {
  const state = new Map<string, { revision: string; value: unknown }>();
  const here = fakeHost({ state, workspace: "/work/a" });
  await here.save("secret", "Project A deploys on friday");
  const elsewhere = fakeHost({ state, workspace: "/work/b" });
  for (const id of ["secret", "nope"])
    expect(await elsewhere.call("memory.edit", { id, op: "forget" })).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining(id),
    });
  expect(
    await elsewhere.call("memory.edit", { id: "secret", op: "update", text: "overwritten" }),
  ).toMatchObject({ kind: "refused" });
  expect(await here.call("memory.read", { id: "secret" })).toMatchObject({
    value: { record: { text: "Project A deploys on friday" } },
  });
});
