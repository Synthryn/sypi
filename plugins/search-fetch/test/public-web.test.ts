import { gzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { configuration, WebConsumer } from "../src/consumer.ts";

type Request = ConstructorParameters<typeof WebConsumer>[1];

/** A host that answers each admitted request from `pages`, and records what was asked. */
function host(pages: Record<string, Record<string, unknown>>) {
  const asked: { destinationId: string; url: string }[] = [];
  let next: (typeof asked)[number] | undefined;
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.effect.admit") {
      next = params["effect"] as (typeof asked)[number];
      asked.push(next);
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    return { status: "completed", value: pages[next?.url ?? ""] };
  }) as unknown as Request;
  return { asked, request };
}
const moved = (location: string) => ({
  statusCode: 301,
  body: "",
  bodyWithheld: "redirect refused; new destination consent required",
  location,
});

it("reads any page without a destination and follows each redirect as its own request", async () => {
  const text = "a public page\n".repeat(20);
  const { asked, request } = host({
    "https://one.example/a": moved("/b"),
    "https://one.example/b": moved("http://two.example/c#part"),
    "https://two.example/c": {
      statusCode: 200,
      body: gzipSync(text).toString("base64"),
      bodyEncoding: "gzip-base64",
      contentType: "text/plain",
    },
  });
  const page = await new WebConsumer("i", request, configuration(null)).invoke("o", "web.fetch", {
    url: "http://one.example/a",
  });
  expect(page).toMatchObject({ sourceUrl: "https://two.example/c", text });
  // http is sent as https, and every hop reaches the host, which asks per site.
  expect(asked.map((effect) => [effect.destinationId, effect.url])).toEqual([
    ["host:public-web", "https://one.example/a"],
    ["host:public-web", "https://one.example/b"],
    ["host:public-web", "https://two.example/c"],
  ]);
});

it("stops a redirect loop", async () => {
  const { asked, request } = host({ "https://loop.example/": moved("/") });
  await expect(
    new WebConsumer("i", request, configuration(null)).invoke("o", "web.fetch", {
      url: "https://loop.example/",
    }),
  ).rejects.toThrow(/redirects/u);
  expect(asked).toHaveLength(6);
});
