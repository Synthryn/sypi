import { expect, test } from "vitest";
import { openaiHostedSearch } from "../../../../../packages/protocol/src/provider-rules.ts";
import { promptNamesTool } from "../../../../../packages/runtime/src/providers/_shared/native-search.ts";
import { parseRequestTuning } from "../../../../../packages/protocol/src/model-controls.ts";
import { withRequestTuning } from "../../../../../packages/runtime/src/providers/_shared/model-controls.ts";
import type { PrivateRuntimeProvider } from "../../../../../packages/runtime/src/service/application/types.ts";

const OWN = "search-fetch__web_search";
const read = { type: "function", name: "read", parameters: { type: "object" } };
const own = { type: "function", name: OWN, parameters: { type: "object" } };

test("a prompt names a tool only in `search ... using|with|via <name>` or `use <name> to search` form", () => {
  const tools = [OWN, "read", "mcp_github_search"];
  for (const prompt of [
    "search for rust news using tavily",
    "Search the web with Brave please",
    "search for it via the DuckDuckGo engine",
    "use tavily to search for rust news",
    "search for x using mcp_github_search",
    "search for x using web.search",
  ])
    expect(promptNamesTool(prompt, tools), prompt).toBe(true);
  for (const prompt of [
    "search for rust news",
    "search the web using your best judgement",
    "tavily is a company; look up its pricing",
    "fix the search box with a debounce",
    "use the hammer to search the shed",
    "",
  ])
    expect(promptNamesTool(prompt, tools), prompt).toBe(false);
});

test("hosted search is known for the models that take it", () => {
  for (const model of [
    "gpt-6.2-sol",
    "gpt-6-luna",
    "gpt-5.5",
    "gpt-5.4-nano",
    "gpt-4o-mini",
    "gpt-4.1",
  ])
    expect(openaiHostedSearch(model), model).toBe(true);
  for (const model of ["gpt-4.1-nano", "o1", "gpt-3.5-turbo", "claude-sonnet-4"])
    expect(openaiHostedSearch(model), model).toBe(false);
});

async function sent(
  provider: Record<string, unknown>,
  model: string,
  tuning: Record<string, unknown> | undefined,
  prompt: string,
): Promise<Record<string, unknown>> {
  let body: Record<string, unknown> = {};
  const fetcher = async (_input: unknown, init?: { body?: unknown }) => {
    body = JSON.parse(init?.body as string) as Record<string, unknown>;
    return new Response("ok");
  };
  const tuned = withRequestTuning(
    {
      ...provider,
      selection: { ...(provider["selection"] as object), model },
      fetcher,
    } as unknown as PrivateRuntimeProvider,
    parseRequestTuning(tuning),
  );
  await tuned.fetcher("https://fixture.invalid", {
    body: JSON.stringify({
      model,
      input: [{ role: "user", content: [{ type: "input_text", text: prompt }] }],
      tools: [read, own],
    }),
  });
  return body;
}
const openai = { kind: "responses", providerId: "openai" };
const auto = { nativeSearch: true };

test("OpenAI's own Responses request carries the hosted search instead of the extension's tool", async () => {
  expect(await sent(openai, "gpt-5", auto, "find rust news")).toMatchObject({
    tools: [read, { type: "web_search" }],
  });
});

test("a prompt that names a tool keeps the extension's tool and sends no hosted search", async () => {
  const body = await sent(openai, "gpt-5", auto, "search for rust news using tavily");
  expect(body["tools"]).toEqual([read, own]);
});

test("nothing changes with the setting off, on a model without hosted search, or on other hosts", async () => {
  const same = { tools: [read, own] };
  expect(await sent(openai, "gpt-5", undefined, "find rust news")).toMatchObject(same);
  expect(await sent(openai, "gpt-4.1-nano", auto, "find rust news")).toMatchObject(same);
  for (const provider of [
    { kind: "responses", providerId: "custom-endpoint" },
    { kind: "responses", providerId: "openai", selection: { service: "xai" } },
    { kind: "responses", providerId: "xai" },
    { kind: "chat-completions", service: "openai", providerId: "openai" },
  ])
    expect(
      await sent(provider, "gpt-5", auto, "find rust news"),
      JSON.stringify(provider),
    ).toMatchObject(same);
});
