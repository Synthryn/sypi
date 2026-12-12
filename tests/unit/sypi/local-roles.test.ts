import { expect, it } from "vitest";
import {
  describeLocalServers,
  detectLocalServers,
  parseModelList,
} from "../../../apps/sypi/src/features/models/local-detect.ts";
import {
  noteLocalRoleFailure,
  resetLocalRoleNotices,
} from "../../../apps/sypi/src/features/models/local-role-notice.ts";

it("detection reads the Ollama and OpenAI list shapes", () => {
  expect(parseModelList({ models: [{ name: "llama3:8b" }, { model: "x" }] })).toEqual([
    "llama3:8b",
  ]);
  expect(parseModelList({ object: "list", data: [{ id: "qwen" }, { id: "phi" }] })).toEqual([
    "qwen",
    "phi",
  ]);
  expect(parseModelList("junk")).toEqual([]);
});

it("detection probes loopback only and lists what answers", async () => {
  const urls: string[] = [];
  const fetcher = (async (url: string) => {
    urls.push(url);
    if (url.includes(":11434/api/tags"))
      return new Response(JSON.stringify({ models: [{ name: "llama3" }] }));
    if (url.includes(":1234/")) return new Response(JSON.stringify({ data: [{ id: "qwen" }] }));
    throw new Error("refused");
  }) as unknown as typeof fetch;
  const found = await detectLocalServers(fetcher);
  // One probe per default port: Ollama, LM Studio and llama.cpp.
  expect(urls).toHaveLength(3);
  expect(urls.every((u) => u.startsWith("http://127.0.0.1:"))).toBe(true);
  expect(found.map((s) => [s.name, s.models])).toEqual([
    ["Ollama", ["llama3"]],
    ["LM Studio", ["qwen"]],
  ]);
  expect(describeLocalServers(found)).toContain("Custom endpoint");
});

it("a local role failure is announced once", () => {
  resetLocalRoleNotices();
  const seen: string[] = [];
  const failed = { status: "failed", reason: "down" };
  noteLocalRoleFailure(["fast"], "fast", failed, (t) => seen.push(t));
  noteLocalRoleFailure(["fast"], "fast", failed, (t) => seen.push(t));
  noteLocalRoleFailure(["fast"], "plan", failed, (t) => seen.push(t));
  noteLocalRoleFailure(["fast"], "fast", { status: "answered" }, (t) => seen.push(t));
  expect(seen).toHaveLength(1);
});
