import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { fakeHost } from "./fake-host.ts";

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

const vector = (text: string) =>
  /cat|feline|kitten/u.test(text) ? [1, 0, 0] : /port|database/u.test(text) ? [0, 1, 0] : [0, 0, 1];

/** A loopback embeddings server: "cat" and "feline" share an axis, everything else is orthogonal. */
async function stub() {
  const seen: string[][] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const { input } = JSON.parse(body) as { input: string[] };
      seen.push(input);
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ data: input.map((text) => ({ embedding: vector(text) })) }));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/embeddings`;
  return { url, seen };
}

const ids = (out: Record<string, unknown>) =>
  (out["results"] as { id: string }[]).map(({ id }) => id);
const library = async (config: Record<string, unknown>) => {
  const host = fakeHost({ config });
  await host.save("a-pets", "I like the cat on the sofa");
  await host.save("b-feline", "Tigers are large felines");
  await host.save("c-db", "The database listens on port 5432");
  return host;
};

it("off ranks by keywords only; on, the semantic neighbour with no shared word ranks too", async () => {
  const { url } = await stub();
  const off = await library({});
  expect(ids(await off.call("memory.recall", { query: "kitten" }))).toEqual([]);

  const on = await library({ semantic: true, semanticUrl: url });
  const recalled = await on.call("memory.recall", { query: "kitten", limit: 8 });
  expect(ids(recalled).toSorted()).toEqual(["a-pets", "b-feline"]);
  expect(recalled["notice"]).toBeUndefined();
  expect(recalled["results"]).toMatchObject([{ similarity: 1 }, { similarity: 1 }]);
});

it("refuses a non-loopback endpoint without the allow setting, and uses it with the setting", async () => {
  const { url, seen } = await stub();
  // Same server, reached through a non-loopback spelling of this machine's address.
  const remote = url.replace("127.0.0.1", "0.0.0.0");
  const refused = await library({ semantic: true, semanticUrl: remote });
  const out = await refused.call("memory.recall", { query: "cat" });
  expect(out["notice"]).toContain("not on this machine");
  expect(ids(out)).toEqual(["a-pets"]);
  expect(seen).toEqual([]);

  const allowed = await library({ semantic: true, semanticUrl: remote, semanticAllowRemote: true });
  const ok = await allowed.call("memory.recall", { query: "kitten", limit: 8 });
  expect(ok["notice"]).toBeUndefined();
  expect(ids(ok)).toContain("b-feline");
  expect(seen.length).toBeGreaterThan(0);
});

it("falls back to keywords with a notice when the server is down", async () => {
  const { url } = await stub();
  for (const server of servers.splice(0)) await new Promise((done) => server.close(done));
  const host = await library({ semantic: true, semanticUrl: url });
  const out = await host.call("memory.recall", { query: "cat" });
  expect(out["notice"]).toContain("keywords only");
  expect(ids(out)).toEqual(["a-pets"]);
});

it("embeds each memory once and again only when its text changes", async () => {
  const { url, seen } = await stub();
  const host = await library({ semantic: true, semanticUrl: url });
  await host.call("memory.recall", { query: "cat" });
  expect(seen[0]).toHaveLength(4); // the query and three memories
  await host.call("memory.recall", { query: "cat" });
  expect(seen).toHaveLength(1);
  await host.call("memory-update", { arguments: { id: "c-db", text: "A cat lives in the db" } });
  await host.call("memory.recall", { query: "cat" });
  expect(seen).toHaveLength(2);
  expect(seen[1]).toEqual(["A cat lives in the db"]);
});

it("keeps ranking semantically after more distinct memory ids than the cache ever held", async () => {
  const { url } = await stub();
  const host = fakeHost({ config: { semantic: true, semanticUrl: url } });
  await host.save("a-pets", "I like the cat on the sofa");
  for (let index = 0; index < 600; index++) {
    // Rotating ids, as auto-learned memories do: each pass adds a fresh id next to the cached one.
    await host.save(`learn-${index}`, `Port note ${index}`);
    const out = await host.call("memory.recall", { query: "kitten", limit: 8 });
    expect(out["notice"], `pass ${index}`).toBeUndefined();
    await host.call("memory.delete", { id: `learn-${index}` });
  }
  expect(ids(await host.call("memory.recall", { query: "kitten", limit: 8 }))).toEqual(["a-pets"]);
}, 60000);

it("refuses a redirect from the embeddings URL, and allows the same loopback call without one", async () => {
  const { url, seen } = await stub();
  let followed = 0;
  const target = createServer((_request, response) => {
    followed++;
    response.end("{}");
  });
  const redirector = createServer((_request, response) => {
    response.statusCode = 307;
    response.setHeader("location", `http://127.0.0.1:${(target.address() as AddressInfo).port}/`);
    response.end();
  });
  servers.push(target, redirector);
  for (const server of [target, redirector])
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const redirected = `http://127.0.0.1:${(redirector.address() as AddressInfo).port}/v1/embeddings`;

  const refused = await (
    await library({ semantic: true, semanticUrl: redirected })
  ).call("memory.recall", { query: "kitten", limit: 8 });
  expect(refused["notice"]).toContain("keywords only");
  expect(followed).toBe(0);

  const allowed = await (
    await library({ semantic: true, semanticUrl: url })
  ).call("memory.recall", { query: "kitten", limit: 8 });
  expect(allowed["notice"]).toBeUndefined();
  expect(seen.length).toBeGreaterThan(0);
});
